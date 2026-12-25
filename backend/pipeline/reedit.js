import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { getClip, getJob, insertClipEdit, updateClipRender } from "../db/client.js";
import { directorConfigured } from "./claude/director.js";
import { ffmpegAvailable } from "./ffmpeg.js";
import { probeMedia } from "./edit/probe.js";
import {
  editedTitleCard,
  makeEditDeps,
  makePlanDir,
  planEdls,
  removeRevisionFiles,
  removeTempDir,
  renderAndStore,
  storeApprovalStoryboard,
} from "./pack-edit.js";
import { DEFAULT_SKILL_ID, applyTweaks, getSkill } from "./skills/registry.js";

// Re-edit of one clip (spec G.2): a new EDL and a new render revision. The previous revision stays playable until
// the new one exists; a failure keeps it.

export const HOOK_MAX_CHARS = 120;
export const INSTRUCTIONS_MAX_CHARS = 500;
export const INSTRUCTIONS_NEED_CLAUDE = "Instructions need Claude. Set ANTHROPIC_API_KEY or use the controls.";

const busy = new Set();

/** True while a re-edit of this clip is running in this process. */
export function reEditRunning(clipId) {
  return busy.has(clipId);
}

/**
 * Checks the request and everything it depends on. Returns `{ ok: true, value }` with the skill and preset to use,
 * or `{ ok: false, status, body }` for the HTTP layer.
 */
export async function prepareReEdit(clip, job, body) {
  const fail = (status, error, extra = {}) => ({ ok: false, status, body: { error, ...extra } });
  if (!body || typeof body !== "object" || Array.isArray(body)) return fail(400, "Send a JSON object with at least one change.");

  const request = {};
  if (body.skillId !== undefined) {
    if (typeof body.skillId !== "string" || !body.skillId.trim()) return fail(400, "skillId must be a skill id.");
    request.skillId = body.skillId.trim();
  }
  if (body.tweaks !== undefined) {
    if (!body.tweaks || typeof body.tweaks !== "object" || Array.isArray(body.tweaks)) return fail(400, "tweaks must be an object.");
    request.tweaks = body.tweaks;
  }
  if (body.hook !== undefined) {
    if (typeof body.hook !== "string" || !body.hook.trim()) return fail(400, "hook must be text.");
    if (body.hook.trim().length > HOOK_MAX_CHARS) return fail(400, `hook must be at most ${HOOK_MAX_CHARS} characters.`);
    request.hook = body.hook.trim();
  }
  if (body.instructions !== undefined) {
    if (typeof body.instructions !== "string" || !body.instructions.trim()) return fail(400, "instructions must be text.");
    if (body.instructions.trim().length > INSTRUCTIONS_MAX_CHARS) return fail(400, `instructions must be at most ${INSTRUCTIONS_MAX_CHARS} characters.`);
    request.instructions = body.instructions.trim();
  }
  if (body.replan !== undefined) {
    if (typeof body.replan !== "boolean") return fail(400, "replan must be true or false.");
    request.replan = body.replan;
  }
  if (Object.keys(request).length === 0) return fail(400, "Send at least one of skillId, tweaks, hook, instructions or replan.");

  if (request.instructions && !directorConfigured({ sandbox: job.sandbox })) return fail(400, INSTRUCTIONS_NEED_CLAUDE);

  if (!["ready", "storyboard_review"].includes(job.status)) return fail(409, "This pack is still being processed.");
  if (clip.renderStatus === "rendering" || busy.has(clip.id)) return fail(409, "This clip is already being rendered.");
  if (!job.sourceVideoPath || !fs.existsSync(job.sourceVideoPath)) return fail(409, "The source video is no longer on the server, so this clip cannot be edited again.");
  if (!ffmpegAvailable()) return fail(409, "ffmpeg is not available on this server.");

  const wanted = request.skillId ?? clip.skillId ?? DEFAULT_SKILL_ID;
  const skill = await getSkill(wanted);
  if (!skill) return fail(422, "Unknown skill", { errors: [`No skill with the id "${wanted}"`] });
  const tweaked = applyTweaks(skill.preset, request.tweaks ?? {});
  if (tweaked.errors.length > 0) return fail(422, `Tweaks are not valid: ${tweaked.errors[0]}`, { errors: tweaked.errors });

  return { ok: true, value: { request, skill, preset: tweaked.preset } };
}

/**
 * Records the request, marks the clip as rendering and returns the updated clip row. The work itself runs in
 * `runReEdit`, which the HTTP layer defers.
 */
export async function beginReEdit(clip, job, { request, skill, preset }) {
  busy.add(clip.id);
  await insertClipEdit({ id: randomUUID(), clipId: clip.id, jobId: clip.jobId, rev: clip.renderRev + 1, request });
  // In approval mode the clip stays in `storyboard`: only a new storyboard is made.
  if (job.status !== "storyboard_review") await updateClipRender(clip.id, { renderStatus: "rendering", renderError: null });
  return getClip(clip.id);
}

/** The deferred part. Never throws: a failure is stored on the clip. */
export async function runReEdit(clipId, { request, skill, preset }) {
  let tmpDir = null;
  try {
    const clip = await getClip(clipId);
    const job = await getJob(clip.jobId);
    if (!job) return;
    const approval = job.status === "storyboard_review";
    const media = job.sourceMeta ?? (await probeMedia(job.sourceVideoPath));
    tmpDir = makePlanDir(job.id);

    const hookText = request.hook ?? clip.titleCard ?? clip.hook;
    const stored = clip.edl?.plan ?? null;
    const replanning = Boolean(request.instructions || request.replan) && directorConfigured({ sandbox: job.sandbox });
    const useDirector = !stored || replanning;

    // The stored window keeps the word numbers of the stored plan stable (no refineWindow).
    const window = clip.edl?.window ?? { startSec: clip.startSec, endSec: clip.endSec };
    const { results } = await planEdls({
      job,
      source: media,
      sourcePath: job.sourceVideoPath,
      items: [
        {
          clipId: clip.id,
          platform: clip.platform,
          window,
          skill,
          preset,
          hookText,
          forceTitleCard: request.hook ?? null,
          refine: !clip.edl,
          storedPlan: stored,
          storedPlanner: clip.edl?.planner ?? clip.planner ?? "fallback",
          useDirector,
        },
      ],
      instructions: request.instructions ?? null,
      tmpDir,
    });
    const { edl, errors, planner } = results[0];
    if (errors.length > 0) throw new Error(errors[0]);

    const patch = {
      skillId: skill.id,
      skillVersion: skill.version,
      planner,
      // The title burned into the new video (a typed hook already won inside planEdls).
      ...(request.hook || editedTitleCard(edl) ? { titleCard: request.hook ?? editedTitleCard(edl) } : {}),
      // A re-edit sends the clip back to review; the hook and caption the creator edited are kept.
      status: "needs_review",
      reviewedAt: null,
    };

    if (approval) {
      const assets = await storeApprovalStoryboard({ clip, edl, sourcePath: job.sourceVideoPath, tmpDir });
      await updateClipRender(clip.id, { ...patch, edl, renderStatus: "storyboard", renderError: null, assets: assets ?? {} });
      return;
    }

    const rev = clip.renderRev + 1;
    await renderAndStore({ job, clip, edl, rev, sourcePath: job.sourceVideoPath, deps: makeEditDeps([skill]) });
    await updateClipRender(clip.id, patch);
    if (clip.renderRev !== rev) removeRevisionFiles(clip.id, clip.renderRev);
  } catch (error) {
    const message = String(error instanceof Error ? error.message : error).split("\n")[0].slice(0, 300);
    console.warn(`Re-edit of clip ${clipId} failed: ${message}`);
    const job = await getClip(clipId).then((clip) => (clip ? getJob(clip.jobId) : null)).catch(() => null);
    const stays = job?.status === "storyboard_review" ? "storyboard" : "failed";
    await updateClipRender(clipId, { renderStatus: stays, renderError: message }).catch(() => {});
  } finally {
    busy.delete(clipId);
    if (tmpDir) await removeTempDir(tmpDir);
  }
}

import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  createJob,
  getJob,
  insertClips,
  listClipsForJob,
  updateClipRender,
  updateJob,
} from "../db/client.js";
import { copyFixtureVideo, ffmpegAvailable, probeDurationSec } from "./ffmpeg.js";
import { FIXTURE_DURATION_SEC, FIXTURE_TITLE, FIXTURE_TRANSCRIPT } from "./fixture.js";
import { directorConfigured, directorFollowUp, directorPlanPack, directorWriteDrafts } from "./claude/director.js";
import { ensureDataDirs, sourcesDir, uploadsDir } from "../lib/paths.js";
import { fallbackArtifacts } from "./artifacts.js";
import { extractFrames } from "./edit/frames.js";
import { missingRequired, probeMedia, ffmpegCapabilities } from "./edit/probe.js";
import { snapshotVoice } from "./lineage.js";
import {
  editedTitleCard,
  makeEditDeps,
  makePlanDir,
  planEdls,
  removeRevisionFiles,
  removeTempDir,
  renderAndStore,
  renderProgress,
  skillForClip,
  storeApprovalStoryboard,
} from "./pack-edit.js";
import { clearProgress, setProgress } from "./progress.js";
import { loadVoiceMemory, voiceSourceKey } from "./voice.js";
import { getSkill, skillCatalogue } from "./skills/registry.js";
import { downloadYoutubeVideo, fetchYoutubeMeta } from "./youtube.js";

export async function enqueueJob(input) {
  ensureDataDirs();
  const id = randomUUID();
  // Read once, when the pack starts, so a restart never changes a pack that is running (spec G.3).
  const storyboardApproval = String(process.env.STORYBOARD_APPROVAL ?? "").trim().toLowerCase() === "true";

  if (input.fixture) {
    return createJob({
      id,
      sourceType: "fixture",
      sourceTitle: input.title || FIXTURE_TITLE,
      transcript: FIXTURE_TRANSCRIPT,
      durationSec: FIXTURE_DURATION_SEC,
      sandbox: input.sandbox,
      skillId: input.skillId ?? null,
      storyboardApproval,
    });
  }

  let sourceType = input.youtubeUrl ? "youtube" : "upload";
  let sourceVideoPath = null;
  if (input.file) {
    const ext = path.extname(input.file.filename || ".mp4") || ".mp4";
    sourceVideoPath = path.join(uploadsDir(), `${id}${ext}`);
    fs.writeFileSync(sourceVideoPath, input.file.buffer);
    sourceType = input.youtubeUrl ? "youtube" : "upload";
  }

  return createJob({
    id,
    sourceType,
    sourceUrl: input.youtubeUrl ?? null,
    sourceTitle: input.title || (input.youtubeUrl ? "YouTube video" : "Uploaded video"),
    sourceVideoPath,
    transcript: input.transcript ?? "",
    sandbox: input.sandbox,
    skillId: input.skillId ?? null,
    storyboardApproval,
  });
}

/** Can this pack be edited and rendered here: a source video on disk and an ffmpeg that has the filters. */
async function renderingPossible(sourceVideoPath) {
  if (!sourceVideoPath || !fs.existsSync(sourceVideoPath) || !ffmpegAvailable()) return false;
  const caps = await ffmpegCapabilities();
  if (missingRequired(caps).length > 0) {
    console.warn(`ffmpeg is missing filters the editor needs (${missingRequired(caps).join(", ")}); clips are not rendered`);
    return false;
  }
  return true;
}

export async function processJob(jobId) {
  const job = await getJob(jobId);
  if (!job) throw new Error("Job not found");

  try {
    setProgress(jobId, { stage: "fetching_source", step: "captions" });
    await updateJob(jobId, { status: "fetching_source", error: null });
    const source = await resolveSource(jobId);
    const canRender = await renderingPossible(source.sourceVideoPath);
    let media = job.sourceMeta ?? null;
    if (canRender && !media) {
      setProgress(jobId, { step: "probe" });
      media = await probeMedia(source.sourceVideoPath);
      await updateJob(jobId, { sourceMeta: media });
    }

    let clips = await listClipsForJob(jobId);
    if (clips.length === 0) {
      clips = await planPack(job, source, { canRender, media });
      if (!clips) return; // the pack was deleted while its moments were chosen
    }

    if (canRender) {
      const outcome = await editClips(job, clips, { sourcePath: source.sourceVideoPath, media });
      if (outcome === "gone") return;
      if (outcome === "storyboard_review") {
        clearProgress(jobId);
        return;
      }
      await renderPack(jobId, { sourcePath: source.sourceVideoPath });
    } else {
      await updateClipsWithoutRender(clips);
    }

    clearProgress(jobId);
    await updateJob(jobId, { status: "ready" });
    await writeFollowUp(jobId);
  } catch (error) {
    // A pack deleted mid-run fails on its own missing row (no job to read, or clips that
    // break the foreign key). Nothing is left to mark as failed, so stop quietly.
    clearProgress(jobId);
    if (!(await getJob(jobId))) return;
    const message = error instanceof Error ? error.message : "Pipeline failed";
    await updateJob(jobId, { status: "failed", error: message });
    throw error;
  }
}

/** Packs waiting in `storyboard_review` continue here once the creator approved the storyboards (spec G.3). */
export async function continueAfterStoryboard(jobId) {
  const job = await getJob(jobId);
  if (!job) throw new Error("Job not found");
  try {
    await renderPack(jobId, { sourcePath: job.sourceVideoPath });
    clearProgress(jobId);
    await updateJob(jobId, { status: "ready" });
    await writeFollowUp(jobId);
  } catch (error) {
    clearProgress(jobId);
    if (!(await getJob(jobId))) return;
    await updateJob(jobId, { status: "failed", error: error instanceof Error ? error.message : "Rendering failed" });
    throw error;
  }
}

async function resolveSource(jobId) {
  const job = await getJob(jobId);
  let title = job.sourceTitle;
  let transcript = job.transcript;
  let durationSec = job.durationSec;
  let sourceVideoPath = job.sourceVideoPath;

  if (job.sourceType === "fixture") {
    if (!sourceVideoPath && ffmpegAvailable()) {
      const dest = path.join(sourcesDir(), `${job.id}.mp4`);
      await copyFixtureVideo(dest, FIXTURE_DURATION_SEC, sourcesDir());
      sourceVideoPath = dest;
    }
  }

  if (job.sourceType === "youtube" && job.sourceUrl) {
    const meta = await fetchYoutubeMeta(job.sourceUrl);
    title = meta.title;
    if (!transcript) transcript = meta.transcript;
    durationSec = meta.durationSec ?? durationSec;
    if (!sourceVideoPath && ffmpegAvailable()) {
      const dest = path.join(sourcesDir(), `${job.id}.mp4`);
      try {
        setProgress(jobId, { step: "download", bytes: 0 });
        await downloadYoutubeVideo(job.sourceUrl, dest, {
          onBytes: (bytes) => setProgress(jobId, { bytes }),
        });
        sourceVideoPath = dest;
      } catch (error) {
        console.warn("YouTube download skipped", error);
      }
    }
  }

  if (sourceVideoPath && fs.existsSync(sourceVideoPath) && !durationSec) {
    durationSec = await probeDurationSec(sourceVideoPath);
  }

  if (!transcript.trim()) {
    throw new Error("No transcript available. Provide captions, a transcript, or a fixture job.");
  }

  await updateJob(jobId, {
    sourceTitle: title,
    transcript,
    durationSec: durationSec ?? null,
    sourceVideoPath,
  });

  return { title, transcript, durationSec: durationSec ?? null, sourceVideoPath };
}

/** Eight overview frames (one per two seconds for a very short source), or none without a video. */
async function overviewFrames(source, media, dir) {
  const duration = media?.durationSec ?? source.durationSec;
  if (!media || !duration || duration <= 0) return [];
  const count = duration < 16 ? Math.max(1, Math.floor(duration / 2)) : 8;
  const times = Array.from({ length: count }, (_, k) => Math.round(((k + 0.5) / count) * duration * 1000) / 1000);
  try {
    return await extractFrames(source.sourceVideoPath, times, { longSide: 512, outDir: dir, labelPrefix: "overview", source: media });
  } catch (error) {
    console.warn("Overview frames were skipped", String(error?.message ?? error).split("\n")[0]);
    return [];
  }
}

/** analyzing: the Director plans the pack and writes the drafts at the same time. Returns the new clip rows. */
async function planPack(job, source, { canRender, media }) {
  const jobId = job.id;
  setProgress(jobId, { stage: "analyzing", step: "frames" });
  await updateJob(jobId, { status: "analyzing" });
  const voice = await loadVoiceMemory({
    beforeSec: job.createdAt + 1,
    sourceKey: voiceSourceKey(job),
    includeSandbox: job.sandbox,
  });
  const voiceApplied = snapshotVoice(voice);
  const catalogue = await skillCatalogue();

  const planDir = makePlanDir(jobId);
  let pack;
  let drafts;
  try {
    const frames = canRender ? await overviewFrames(source, media, planDir) : [];
    const shared = {
      jobId,
      title: source.title,
      durationSec: source.durationSec,
      transcript: source.transcript,
      voice,
      catalogue,
      reuseSaved: job.sourceType === "fixture",
      sandbox: job.sandbox,
    };
    // Each task has its own output schema, hence its own cache entry: they share nothing, so they run together.
    setProgress(jobId, { step: directorConfigured({ sandbox: job.sandbox }) ? "director" : "fallback_plan" });
    [pack, drafts] = await Promise.all([
      directorPlanPack({ ...shared, skillId: job.skillId ?? null, frames }),
      directorWriteDrafts(shared),
    ]);
  } finally {
    await removeTempDir(planDir);
  }

  // Deleted while the moments were chosen: don't queue edits for a pack that is gone.
  if (!(await getJob(jobId))) {
    clearProgress(jobId);
    return null;
  }

  const recipes = pack.plan.clips;
  const note = [pack.note, drafts.note].filter(Boolean).join(" ") || null;
  await updateJob(jobId, {
    analyzer: pack.planner,
    analyzerNote: note,
    artifacts: drafts.artifacts ?? fallbackArtifacts(source.transcript),
    voiceApplied,
    sourceKind: pack.plan.sourceKind ?? null,
    plan: pack.plan,
  });

  const records = [];
  for (const recipe of recipes) {
    const skill = await skillForClip(recipe.skillId);
    records.push({
      id: randomUUID(),
      jobId,
      platform: recipe.platform,
      startSec: recipe.startSec,
      endSec: recipe.endSec,
      durationSec: recipe.endSec - recipe.startSec,
      aspectRatio: recipe.aspectRatio ?? "9:16",
      reason: recipe.reason,
      hook: recipe.hook,
      caption: recipe.caption,
      hashtags: recipe.hashtags,
      videoPath: null,
      editedCaption: null,
      editedHook: null,
      reviewNote: null,
      skillId: skill.id,
      skillVersion: skill.version,
      skillReason: recipe.skillReason ?? null,
      titleCard: recipe.titleCard ?? null,
      planner: pack.planner,
      renderStatus: canRender ? "pending" : "skipped",
    });
  }
  await insertClips(records);
  return listClipsForJob(jobId);
}

/** Clips of a pack that cannot be rendered here keep their copy; only the render status says so. */
async function updateClipsWithoutRender(clips) {
  for (const clip of clips) {
    if (clip.renderStatus === "pending") await updateClipRender(clip.id, { renderStatus: "skipped" });
  }
}

/**
 * editing: audio analysis, word timings, segments, frames, the edit plan and the EDL of every clip that has none yet.
 * Returns "gone" (pack deleted), "storyboard_review" (the pack now waits for approval) or "done".
 */
async function editClips(job, clips, { sourcePath, media }) {
  const jobId = job.id;
  const todo = clips.filter((clip) => !clip.edl);
  if (todo.length > 0) {
    setProgress(jobId, { stage: "editing", step: "audio", done: 0, total: clips.length });
    await updateJob(jobId, { status: "editing" });

    const tmpDir = makePlanDir(jobId);
    try {
      const items = [];
      for (const clip of todo) {
        const skill = await skillForClip(clip.skillId);
        items.push({
          clipId: clip.id,
          platform: clip.platform,
          window: { startSec: clip.startSec, endSec: clip.endSec },
          skill,
          preset: skill.preset,
          hookText: clip.titleCard || clip.hook,
        });
      }
      const { results, note } = await planEdls({
        job,
        source: media,
        sourcePath,
        items,
        tmpDir,
        onStep: (step) => setProgress(jobId, { step }),
      });
      if (!(await getJob(jobId))) {
        clearProgress(jobId);
        return "gone";
      }
      if (note) {
        const current = await getJob(jobId);
        const merged = [current.analyzerNote, note].filter(Boolean).join(" ");
        await updateJob(jobId, { analyzerNote: merged });
      }
      for (const [index, clip] of todo.entries()) {
        const { edl, errors, planner } = results[index];
        setProgress(jobId, { done: index + 1, total: todo.length, platform: clip.platform });
        if (errors.length > 0) {
          await updateClipRender(clip.id, { renderStatus: "failed", renderError: errors[0], planner });
          continue;
        }
        await updateClipRender(clip.id, {
          edl,
          planner,
          // The title burned into the video is the clip's title everywhere else too.
          ...(editedTitleCard(edl) ? { titleCard: editedTitleCard(edl) } : {}),
          skillVersion: edl.skill.version,
          durationSec: Math.max(1, Math.round(edl.durationSec)),
        });
      }
    } finally {
      await removeTempDir(tmpDir);
    }
  }

  // Only a run that just planned the edits waits for approval: a retry of a pack that was approved once goes on to render.
  const fresh = await getJob(jobId);
  if (fresh?.storyboardApproval && todo.length > 0) {
    return gateForStoryboards(jobId, sourcePath);
  }
  return "done";
}

/** storyboard_review: a storyboard from the EDL of every clip, then the pack waits for the creator. */
async function gateForStoryboards(jobId, sourcePath) {
  setProgress(jobId, { stage: "storyboard_review", step: "storyboard" });
  const tmpDir = makePlanDir(jobId);
  try {
    for (const clip of await listClipsForJob(jobId)) {
      if (!clip.edl) continue;
      try {
        const assets = await storeApprovalStoryboard({ clip, edl: clip.edl, sourcePath, tmpDir });
        await updateClipRender(clip.id, { renderStatus: "storyboard", renderRev: 0, assets: assets ?? {} });
      } catch (error) {
        await updateClipRender(clip.id, {
          renderStatus: "failed",
          renderError: `The storyboard could not be made: ${String(error?.message ?? error).split("\n")[0]}`,
        });
      }
    }
  } finally {
    await removeTempDir(tmpDir);
  }
  await updateJob(jobId, { status: "storyboard_review" });
  return "storyboard_review";
}

/** rendering (all clips at once, bounded by the ffmpeg limiter), then checking. A failed clip never fails the pack. */
async function renderPack(jobId, { sourcePath }) {
  const job = await getJob(jobId);
  const clips = (await listClipsForJob(jobId)).filter((clip) => clip.edl && clip.renderStatus !== "ready");
  const toRender = clips.length;
  setProgress(jobId, { stage: "rendering", step: "render", done: 0, total: toRender });
  await updateJob(jobId, { status: "rendering" });

  const skills = [];
  for (const clip of clips) skills.push(await skillForClip(clip.skillId));
  const deps = makeEditDeps(skills);

  let done = 0;
  await Promise.all(
    clips.map(async (clip) => {
      const previousRev = clip.renderRev;
      try {
        await updateClipRender(clip.id, { renderStatus: "rendering", renderError: null });
        await renderAndStore({
          job,
          clip,
          edl: clip.edl,
          rev: previousRev + 1,
          sourcePath,
          onProgress: renderProgress(jobId, clip.platform),
          deps,
        });
        // The approval storyboard (revision 0) and the files of a failed earlier attempt are replaced.
        removeRevisionFiles(clip.id, previousRev);
      } catch (error) {
        const message = String(error instanceof Error ? error.message : error).split("\n")[0].slice(0, 300);
        console.warn(`Render failed for the ${clip.platform} clip: ${message}`);
        await updateClipRender(clip.id, { renderStatus: "failed", renderError: message });
      }
      done += 1;
      setProgress(jobId, { done, total: toRender, platform: clip.platform });
    }),
  );

  // checking: every clip carries its report by now; the pack-level pass counts what needs a look.
  setProgress(jobId, { stage: "checking", step: "checks", done: 0, total: toRender });
  await updateJob(jobId, { status: "checking" });
  let checked = 0;
  for (const clip of await listClipsForJob(jobId)) {
    if (clip.checks?.status === "fail") {
      const failing = clip.checks.checks.filter((item) => item.status === "fail").map((item) => item.id);
      console.warn(`Checks failed for the ${clip.platform} clip: ${failing.join(", ")}`);
    }
    if (clip.edl) checked += 1;
    setProgress(jobId, { done: Math.min(checked, toRender), total: toRender });
  }
}

async function writeFollowUp(jobId) {
  try {
    const job = await getJob(jobId);
    if (!job) return;
    const clips = await listClipsForJob(jobId);
    const followup = await directorFollowUp({
      jobId,
      title: job.sourceTitle,
      platforms: clips.map((clip) => clip.platform),
      skills: [...new Set(clips.map((clip) => clip.skillId).filter(Boolean))].sort(),
      clips: await Promise.all(
        clips.map(async (clip) => ({ platform: clip.platform, skillId: clip.skillId, skillName: clip.skillId ? ((await getSkill(clip.skillId))?.name ?? null) : null })),
      ),
      reuseSaved: job.sourceType === "fixture",
      sandbox: job.sandbox,
    });
    await updateJob(jobId, { followup });
  } catch (error) {
    console.warn("Follow-up skipped", error);
  }
}

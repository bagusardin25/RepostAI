import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { updateClipRender } from "../db/client.js";
import * as safeZone from "../lib/safe-zones.js";
import { clipsDir, sourcesDir } from "../lib/paths.js";
import { directorPlanEdits } from "./claude/director.js";
import { analyzeWindow } from "./edit/analyze.js";
import { buildEdl, validateEdl } from "./edit/edl.js";
import { extractFrames } from "./edit/frames.js";
import { renderClip } from "./edit/render.js";
import { candidateSegments, refineWindow } from "./edit/segments.js";
import { makeStoryboard } from "./edit/storyboard.js";
import { makeTempDir, removeTempDir, tmpRoot } from "./edit/tmp.js";
import { estimateWordTimings } from "./edit/words.js";
import { parseTranscriptCues } from "./recipes.js";
import { setProgress } from "./progress.js";
import { DEFAULT_SKILL_ID, getSkill, presetHash, resolveSkillAsset } from "./skills/registry.js";

// Per-clip editing of a pack and of a re-edit (spec D.1, E.2, E.8, G): audio analysis -> word timings ->
// refined window -> candidate segments -> frames -> edit plan (Claude or rules) -> EDL -> render -> deliverables.

const MAX_FRAMES_PER_CLIP = 8;

/** The skill a clip asks for; a skill deleted since falls back to the default one. */
export async function skillForClip(skillId) {
  const skill = (skillId ? await getSkill(skillId) : null) ?? (await getSkill(DEFAULT_SKILL_ID));
  if (!skill) throw new Error(`Skill "${skillId ?? DEFAULT_SKILL_ID}" is not available`);
  return skill;
}

/**
 * The registry helpers the EDL builder and the renderer use. `skills` are the skills of the clips being edited:
 * a LUT is looked up through the skill object, so a look inherited with `extends` is found in the base folder.
 */
export function makeEditDeps(skills) {
  const byId = new Map(skills.map((skill) => [skill.id, skill]));
  return {
    resolveSkillAsset,
    presetHash,
    lutPath(skillId, file) {
      const skill = byId.get(skillId);
      if (!skill) return null;
      try {
        const found = resolveSkillAsset(skill, file);
        return fs.existsSync(found) ? found : null;
      } catch {
        return null;
      }
    },
  };
}

function evenly(list, max) {
  if (list.length <= max) return list;
  const out = [];
  for (let k = 0; k < max; k += 1) out.push(list[Math.floor(((k + 0.5) * list.length) / max)]);
  return out;
}

/** Steps 1-6 of spec D.1 for one clip: everything the edit plan and the EDL are built from. */
export async function prepareClip({ item, source, sourcePath, cues, framesDir }) {
  const { platform, preset } = item;
  const w = item.window;
  const duration = source.durationSec;
  const analysis = await analyzeWindow(sourcePath, {
    startSec: Math.max(0, w.startSec - 2),
    endSec: Math.min(duration, w.endSec + 2),
    silenceThresholdDb: preset.pacing.silenceThresholdDb,
    minSilenceSec: preset.pacing.minSilenceSec,
    hasAudio: source.hasAudio,
  });
  const wordsAll = estimateWordTimings(cues, {
    startSec: w.startSec - 2,
    endSec: w.endSec + 2,
    durationSec: duration,
    pauses: analysis.pauses,
  });
  const refined =
    item.refine === false
      ? { startSec: w.startSec, endSec: w.endSec }
      : refineWindow(w, wordsAll, analysis, preset, { platform, fps: preset.output.fps, sourceDurationSec: duration });
  const window = { startSec: refined.startSec, endSec: refined.endSec };
  const words = wordsAll
    .filter((word) => (word.start + word.end) / 2 >= window.startSec && (word.start + word.end) / 2 <= window.endSec)
    .map((word, i) => ({ ...word, i }));
  const segments = candidateSegments({ window, silences: analysis.silences, preset, fps: preset.output.fps, words: wordsAll });

  let frames = [];
  try {
    const mids = evenly(segments, MAX_FRAMES_PER_CLIP).map((segment) => Math.round(((segment.srcStart + segment.srcEnd) / 2) * 1000) / 1000);
    frames = await extractFrames(sourcePath, mids, { longSide: 640, grid: true, outDir: framesDir, labelPrefix: `${platform}-edit`, source });
  } catch (error) {
    console.warn(`Frames for the ${platform} edit plan were skipped: ${String(error?.message ?? error).split("\n")[0]}`);
  }
  return { window, words, segments, analysis, frames };
}

/**
 * Plans the edit of one or more clips and turns each plan into a validated EDL.
 * `items`: `[{ clipId, platform, window, skill, preset, hookText, forceTitleCard?, refine?, storedPlan?, storedPlanner?, useDirector? }]`.
 * All clips needing a plan go to the Director in one call. Returns `[{ edl, errors, planner }]` and the Director's note.
 */
export async function planEdls({ job, source, sourcePath, items, instructions = null, tmpDir, onStep = () => {} }) {
  const cues = parseTranscriptCues(job.transcript ?? "");
  const deps = makeEditDeps(items.map((item) => item.skill));

  onStep("audio");
  // A clip whose analysis fails (a broken ffmpeg run) fails alone; the others still get their edit.
  const prepared = [];
  const prepareErrors = new Array(items.length).fill(null);
  for (const [index, item] of items.entries()) {
    try {
      prepared.push(await prepareClip({ item, source, sourcePath, cues, framesDir: path.join(tmpDir, item.platform) }));
    } catch (error) {
      prepared.push(null);
      prepareErrors[index] = `The edit could not be prepared: ${String(error?.message ?? error).split("\n")[0].slice(0, 200)}`;
    }
  }

  const plans = new Array(items.length).fill(null);
  const planners = items.map((item) => item.storedPlanner ?? "fallback");
  const needsPlan = items.map((item, index) => index).filter((index) => items[index].useDirector !== false && prepared[index]);
  let note = null;
  items.forEach((item, index) => {
    if (item.useDirector === false) plans[index] = item.storedPlan ?? null;
  });

  if (needsPlan.length > 0) {
    onStep("edit_plan");
    const result = await directorPlanEdits({
      jobId: job.id,
      title: job.sourceTitle,
      sourceSize: { width: source.width, height: source.height },
      clips: needsPlan.map((index) => ({
        platform: items[index].platform,
        window: prepared[index].window,
        skill: { ...items[index].skill, preset: items[index].preset },
        words: prepared[index].words,
        segments: prepared[index].segments,
        frames: prepared[index].frames,
        hook: items[index].hookText,
        titleCard: items[index].hookText,
      })),
      instructions,
      previousPlans: instructions || items.some((item) => item.storedPlan) ? needsPlan.map((index) => items[index].storedPlan ?? null) : null,
      reuseSaved: job.sourceType === "fixture" && !instructions,
      sandbox: Boolean(job.sandbox),
    });
    needsPlan.forEach((index, at) => {
      plans[index] = result.plans[at];
      planners[index] = result.planners[at];
    });
    note = result.note ?? null;
  }
  // A title the creator typed wins over the one in any plan (stored or new).
  items.forEach((item, index) => {
    if (item.forceTitleCard && plans[index]) plans[index] = { ...plans[index], titleCard: item.forceTitleCard };
  });

  onStep("edl");
  const out = items.map((item, index) => {
    if (!prepared[index]) return { edl: null, errors: [prepareErrors[index]], planner: planners[index] };
    const edl = buildEdl(
      {
        clipId: item.clipId,
        platform: item.platform,
        planner: planners[index],
        window: prepared[index].window,
        plan: plans[index],
        preset: item.preset,
        skill: item.skill,
        words: prepared[index].words,
        segments: prepared[index].segments,
        analysis: prepared[index].analysis,
        source: { width: source.width, height: source.height, fps: source.fps, durationSec: source.durationSec, hasAudio: source.hasAudio },
        hookText: item.hookText,
        safeZone,
      },
      deps,
    );
    const validation = validateEdl(edl, { sourceDurationSec: source.durationSec, platform: item.platform }, deps);
    // The validation notes ride along in the EDL, so the clip card and the plan check show them.
    validation.edl.notes = [...new Set([...(validation.edl.notes ?? []), ...validation.notes])];
    return { edl: validation.edl, errors: validation.errors, planner: planners[index] };
  });
  return { results: out, note, deps };
}

/**
 * The title an EDL burns into its video, in the plan's own casing (the hook may be uppercased for the screen),
 * or null when the plan has none. Stored as the clip's titleCard so the card, the API and a later re-edit all use
 * the title the viewer sees.
 */
export function editedTitleCard(edl) {
  const title = String(edl?.plan?.titleCard ?? "").replace(/\s+/g, " ").trim();
  return title || null;
}

/** Planning folder for one pack or re-edit; removed by the caller in `finally`. */
export function makePlanDir(jobId) {
  return makeTempDir(`plan-${jobId}-`);
}

export { removeTempDir };

/* ---------- rendering ---------- */

const REVISION_SUFFIXES = [".mp4", ".srt", ".ass", ".storyboard.jpg", ".checks.json", ".credits.md"];

/** The files a render leaves for one revision of a clip. */
export function revisionFiles(clipId, rev) {
  const names = REVISION_SUFFIXES.map((suffix) => `${clipId}.v${rev}${suffix}`);
  if (rev === 0) names.push(`${clipId}.mp4`);
  return names;
}

/** Deletes the files of one revision, never the ones of `keepRev`. */
export function removeRevisionFiles(clipId, rev, { keep = [] } = {}) {
  for (const name of revisionFiles(clipId, rev)) {
    if (keep.includes(name)) continue;
    try {
      fs.rmSync(path.join(clipsDir(), name), { force: true });
    } catch {
      // held open by a player: the next cleanup gets it
    }
  }
}

function sha1(text) {
  return crypto.createHash("sha1").update(text).digest("hex");
}

/**
 * Cache key of a demo-sample clip: its EDL without the clip id (spec E.8) and without who planned it, since neither
 * changes a single frame (a saved answer plans the same edit as the live one did).
 */
export function edlCacheKey(edl) {
  const { clipId: _clipId, planner: _planner, ...rest } = edl;
  return sha1(JSON.stringify(rest));
}

const inflightRenders = new Map();

function copyOver(from, to) {
  fs.copyFileSync(from, to);
}

/**
 * The demo sample renders from an EDL that never changes, so the first pack renders it once and later packs copy the
 * files. Packs started together share one render.
 */
async function renderThroughCache({ edl, sourcePath, baseName, onProgress, title, deps }) {
  const key = edlCacheKey(edl);
  const prefix = path.join(sourcesDir(), `fixture-edl-${key}`);
  const marker = `${prefix}.result.json`;
  if (!fs.existsSync(marker)) {
    if (!inflightRenders.has(key)) {
      const work = (async () => {
        fs.mkdirSync(tmpRoot(), { recursive: true });
        const outDir = fs.mkdtempSync(path.join(tmpRoot(), `render-cache-${key.slice(0, 8)}-`));
        try {
          const result = await renderClip({ edl, sourcePath, outDir, baseName: "cached.v1", onProgress, title, deps });
          fs.mkdirSync(sourcesDir(), { recursive: true });
          const names = {};
          for (const [kind, name] of Object.entries(result.files)) {
            if (!name) continue;
            const suffix = name.slice("cached.v1".length);
            fs.copyFileSync(path.join(outDir, name), `${prefix}${suffix}`);
            names[kind] = suffix;
          }
          fs.writeFileSync(
            marker,
            JSON.stringify({ mode: result.mode, durationSec: result.durationSec, storyboardTiles: result.storyboardTiles, notes: result.notes, files: names }),
          );
        } finally {
          await removeTempDir(outDir);
        }
      })().finally(() => inflightRenders.delete(key));
      inflightRenders.set(key, work);
    }
    await inflightRenders.get(key);
  }
  const cached = JSON.parse(fs.readFileSync(marker, "utf8"));
  fs.mkdirSync(clipsDir(), { recursive: true });
  const files = { mp4: null, srt: null, ass: null, storyboard: null, checks: null, credits: null };
  for (const [kind, suffix] of Object.entries(cached.files)) {
    const name = `${baseName}${suffix}`;
    copyOver(`${prefix}${suffix}`, path.join(clipsDir(), name));
    files[kind] = name;
  }
  const rev = Number(String(baseName).match(/\.v(\d+)$/)?.[1] ?? 0);
  let checks = null;
  if (files.checks) {
    checks = JSON.parse(fs.readFileSync(path.join(clipsDir(), files.checks), "utf8"));
    checks.clipId = edl.clipId ?? null;
    checks.rev = rev;
    fs.writeFileSync(path.join(clipsDir(), files.checks), `${JSON.stringify(checks, null, 2)}\n`);
  }
  return { ok: true, mode: cached.mode, files, durationSec: cached.durationSec, checks, storyboardTiles: cached.storyboardTiles, notes: cached.notes ?? [] };
}

/**
 * Renders one clip's EDL into `clipsDir()` as `<clipId>.v<rev>.*` and stores the result on the clip.
 * Throws when every render mode failed (the caller marks the clip failed).
 */
export async function renderAndStore({ job, clip, edl, rev, sourcePath, onProgress, deps }) {
  const baseName = `${clip.id}.v${rev}`;
  const args = { edl, sourcePath, baseName, onProgress, title: job.sourceTitle, deps };
  const result =
    job.sourceType === "fixture"
      ? await renderThroughCache(args)
      : await renderClip({ ...args, outDir: clipsDir() });
  const assets = {
    srt: result.files.srt,
    ass: result.files.ass,
    storyboard: result.files.storyboard,
    checks: result.files.checks,
    credits: result.files.credits,
    storyboardTiles: result.storyboardTiles ?? null,
  };
  await updateClipRender(clip.id, {
    edl,
    renderRev: rev,
    renderStatus: "ready",
    renderError: null,
    checks: result.checks,
    assets,
    videoPath: path.join(clipsDir(), result.files.mp4),
    durationSec: Math.max(1, Math.round(result.durationSec)),
  });
  return result;
}

/**
 * A storyboard from the EDL alone, before any render (approval mode). Written as `<clipId>.v0.storyboard.jpg`,
 * replacing an earlier one. Returns the stored assets, or null when the tile filter is missing.
 */
export async function storeApprovalStoryboard({ clip, edl, sourcePath, tmpDir }) {
  const name = `${clip.id}.v0.storyboard.jpg`;
  fs.mkdirSync(clipsDir(), { recursive: true });
  const board = await makeStoryboard({ edl, sourcePath, outPath: path.join(clipsDir(), name), tmpDir });
  if (!board) return null;
  return { srt: null, ass: null, storyboard: name, checks: null, credits: null, storyboardTiles: board.tiles };
}

/** Progress callback of renderClip -> the live progress of the job. */
export function renderProgress(jobId, platform) {
  return ({ step }) => setProgress(jobId, { step: step === "checks" ? "checks" : "render", platform });
}

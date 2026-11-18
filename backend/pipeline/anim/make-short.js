import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dataRoot } from "../../lib/paths.js";
import { musicForMood } from "../music/library.js";
import { runFfmpegIn } from "../edit/run.js";
import { probeMedia } from "../edit/probe.js";
import { renderClip } from "../edit/render.js";
import { makeTempDir, removeTempDir } from "../edit/tmp.js";
import { makeEditDeps, skillForClip } from "../pack-edit.js";
import { buildShortEdl } from "./edl.js";
import { kitBoard, kitCheck, kitFinal, makeKitProject } from "./kit.js";
import { narrateShort, narrationMuxArgs } from "./narration.js";
import { planShort } from "./plan.js";

// Animated shorts end to end (docs/animated-shorts/PLAN.md), behind ANIMATED_SHORTS=true:
// topic or script -> planShort -> video-kit storyboard -> (approval) -> silent animation -> edit engine -> deliverables
// in DATA_DIR/shorts/<id>/. Every temp folder is removed; only the deliverables stay.

export function animatedShortsEnabled(env = process.env) {
  return String(env.ANIMATED_SHORTS ?? "").trim().toLowerCase() === "true";
}

function assertEnabled() {
  if (!animatedShortsEnabled()) throw new Error("Animated shorts are off. Set ANIMATED_SHORTS=true to try them.");
}

export function shortsDir() {
  return path.join(dataRoot(), "shorts");
}

export function newShortId(now = Date.now()) {
  return `short-${new Date(now).toISOString().slice(0, 10)}-${crypto.randomBytes(3).toString("hex")}`;
}

/** Post copy as Markdown, one section per platform. Pure. */
export function copyMarkdown(short) {
  const lines = [`# ${short.title}`, "", `Title card: ${short.titleCard}`, ""];
  for (const [platform, copy] of Object.entries(short.post)) {
    lines.push(`## ${platform}`, "", copy.caption, "", copy.hashtags.join(" "), "");
  }
  lines.push("## Script", "", ...short.scenes.map((s) => `${s.start.toFixed(1)}–${s.end.toFixed(1)} s (${s.template}): ${s.line}`), "");
  return lines.join("\n");
}

function writeJson(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

/**
 * Step 1: plan and storyboard. `{ topic?, script?, instructions? }` -> `{ id, dir, short, note, usage, storyboard }`.
 * Writes short.json, copy.md and storyboard.jpg into `DATA_DIR/shorts/<id>/`.
 */
export async function planAndBoard({ topic = "", script = "", instructions = "", narrate = false, id = newShortId(), log = () => {}, narrateImpl = narrateShort } = {}) {
  assertEnabled();
  const dir = path.join(shortsDir(), id);
  fs.mkdirSync(dir, { recursive: true });
  const started = Date.now();
  log("Planning the short…");
  const planned = await planShort({ topic, script, instructions });
  const { note, usage, model } = planned;
  let short = planned.short;
  const planMs = Date.now() - started;
  if (narrate) {
    log("Recording the narration with ElevenLabs…");
    short = await narrateImpl(short, { log: (line) => log(`  ${line}`) });
    log(`Narrated: ${short.durationSec.toFixed(1)} s, ${short.narration.characters} characters spent.`);
  }
  writeJson(path.join(dir, "short.json"), short);
  fs.writeFileSync(path.join(dir, "copy.md"), copyMarkdown(short), "utf8");
  log(`Planned ${short.scenes.length} scenes, ${short.durationSec} s, by ${short.planner} in ${(planMs / 1000).toFixed(1)} s.`);
  const tmp = await makeTempDir("short-board");
  try {
    const project = path.join(tmp, "kit");
    await makeKitProject(short, project);
    const storyboard = path.join(dir, "storyboard.jpg");
    log("Drawing the storyboard…");
    await kitBoard(project, storyboard, { tmp });
    writeJson(path.join(dir, "plan-run.json"), { planner: short.planner, model: model ?? null, note, usage, planMs });
    return { id, dir, short, note, usage, storyboard };
  } finally {
    await removeTempDir(tmp);
  }
}

/**
 * Step 2: render a planned short (reads `<dir>/short.json`). Draws the animation with the kit, checks it, then
 * renders the clip with the edit engine. Returns `{ id, dir, files, checks, kitCheck, timings }`.
 */
export async function renderShort({ id, platform = "tiktok", skillId = null, log = () => {} }) {
  assertEnabled();
  const dir = path.join(shortsDir(), id);
  const short = JSON.parse(fs.readFileSync(path.join(dir, "short.json"), "utf8"));
  const timings = {};
  const tmp = await makeTempDir("short-render");
  try {
    const project = path.join(tmp, "kit");
    await makeKitProject(short, project);
    let t = Date.now();
    log("Checking every frame…");
    const frameCheck = await kitCheck(project, { tmp });
    timings.checkSec = (Date.now() - t) / 1000;
    t = Date.now();
    log("Drawing the animation…");
    const anim = await kitFinal(project, path.join(tmp, "animation.mp4"), { tmp });
    timings.drawSec = (Date.now() - t) / 1000;

    t = Date.now();
    log("Adding captions, title, sound and checks…");
    let picture = anim;
    if (short.narration?.lines?.length) {
      log("Laying the narration under the picture…");
      picture = path.join(tmp, "animation-voiced.mp4");
      await runFfmpegIn(tmp, narrationMuxArgs(short, anim, picture), { timeoutMs: 120_000 });
    }
    const source = await probeMedia(picture);
    const musicId = musicForMood(short.music);
    const skill = await skillForClip(skillId ?? short.skillId);
    const deps = makeEditDeps([skill]);
    const { edl, errors } = buildShortEdl({ short, skill, source, platform, clipId: id, musicId, deps });
    if (errors.length > 0) throw new Error(`The edit could not be built: ${errors.join("; ")}`);
    writeJson(path.join(dir, "edl.json"), edl);
    const result = await renderClip({ edl, sourcePath: picture, outDir: dir, baseName: id, title: short.title, deps });
    timings.editSec = (Date.now() - t) / 1000;
    writeJson(path.join(dir, "render-run.json"), { platform, skill: skill.id, music: edl.audio.music?.id ?? null, narrated: Boolean(short.narration), timings, kitCheck: frameCheck, checks: result.checks?.status ?? null, notes: result.notes ?? [] });
    return { id, dir, files: result.files, checks: result.checks, kitCheck: frameCheck, timings, skill: skill.id };
  } finally {
    await removeTempDir(tmp);
  }
}

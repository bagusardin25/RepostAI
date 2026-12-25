import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dataRoot } from "../../lib/paths.js";
import { buildAss, countAssEvents } from "./ass.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BUILTIN_SKILLS_DIR = path.resolve(HERE, "../../skills");

/** The EDL as a render mode sees it: safe drops the heavy effects, plain keeps one static centre crop. */
export function effectiveEdl(edl, mode) {
  if (mode === "full") return edl;
  const copy = structuredClone(edl);
  if (mode === "safe") {
    copy.zooms = [];
    copy.grade.lut = null;
    copy.grade.vignette = 0;
    copy.grade.grain = 0;
    copy.grade.sharpen = 0;
    for (const t of copy.transitions) if (t.type === "whip" || t.type === "zoom") t.type = "flash";
    return copy;
  }
  // plain: the whole refined window as one piece, no effects, no burned text
  const fps = copy.output.fps;
  const start = Math.floor(copy.window.startSec * fps + 1e-6) / fps;
  const end = Math.floor(copy.window.endSec * fps + 1e-6) / fps;
  const len = Math.round((end - start) * 10000) / 10000;
  copy.segments = [
    { id: "s1", srcStart: Math.round(start * 10000) / 10000, srcEnd: Math.round(end * 10000) / 10000, outStart: 0, outEnd: len, crop: { cx: 0.5, cy: 0.5, zoom: 1 }, panTo: null },
  ];
  copy.reframe = { ...copy.reframe, mode: "center" };
  copy.zooms = [];
  copy.transitions = [];
  copy.intro = { type: "none", durationSec: 0 };
  copy.outro = { type: "none", durationSec: 0 };
  copy.subtitles = { ...copy.subtitles, enabled: false, cues: [] };
  copy.hook = { ...copy.hook, enabled: false, lines: [], text: "" };
  copy.grade = { preset: "neutral", lut: null, vignette: 0, grain: 0, sharpen: 0 };
  copy.audio = { ...copy.audio, highpassHz: 0, compressor: false, denoise: false, sfx: [], music: null };
  copy.durationSec = len;
  return copy;
}

/** Folders that may hold fonts for a skill: its own `assets/fonts`, then the data folder's `fonts`. */
export function fontDirsFor(skillId) {
  const dirs = [];
  if (/^[a-z0-9][a-z0-9-]*$/.test(String(skillId ?? ""))) {
    dirs.push(path.join(process.env.SKILLS_DIR || path.join(dataRoot(), "skills"), skillId, "assets", "fonts"));
    dirs.push(path.join(BUILTIN_SKILLS_DIR, skillId, "assets", "fonts"));
  }
  dirs.push(path.join(dataRoot(), "fonts"));
  return dirs;
}

/**
 * Writes what a graph reads into `tmpDir` (relative names only): `subs.ass`, `look.cube`, `fonts/*`.
 * Returns `{ assFile, assText, lutFile, fontsDir, notes }`; each is null when not made.
 */
export function prepareAssets({ edl, tmpDir, caps, lutResolver = null }) {
  const notes = [];
  let assFile = null;
  let assText = null;
  const text = buildAss(edl);
  if (text && countAssEvents(text) > 0) {
    if (caps?.filters?.ass || caps?.filters?.subtitles) {
      fs.writeFileSync(path.join(tmpDir, "subs.ass"), text);
      assFile = "subs.ass";
      assText = text;
    }
  }
  let lutFile = null;
  const lut = edl.grade.lut;
  if (lut) {
    const source = lut.path && fs.existsSync(lut.path) ? lut.path : lutResolver?.(lut.skillId, lut.file);
    if (source && fs.existsSync(source)) {
      fs.copyFileSync(source, path.join(tmpDir, "look.cube"));
      lutFile = "look.cube";
    } else {
      notes.push("The colour look file is missing, so it was skipped");
    }
  }
  let fontsDir = null;
  for (const dir of fontDirsFor(edl.skill?.id)) {
    let entries = [];
    try {
      entries = fs.readdirSync(dir).filter((f) => /\.(ttf|otf)$/i.test(f));
    } catch {
      continue;
    }
    for (const file of entries) {
      fs.mkdirSync(path.join(tmpDir, "fonts"), { recursive: true });
      fs.copyFileSync(path.join(dir, file), path.join(tmpDir, "fonts", file));
      fontsDir = "fonts";
    }
  }
  return { assFile, assText, lutFile, fontsDir, notes };
}

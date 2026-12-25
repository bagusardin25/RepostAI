import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { videoKitScript } from "../edit/videokit.js";
import { FPS, HEIGHT, WIDTH } from "./library.js";

// Animated shorts, step 2 (docs/animated-shorts/PLAN.md): a ShortSpec -> a temporary video-kit folder -> storyboard
// image and a silent 9:16 mp4. The kit is used read-only: `new` copies its template into our temp folder, and our own
// page (backend/anim/page) draws the short. The caller deletes the folder.

const execFileAsync = promisify(execFile);
const PAGE_DIR = fileURLToPath(new URL("../../anim/page/", import.meta.url));
export const PAGE_FILES = ["toon.js", "scenes.js"];

const posix = (p) => String(p).split(path.sep).join("/");

/** The kit timeline (the same shape `tools/timeline.py` writes) for a ShortSpec. Pure. */
export function shortTimeline(short) {
  const scenes = {};
  const keys = {};
  const notes = {};
  for (const s of short.scenes) {
    scenes[s.id] = [s.start, s.end];
    keys[s.id] = Math.round((s.start + (s.end - s.start) * 0.72) * 1000) / 1000;
    notes[s.id] = `${s.template} · ${s.character}${s.partner ? ` vs ${s.partner}` : ""} · ${s.backdrop} — “${s.line}”`;
  }
  return {
    title: short.title,
    width: WIDTH,
    height: HEIGHT,
    duration: short.durationSec,
    fps: FPS,
    scenes,
    events: {},
    keys,
    notes,
    audio: [],
    master: { rms_db: -21, peak_db: -1, duck_db: 6 },
  };
}

const TIMELINE_PY = `"""RepostAI animated short: the timeline is written by backend/pipeline/anim/kit.js into tools/tl.json."""
import json, sys
from pathlib import Path
ROOT = Path(sys.argv[1] if len(sys.argv) > 1 else ".")
tl = json.loads((ROOT / "tools" / "tl.json").read_text(encoding="utf-8"))
(ROOT / "timeline.json").write_text(json.dumps(tl, ensure_ascii=False, indent=1), encoding="utf-8", newline="")
(ROOT / "anim" / "timeline.js").write_text("window.TL=" + json.dumps(tl, ensure_ascii=False) + ";", encoding="utf-8", newline="")
print(json.dumps(dict(size=f"{tl['width']}x{tl['height']}", duration=tl["duration"], fps=tl["fps"], scenes=tl["scenes"]), ensure_ascii=False))
`;

const INDEX_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>RepostAI short</title>
<style>html,body{margin:0;background:#111}canvas{display:block;max-width:100vw;max-height:100vh;margin:auto}</style></head>
<body><canvas id="c" width="${WIDTH}" height="${HEIGHT}"></canvas>
<script src="timeline.js"></script>
<script>{ const c = document.getElementById('c'); if (window.TL && TL.width) { c.width = TL.width; c.height = TL.height; } }</script>
<script src="short.js"></script>
<script src="core.js"></script>
<script src="rig.js"></script>
<script src="toon.js"></script>
<script src="scenes.js"></script>
</body></html>
`;

/** Files our page adds to a kit folder, as `{ relativePath: contents }`. Pure apart from reading backend/anim/page. */
export function pageFiles(short) {
  const files = {
    "anim/index.html": INDEX_HTML,
    "anim/short.js": `window.SHORT=${JSON.stringify(short)};\n`,
    "tools/tl.json": JSON.stringify(shortTimeline(short), null, 1),
    "tools/timeline.py": TIMELINE_PY,
  };
  for (const name of PAGE_FILES) files[`anim/${name}`] = fs.readFileSync(path.join(PAGE_DIR, name), "utf8");
  return files;
}

/**
 * How a kit command is run. With VIDEO_KIT_LEASE (this PC's with-lease.mjs) renders wait for the machine's heavy
 * lease; without it (a server) the kit runs directly. Returns `{ file, args }` for execFile.
 */
export function kitCommand(args, env = process.env) {
  const script = videoKitScript();
  if (!script) throw new Error("video-kit is not configured: set VIDEO_KIT_DIR to the folder that holds build.mjs");
  const lease = env.VIDEO_KIT_LEASE;
  if (lease && fs.existsSync(lease)) {
    const quoted = [script, ...args].map((a) => (/^[\w.:/=-]+$/.test(a) ? a : `"${posix(a).replace(/"/g, "")}"`)).join(" ");
    return { file: process.execPath, args: [lease, "heavy", "--wait", "540", "--", `node ${quoted}`] };
  }
  return { file: process.execPath, args: [script, ...args] };
}

async function runKit(args, { timeoutMs = 600_000, env = process.env } = {}) {
  const { file, args: argv } = kitCommand(args, env);
  try {
    const { stdout, stderr } = await execFileAsync(file, argv, { windowsHide: true, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, env });
    return { stdout: String(stdout), stderr: String(stderr) };
  } catch (error) {
    const tail = `${error?.stdout ?? ""}\n${error?.stderr ?? error?.message ?? ""}`.trim().split(/\r?\n/).slice(-8).join("\n");
    throw new Error(`video-kit ${args[0]} failed: ${tail}`);
  }
}

/** Makes the kit folder for a short in `dir` (must be empty or missing). */
export async function makeKitProject(short, dir, opts = {}) {
  await runKit(["new", dir], { ...opts, timeoutMs: 60_000 });
  for (const [rel, text] of Object.entries(pageFiles(short))) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text, "utf8");
  }
  const vj = path.join(dir, "video.json");
  const config = JSON.parse(fs.readFileSync(vj, "utf8"));
  config.title = short.title;
  fs.writeFileSync(vj, JSON.stringify(config, null, 2), "utf8");
  return dir;
}

const tmpArgs = (tmp) => (tmp ? ["--tmp", tmp] : []);

/** Storyboard image (one key frame per scene, with its note). */
export async function kitBoard(dir, out, { tmp, ...opts } = {}) {
  await runKit(["board", "--root", dir, "--out", out, "--per", "1", "--quiet-gpu", ...tmpArgs(tmp)], opts);
  return out;
}

/** Automatic frame checks (cast out of frame, jumps, flicker, impure render). Returns the kit's report text. */
export async function kitCheck(dir, { tmp, ...opts } = {}) {
  try {
    const { stdout } = await runKit(["check", "--root", dir, "--step", "2", "--quiet-gpu", ...tmpArgs(tmp)], opts);
    return { ok: !/ISSUES \d+/.test(stdout), report: stdout.trim() };
  } catch (error) {
    return { ok: false, report: String(error.message) };
  }
}

/** The silent animation as an mp4 (sound is added by the edit engine). */
export async function kitFinal(dir, out, { tmp, ...opts } = {}) {
  await runKit(["final", "--root", dir, "--out", out, "--no-mix", "--no-credits", "--replace", "--quiet-gpu", ...tmpArgs(tmp)], opts);
  if (!fs.existsSync(out)) throw new Error("video-kit final wrote no video");
  return out;
}

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** The kit's `build.mjs`, or null when VIDEO_KIT_DIR is not set or does not hold one. Read-only use. */
export function videoKitScript() {
  const dir = process.env.VIDEO_KIT_DIR;
  if (!dir) return null;
  const script = path.join(dir, "build.mjs");
  return fs.existsSync(script) ? script : null;
}

export function videoKitConfigured() {
  return videoKitScript() !== null;
}

/** `check --video` stdout → `{ ok, issues, info }`. `ok` is null when neither marker is present. */
export function parseKitCheck(stdout, stderr = "") {
  const lines = String(stdout ?? "").split(/\r?\n/);
  const issues = lines.filter((l) => /^ {2}- /.test(l)).map((l) => l.replace(/^ {2}- /, "").trim());
  const info = lines.filter((l) => /^ {2}info: /.test(l)).map((l) => l.replace(/^ {2}info: /, "").trim());
  const okLine = lines.some((l) => /^OK: no issues/.test(l.trim()));
  const issuesLine = lines.some((l) => /^ISSUES \d+/.test(l.trim()));
  if (issuesLine) return { ok: false, issues, info };
  if (okLine) return { ok: true, issues: [], info };
  const first = String(stderr ?? "").split(/\r?\n/).find((l) => l.trim()) ?? String(stdout ?? "").split(/\r?\n/).find((l) => l.trim()) ?? "no output";
  return { ok: null, issues: [`video-kit check could not run: ${first.trim()}`], info };
}

/** `verify` stdout → `{ ok, line, issues }`. */
export function parseKitVerify(stdout, stderr = "") {
  const lines = String(stdout ?? "").split(/\r?\n/).map((l) => l.trimEnd());
  const verifyLine = lines.find((l) => l.includes("x1920")) ?? null;
  const fail = lines.find((l) => /^FAIL/.test(l.trim()));
  if (fail) return { ok: false, line: verifyLine, issues: [fail.trim()] };
  if (lines.some((l) => l.trim() === "OK")) return { ok: true, line: verifyLine, issues: [] };
  const first = String(stderr ?? "").split(/\r?\n/).find((l) => l.trim()) ?? lines.find((l) => l.trim()) ?? "no output";
  return { ok: null, line: verifyLine, issues: [`video-kit verify could not run: ${first.trim()}`] };
}

async function runKit(args, { tmpDir, timeoutMs = 120_000 }) {
  const script = videoKitScript();
  if (!script) throw new Error("video-kit is not configured");
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [script, ...args], {
      cwd: tmpDir,
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
    });
    return { stdout: String(stdout), stderr: String(stderr), error: null };
  } catch (error) {
    // the kit exits non-zero when it finds issues; its stdout still carries the verdict
    return { stdout: String(error?.stdout ?? ""), stderr: String(error?.stderr ?? error?.message ?? ""), error };
  }
}

/**
 * Runs the kit's `check --video` on a rendered mp4. `cuts` are output seconds of deliberate cuts.
 * Read-only: runs in `tmpDir` with `--root <tmpDir>` and never passes `--out`.
 */
export async function videoKitCheck(videoPath, cuts = [], { tmpDir, timeoutMs } = {}) {
  const args = ["check", "--video", path.resolve(videoPath), "--root", tmpDir];
  const list = [...new Set(cuts.map((c) => Number(c).toFixed(2)))].join(",");
  if (list) args.push("--cuts", list);
  const { stdout, stderr } = await runKit(args, { tmpDir, timeoutMs });
  return parseKitCheck(stdout, stderr);
}

/** Runs the kit's `verify <mp4> --size … --fps … --seconds … --audio`. */
export async function videoKitVerify(videoPath, { width = 1080, height = 1920, fps, seconds }, { tmpDir, timeoutMs } = {}) {
  const args = ["verify", path.resolve(videoPath), "--size", `${width}x${height}`, "--fps", String(fps), "--seconds", String(seconds), "--audio", "--root", tmpDir];
  const { stdout, stderr } = await runKit(args, { tmpDir, timeoutMs });
  return parseKitVerify(stdout, stderr);
}

/**
 * Change times the kit should expect: every segment boundary, punch zoom edge, non-cut transition and the hook end,
 * plus every caption event (a cue appearing or leaving, a word being highlighted). The kit reads each `--cuts`
 * time as an expected jump, so burned subtitles are no longer reported as jumps. The built-in checks stay the
 * source of truth; this only keeps the kit's own report quiet about changes the edit made on purpose.
 */
export function expectedCuts(edl) {
  const cuts = [];
  for (const seg of edl.segments.slice(0, -1)) cuts.push(seg.outEnd);
  for (const zoom of edl.zooms) cuts.push(zoom.start, zoom.end);
  for (const t of edl.transitions) cuts.push(t.at - t.durationSec / 2, t.at, t.at + t.durationSec / 2);
  if (edl.hook.enabled) cuts.push(edl.hook.end);
  if (edl.subtitles?.enabled) {
    for (const cue of edl.subtitles.cues ?? []) {
      cuts.push(cue.start, cue.end);
      for (const word of cue.words ?? []) cuts.push(word.start);
    }
  }
  // A zoom that ends with the clip eases out on its last frame, so the end itself counts as an expected change.
  return cuts.filter((t) => t > 0 && t <= edl.durationSec).map((t) => Math.round(t * 100) / 100);
}

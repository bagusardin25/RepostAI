import { ffmpegPath } from "../ffmpeg.js";
import { runFfmpegIn } from "./run.js";

/** Filters the render refuses to start without (SPEC §E.7). */
export const REQUIRED_FILTERS = [
  "trim", "atrim", "setpts", "asetpts", "concat", "crop", "scale", "fps", "setsar", "format", "afade",
  "aformat", "amix", "adelay", "volume", "loudnorm", "anull", "null", "split", "asplit",
];

/** Filters with a fallback, reported by /api/health. */
export const OPTIONAL_FILTERS = [
  "ass", "subtitles", "perspective", "zoompan", "lut3d", "blend", "eq", "curves", "colortemperature",
  "colorbalance", "hue", "vignette", "noise", "unsharp", "gblur", "boxblur", "sidechaincompress",
  "acompressor", "afftdn", "highpass", "drawgrid", "blackdetect", "freezedetect", "silencedetect",
  "ebur128", "volumedetect", "signalstats", "tile", "select", "pad", "overlay", "aloop", "atrim",
  "anoisesrc", "aevalsrc", "bandpass", "lowpass", "aresample", "fade",
];

const HEX_TIME = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/;

/** Parses the stderr of `ffmpeg -hide_banner -i <file>` (no ffprobe: ffmpeg-static ships none). */
export function parseProbe(stderr) {
  const text = String(stderr ?? "");
  const dur = text.match(HEX_TIME);
  const durationSec = dur ? Number(dur[1]) * 3600 + Number(dur[2]) * 60 + Number(dur[3]) : null;
  const videoLine = text.split(/\r?\n/).find((line) => /Stream #\d+:\d+.*: Video:/.test(line)) ?? "";
  const size = videoLine.match(/,\s*(\d{2,5})x(\d{2,5})/);
  const fpsMatch = videoLine.match(/(\d+(?:\.\d+)?)\s*fps/) ?? videoLine.match(/(\d+(?:\.\d+)?)\s*tbr/);
  const hasAudio = /Stream #\d+:\d+.*: Audio:/.test(text);
  return {
    durationSec,
    width: size ? Number(size[1]) : null,
    height: size ? Number(size[2]) : null,
    fps: fpsMatch ? Number(fpsMatch[1]) : null,
    hasAudio,
    hasVideo: Boolean(videoLine),
  };
}

/** `probeMedia(path)` → `{ durationSec, width, height, fps, hasAudio }`; throws when the file is unreadable. */
export async function probeMedia(filePath) {
  if (!ffmpegPath()) throw new Error("ffmpeg binary is not available");
  const { stderr } = await runFfmpegIn(null, ["-i", filePath], { allowFail: true, plain: true, timeoutMs: 30_000 });
  const info = parseProbe(stderr);
  if (!info.hasVideo || info.durationSec === null || !info.width) {
    const first = String(stderr).trim().split(/\r?\n/).filter(Boolean).slice(-1)[0] ?? "no output";
    throw new Error(`Cannot read media file: ${first}`);
  }
  return {
    durationSec: info.durationSec,
    width: info.width,
    height: info.height,
    fps: info.fps ?? 30,
    hasAudio: info.hasAudio,
  };
}

/** `ffmpeg -version` first line → `{ version, major }` (git builds such as `N-12345-g…` count as 8). */
export function parseVersion(text) {
  const line = String(text ?? "").split(/\r?\n/).find((l) => /^ffmpeg version/i.test(l)) ?? "";
  const match = line.match(/^ffmpeg version\s+(\S+)/i);
  const version = match ? match[1] : "unknown";
  const num = version.match(/^[nN]?-?(\d+)\.(\d+)/);
  let major = 0;
  if (num && !/^[nN]-/.test(version)) major = Number(num[1]);
  else if (/^[nN]-/.test(version) || /git/i.test(version)) major = 8;
  return { version, major };
}

/** `ffmpeg -hide_banner -filters` → set of filter names (6.1 prints 3 flag columns, 8.1 prints 2). */
export function parseFilterList(text) {
  const names = new Set();
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const match = line.match(/^\s([TSC.]{2,3})\s+([A-Za-z0-9_]+)\s+[AVN|]+->/);
    if (match) names.add(match[2]);
  }
  return names;
}

let memo = null;
let override = null;

/**
 * Probes the ffmpeg binary once per process: path, version, which filters exist, and the flag
 * that hands a graph file to ffmpeg. `{ path: null, … }` when there is no binary.
 */
export async function ffmpegCapabilities() {
  if (override) return override;
  if (memo) return memo;
  const bin = ffmpegPath();
  if (!bin) {
    memo = { path: null, version: null, major: 0, filters: {}, scriptFlag: "-filter_complex_script" };
    return memo;
  }
  let version = { version: "unknown", major: 0 };
  let names = new Set();
  try {
    const out = await runFfmpegIn(null, ["-hide_banner", "-version"], { plain: true, timeoutMs: 20_000 });
    version = parseVersion(out.stdout || out.stderr);
    const filters = await runFfmpegIn(null, ["-hide_banner", "-filters"], { plain: true, timeoutMs: 20_000 });
    names = parseFilterList(filters.stdout || filters.stderr);
  } catch {
    // leave version unknown and no filters; the render reports the missing ones
  }
  const flags = {};
  for (const name of new Set([...REQUIRED_FILTERS, ...OPTIONAL_FILTERS])) flags[name] = names.has(name);
  memo = {
    path: bin,
    version: version.version,
    major: version.major,
    filters: flags,
    scriptFlag: version.major >= 7 ? "-/filter_complex" : "-filter_complex_script",
  };
  return memo;
}

/** Tests: pass a capabilities object to force it, or nothing/null to probe again. */
export function resetCapabilitiesForTests(forced = null) {
  memo = null;
  override = forced;
}

/** The required filters missing from `caps`. */
export function missingRequired(caps) {
  return REQUIRED_FILTERS.filter((name) => !caps?.filters?.[name]);
}

/** The shape /api/health reports. */
export function capabilitiesForHealth(caps) {
  const missing = [...REQUIRED_FILTERS, ...OPTIONAL_FILTERS.filter((n) => n !== "atrim")].filter((n) => !caps?.filters?.[n]);
  return {
    available: Boolean(caps?.path),
    path: caps?.path ?? null,
    version: caps?.version ?? null,
    filters: caps?.filters ?? {},
    missing: [...new Set(missing)],
  };
}

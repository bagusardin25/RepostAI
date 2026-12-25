import { ffmpegPath } from "../ffmpeg.js";
import { runFfmpegIn } from "./run.js";
import { probeMedia } from "./probe.js";

const SILENCE_LINE = /\[((?:Parsed_)?silencedetect(?:@[A-Za-z0-9_]+|_\d+)?)\s+@\s+([0-9a-fA-Fx]+)\]\s+(silence_start|silence_end):\s*(-?[\d.]+)/g;

/**
 * Parses silencedetect output into one interval list per detector instance.
 * Instances are told apart by name when ffmpeg prints one (`silencedetect@dead`, `Parsed_silencedetect_2`);
 * ffmpeg 6.1 prints the bare name `silencedetect`, so those are told apart by their address.
 * `offsetSec` is added to every time; a start with no end ends at `endSec`.
 */
export function parseSilenceLog(stderr, { offsetSec = 0, endSec = null } = {}) {
  const text = String(stderr ?? "").replace(/\r/g, "\n");
  const instances = new Map();
  let match;
  SILENCE_LINE.lastIndex = 0;
  while ((match = SILENCE_LINE.exec(text))) {
    const [, name, address, kind, value] = match;
    const key = /@|_\d+$/.test(name) ? name : `${name}@@${address}`;
    if (!instances.has(key)) instances.set(key, { key, name, intervals: [], open: null });
    const inst = instances.get(key);
    const t = Math.max(0, Number(value)) + offsetSec;
    if (kind === "silence_start") {
      if (inst.open !== null) inst.intervals.push({ start: inst.open, end: t });
      inst.open = t;
    } else if (inst.open !== null) {
      inst.intervals.push({ start: inst.open, end: Math.max(t, inst.open) });
      inst.open = null;
    }
  }
  for (const inst of instances.values()) {
    if (inst.open !== null) {
      inst.intervals.push({ start: inst.open, end: endSec ?? inst.open });
      inst.open = null;
    }
    inst.intervals.sort((a, b) => a.start - b.start);
  }
  return [...instances.values()];
}

function totalLength(intervals) {
  return intervals.reduce((sum, i) => sum + (i.end - i.start), 0);
}

/** Splits parsed instances into `{ silences, pauses }` (dead air and short pauses). */
export function pickDetectors(instances) {
  const named = (needle, fallbackIndex) =>
    instances.find((i) => i.name.includes(needle)) ?? instances.find((i) => i.name.endsWith(`_${fallbackIndex}`));
  let dead = named("@dead", 2);
  let pause = named("@pause", 3);
  if (!dead || !pause) {
    // bare names: the pause detector uses a higher noise level and a shorter minimum, so it finds more
    const ranked = [...instances].sort((a, b) => totalLength(a.intervals) - totalLength(b.intervals));
    if (ranked.length >= 2) {
      dead = ranked[0];
      pause = ranked[ranked.length - 1];
    } else if (ranked.length === 1) {
      dead = ranked[0];
      pause = ranked[0];
    }
  }
  return { silences: dead?.intervals ?? [], pauses: pause?.intervals ?? [] };
}

/** Parses volumedetect's mean_volume / max_volume. */
export function parseVolume(stderr) {
  const text = String(stderr ?? "");
  const mean = text.match(/mean_volume:\s*(-?[\d.]+|-inf)\s*dB/);
  const max = text.match(/max_volume:\s*(-?[\d.]+|-inf)\s*dB/);
  const num = (m) => (m ? (m[1] === "-inf" ? -Infinity : Number(m[1])) : null);
  return { meanVolumeDb: num(mean), maxVolumeDb: num(max) };
}

function round3(x) {
  return Math.round(x * 1000) / 1000;
}

/**
 * One ffmpeg run on the audio only: dead air (`silences`), short pauses (`pauses`, used by word timing)
 * and the volume. Times are source seconds. A source with no audio returns without running ffmpeg.
 */
export async function analyzeWindow(sourcePath, opts) {
  const { startSec, endSec, silenceThresholdDb, minSilenceSec } = opts;
  const empty = { hasAudio: false, silences: [], pauses: [], meanVolumeDb: null, maxVolumeDb: null };
  if (!ffmpegPath()) return empty;
  const hasAudio = typeof opts.hasAudio === "boolean" ? opts.hasAudio : (await probeMedia(sourcePath)).hasAudio;
  if (!hasAudio) return empty;
  const len = Math.max(0.1, endSec - startSec);
  const thr = Number(silenceThresholdDb);
  const graph =
    `[0:a]aformat=channel_layouts=mono,asplit=3[a][b][c];` +
    `[a]silencedetect@dead=n=${thr}dB:d=${minSilenceSec}[o1];` +
    `[b]silencedetect@pause=n=${thr + 6}dB:d=0.06[o2];` +
    `[c]volumedetect[o3]`;
  const { stderr } = await runFfmpegIn(
    null,
    ["-ss", String(round3(startSec)), "-t", String(round3(len)), "-i", sourcePath, "-vn", "-filter_complex", graph,
      "-map", "[o1]", "-map", "[o2]", "-map", "[o3]", "-f", "null", "-"],
    { allowFail: false, timeoutMs: 90_000 },
  ).catch((error) => {
    // a source with a video stream only has no [0:a]: report it as no audio rather than failing
    if (/matches no streams|Stream specifier|Invalid stream/i.test(String(error?.stderr ?? error?.message))) return { stderr: null };
    throw error;
  });
  if (stderr === null) return empty;
  const instances = parseSilenceLog(stderr, { offsetSec: startSec, endSec });
  const { silences, pauses } = pickDetectors(instances);
  const clip = (list) =>
    list
      .map((i) => ({ start: round3(i.start), end: round3(Math.min(i.end, endSec)) }))
      .filter((i) => i.end > i.start);
  return { hasAudio: true, silences: clip(silences), pauses: clip(pauses), ...parseVolume(stderr) };
}

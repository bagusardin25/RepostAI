import { MIN_CLIP_SEC, PLATFORM_SPECS } from "../../lib/constants.js";
import { fitFontSize } from "./ass.js";
import { probeMedia } from "./probe.js";
import { runFfmpegIn } from "./run.js";
import { expectedCuts, videoKitCheck, videoKitConfigured, videoKitVerify } from "./videokit.js";

/** Automatic checks in the style of video-kit's check/verify (SPEC §F.1). Statuses: pass, warn, fail, skipped. */

const ORDER = { pass: 0, skipped: 0, warn: 1, fail: 2 };

function item(id, status, value, expected, message) {
  return { id, status, value: value ?? null, expected: expected ?? null, message };
}

export function worstStatus(items) {
  let worst = "pass";
  for (const it of items) if (ORDER[it.status] > ORDER[worst]) worst = it.status === "skipped" ? worst : it.status;
  return worst;
}

const round1 = (x) => Math.round(x * 10) / 10;
const round2 = (x) => Math.round(x * 100) / 100;
const fmtSec = (x) => `${round2(x)} s`;

// ---------------------------------------------------------------------------------------------
// Plan checks (before the render)

/** `planChecks(edl, validation)` → check items; `validation` = `{ notes, errors }` from validateEdl. */
export function planChecks(edl, validation = { notes: edl.notes ?? [], errors: [] }) {
  const out = [];
  const notes = validation.notes ?? [];
  const errors = validation.errors ?? [];
  if (errors.length > 0) out.push(item("plan.edl", "fail", errors.length, 0, errors[0]));
  else if (notes.length > 0) {
    const shown = notes.slice(0, 3).join("; ");
    out.push(item("plan.edl", "warn", notes.length, 0, `${notes.length} adjustment${notes.length === 1 ? "" : "s"}: ${shown}`));
  } else out.push(item("plan.edl", "pass", 0, 0, "The edit plan needed no changes"));

  const max = PLATFORM_SPECS[edl.platform]?.maxDuration ?? Infinity;
  const d = edl.durationSec;
  if (d < MIN_CLIP_SEC) out.push(item("plan.duration", "warn", round2(d), `${MIN_CLIP_SEC}-${max}`, `Clip is ${fmtSec(d)}, shorter than ${MIN_CLIP_SEC} s`));
  else if (d > max + 0.05) out.push(item("plan.duration", "warn", round2(d), `${MIN_CLIP_SEC}-${max}`, `Clip is ${fmtSec(d)}, longer than the ${max} s limit`));
  else out.push(item("plan.duration", "pass", round2(d), `${MIN_CLIP_SEC}-${max}`, `Clip is ${fmtSec(d)}`));

  const sub = edl.subtitles;
  if (!sub.enabled || sub.cues.length === 0) {
    out.push(item("plan.safe_area", "skipped", null, null, "No subtitles to place"));
  } else {
    const available = 1080 - sub.style.marginL - sub.style.marginR;
    let bad = 0;
    for (const cue of sub.cues) {
      const emph = cue.words.some((w) => w.emphasis !== "none") ? sub.style.emphasisScale : 100;
      const active = sub.effect === "karaoke" || sub.effect === "pop" ? sub.style.activeScale : 100;
      const fit = fitFontSize(cue.lines, { fontSize: sub.style.fontSize, maxWidthPx: available, uppercase: sub.style.uppercase, bold: sub.style.bold, scale: Math.max(emph, active) });
      if (!fit.fits) bad += 1;
    }
    out.push(
      bad === 0
        ? item("plan.safe_area", "pass", 0, 0, "Subtitles fit inside the safe area")
        : item("plan.safe_area", "warn", bad, 0, `${bad} subtitle${bad === 1 ? "" : "s"} may run into the screen edge`),
    );
  }

  const hook = edl.hook;
  if (!hook.enabled) out.push(item("plan.hook_fit", "skipped", null, null, "No title card"));
  else {
    const fit = fitFontSize(hook.lines, { fontSize: hook.style.fontSize, maxWidthPx: 900, uppercase: hook.style.uppercase, bold: true });
    if (hook.lines.length <= 3 && fit.fits) out.push(item("plan.hook_fit", "pass", hook.lines.length, 3, "Title card fits"));
    else out.push(item("plan.hook_fit", "warn", hook.lines.length, 3, "The title card is too long for the screen"));
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Detection pass

/** Parses the detection pass stderr (SPEC §F.1): black ranges, freeze ranges, loudness, silences, volume. */
export function parseDetection(stderr) {
  const text = String(stderr ?? "").replace(/\r/g, "\n");
  const black = [];
  for (const m of text.matchAll(/black_start:\s*(-?[\d.]+)\s+black_end:\s*(-?[\d.]+)\s+black_duration:\s*(-?[\d.]+)/g)) {
    black.push({ start: Number(m[1]), end: Number(m[2]), duration: Number(m[3]) });
  }
  const freeze = [];
  let open = null;
  for (const m of text.matchAll(/lavfi\.freezedetect\.(freeze_start|freeze_duration|freeze_end):\s*(-?[\d.]+)/g)) {
    const value = Number(m[2]);
    if (m[1] === "freeze_start") {
      if (open) freeze.push(open);
      open = { start: value, duration: null, end: null };
    } else if (m[1] === "freeze_duration" && open) open.duration = value;
    else if (m[1] === "freeze_end" && open) {
      open.end = value;
      freeze.push(open);
      open = null;
    }
  }
  if (open) freeze.push(open);
  for (const f of freeze) {
    if (f.duration === null && f.end !== null) f.duration = f.end - f.start;
  }

  const summary = text.slice(text.lastIndexOf("Summary:") >= 0 ? text.lastIndexOf("Summary:") : text.length);
  const num = (re) => {
    const m = summary.match(re);
    return m ? (m[1] === "-inf" ? -Infinity : Number(m[1])) : null;
  };
  const loudness = {
    i: num(/\bI:\s*(-?[\d.]+|-inf)\s*LUFS/),
    lra: num(/\bLRA:\s*(-?[\d.]+|-inf)\s*LU/),
    truePeak: num(/True peak:[\s\S]*?Peak:\s*(-?[\d.]+|-inf)\s*dBFS/),
  };
  const silences = [];
  let start = null;
  for (const m of text.matchAll(/silence_(start|end):\s*(-?[\d.]+)/g)) {
    if (m[1] === "start") start = Number(m[2]);
    else if (start !== null) {
      silences.push({ start, end: Number(m[2]) });
      start = null;
    }
  }
  const mean = text.match(/mean_volume:\s*(-?[\d.]+|-inf)\s*dB/);
  const max = text.match(/max_volume:\s*(-?[\d.]+|-inf)\s*dB/);
  const toNum = (m) => (m ? (m[1] === "-inf" ? -Infinity : Number(m[1])) : null);
  return { black, freeze, loudness, silences, meanVolumeDb: toNum(mean), maxVolumeDb: toNum(max) };
}

const DETECT_GRAPH =
  "[0:v]blackdetect=d=0.25:pix_th=0.10:pic_th=0.98,freezedetect=n=-60dB:d=2[vo];[0:a]asplit=3[x][y][z];" +
  "[x]ebur128=peak=true:framelog=quiet[ao1];[y]silencedetect=n=-45dB:d=1.5[ao2];[z]volumedetect[ao3]";

/** Builds the detection graph, dropping parts whose filters are missing. Returns `{ graph, maps, skipped }`. */
export function detectionGraph(caps) {
  const has = (n) => caps?.filters?.[n] !== false;
  const skipped = [];
  const video = [];
  if (has("blackdetect")) video.push("blackdetect=d=0.25:pix_th=0.10:pic_th=0.98");
  else skipped.push("blackdetect");
  if (has("freezedetect")) video.push("freezedetect=n=-60dB:d=2");
  else skipped.push("freezedetect");
  const audio = [];
  if (has("ebur128")) audio.push("[x]ebur128=peak=true:framelog=quiet[ao1]");
  else skipped.push("ebur128");
  if (has("silencedetect")) audio.push("[y]silencedetect=n=-45dB:d=1.5[ao2]");
  else skipped.push("silencedetect");
  if (has("volumedetect")) audio.push("[z]volumedetect[ao3]");
  else skipped.push("volumedetect");
  const parts = [];
  const maps = [];
  if (video.length > 0) {
    parts.push(`[0:v]${video.join(",")}[vo]`);
    maps.push("[vo]");
  }
  if (audio.length > 0) {
    parts.push(`[0:a]asplit=3[x][y][z]`);
    for (const a of audio) parts.push(a);
    for (const label of ["[ao1]", "[ao2]", "[ao3]"]) if (audio.some((a) => a.endsWith(label))) maps.push(label);
  }
  return { graph: parts.join(";"), maps, skipped };
}

function overlapsAny(range, ignore) {
  return ignore.some((g) => range.start < g.end && range.end > g.start);
}

function ignoredBlackRanges(edl) {
  const ranges = [];
  const pad = 0.15;
  if (edl.intro.type === "fade") ranges.push({ start: 0 - pad, end: edl.intro.durationSec + pad });
  if (edl.outro.type === "fade") ranges.push({ start: edl.durationSec - edl.outro.durationSec - pad, end: edl.durationSec + pad });
  for (const t of edl.transitions) {
    if (t.type === "fade") ranges.push({ start: t.at - t.durationSec / 2 - pad, end: t.at + t.durationSec / 2 + pad });
  }
  return ranges;
}

// ---------------------------------------------------------------------------------------------
// Rendered-file checks

/** Counts the video frames of a file by decoding it to nowhere (ffmpeg 6.1 prints no frame= line for -c copy). */
export async function countFrames(videoPath, tmpDir) {
  const { stderr } = await runFfmpegIn(tmpDir, ["-i", videoPath, "-map", "0:v:0", "-an", "-f", "null", "-"], { timeoutMs: 60_000 });
  const all = [...String(stderr).replace(/\r/g, "\n").matchAll(/frame=\s*(\d+)/g)];
  return all.length > 0 ? Number(all[all.length - 1][1]) : null;
}

/**
 * Evaluates a parsed detection result against the EDL → check items (pure; tested with captured stderr).
 */
export function evaluateDetection(edl, detection, { sourceHadAudio = true, jumpCuts = true, skipped = [] } = {}) {
  const out = [];
  const d = edl.durationSec;
  const skip = (id, what) => item(id, "skipped", null, null, `${what} check is not available in this ffmpeg`);

  if (skipped.includes("blackdetect")) out.push(skip("video.black", "Black frame"));
  else {
    const ignore = ignoredBlackRanges(edl);
    const real = detection.black.filter((b) => !overlapsAny({ start: b.start, end: b.end }, ignore));
    const total = real.reduce((n, b) => n + b.duration, 0);
    if (real.length === 0) out.push(item("video.black", "pass", 0, 0, "No black frames"));
    else if (total >= 1.0 || total > d * 0.1) out.push(item("video.black", "fail", round2(total), 0, `${fmtSec(total)} of black picture, first at ${fmtSec(real[0].start)}`));
    else out.push(item("video.black", "warn", round2(total), 0, `${fmtSec(total)} of black picture at ${fmtSec(real[0].start)}`));
  }

  if (skipped.includes("freezedetect")) out.push(skip("video.freeze", "Frozen picture"));
  else {
    // a freeze that runs to the end of the file has no freeze_end line
    const frozen = detection.freeze.reduce((n, f) => n + (f.duration ?? Math.max(0, d - f.start)), 0);
    if (detection.freeze.length === 0) out.push(item("video.freeze", "pass", 0, 0, "No frozen picture"));
    else if (frozen >= d * 0.5) out.push(item("video.freeze", "fail", round2(frozen), 0, `${fmtSec(frozen)} of the clip is frozen`));
    else if (edl.reframe.mode === "fit-blur") out.push(item("video.freeze", "pass", round2(frozen), 0, `Still picture for ${fmtSec(frozen)} (normal for a slide or screen)`));
    else out.push(item("video.freeze", "warn", round2(frozen), 0, `Frozen picture for ${fmtSec(frozen)} at ${fmtSec(detection.freeze[0].start)}`));
  }

  if (!sourceHadAudio) {
    for (const [id, what] of [["audio.silence", "Silence"], ["audio.loudness", "Loudness"], ["audio.true_peak", "True peak"], ["audio.clipping", "Clipping"]]) {
      out.push(item(id, "skipped", null, null, `${what}: the source video has no sound`));
    }
    return out;
  }

  if (skipped.includes("silencedetect") && skipped.includes("volumedetect")) out.push(skip("audio.silence", "Silence"));
  else {
    const mean = detection.meanVolumeDb;
    if (mean !== null && mean < -60) out.push(item("audio.silence", "fail", mean, -60, `The sound is almost silent (mean ${round1(mean)} dB)`));
    else if (detection.silences.length > 0 && jumpCuts) {
      const first = detection.silences[0];
      out.push(item("audio.silence", "warn", detection.silences.length, 0, `${detection.silences.length} silent stretch${detection.silences.length === 1 ? "" : "es"} over 1.5 s, first at ${fmtSec(first.start)}`));
    } else out.push(item("audio.silence", "pass", detection.silences.length, 0, "No long silences"));
  }

  const target = edl.audio.loudness;
  if (skipped.includes("ebur128")) {
    out.push(skip("audio.loudness", "Loudness"));
    out.push(skip("audio.true_peak", "True peak"));
  } else {
    const I = detection.loudness.i;
    if (I === null || !Number.isFinite(I)) out.push(item("audio.loudness", "fail", null, target.i, "Loudness could not be measured: the sound is silent"));
    else {
      const delta = Math.abs(I - target.i);
      const status = delta <= 1.0 ? "pass" : delta <= 2.0 ? "warn" : "fail";
      out.push(item("audio.loudness", status, round1(I), target.i, `Loudness ${round1(I)} LUFS (target ${target.i})`));
    }
    const tp = detection.loudness.truePeak;
    if (tp === null || !Number.isFinite(tp)) out.push(item("audio.true_peak", "skipped", null, target.tp, "True peak could not be measured"));
    else {
      const status = tp <= target.tp + 0.5 ? "pass" : tp <= 0.0 ? "warn" : "fail";
      out.push(item("audio.true_peak", status, round1(tp), target.tp, `True peak ${round1(tp)} dBTP (limit ${target.tp})`));
    }
  }

  if (skipped.includes("volumedetect") || detection.maxVolumeDb === null) out.push(skip("audio.clipping", "Clipping"));
  else {
    const max = detection.maxVolumeDb;
    out.push(max <= -0.3 ? item("audio.clipping", "pass", max, -0.3, `Peak ${round1(max)} dB, no clipping`) : item("audio.clipping", "warn", max, -0.3, `Peak ${round1(max)} dB: the sound may clip`));
  }
  return out;
}

/**
 * Runs every after-render check and returns the full ChecksReport (plan checks included).
 * `args`: `{ videoPath, edl, planEdl?, sourceHadAudio, renderMode, burnedSubtitles, tmpDir, validation?, caps?, rev?, jumpCuts?, now? }`.
 * `edl` is what was rendered (a safe or plain render changes it); `planEdl` is the edit that was planned
 * (default `edl`) and decides the plan checks and whether text was expected on screen.
 */
export async function runChecks(args) {
  const {
    videoPath, edl, planEdl = edl, sourceHadAudio = edl.source.hasAudio, renderMode = "full", burnedSubtitles = false, tmpDir,
    validation = { notes: edl.notes ?? [], errors: [] }, caps = null, rev = 0, jumpCuts = true, now = Date.now(),
  } = args;
  const items = [...planChecks(planEdl, validation)];
  const platformMax = PLATFORM_SPECS[edl.platform]?.maxDuration ?? Infinity;

  let media = null;
  try {
    media = await probeMedia(videoPath);
  } catch (error) {
    items.push(item("verify.size", "fail", null, "1080x1920", `The rendered file could not be read: ${error.message}`));
  }
  if (media) {
    const sizeOk = media.width === 1080 && media.height === 1920;
    items.push(item("verify.size", sizeOk ? "pass" : "fail", `${media.width}x${media.height}`, "1080x1920", sizeOk ? "Size 1080x1920" : `Size is ${media.width}x${media.height}, not 1080x1920`));
    const fpsOk = Math.abs(media.fps - edl.output.fps) <= 0.01;
    items.push(item("verify.fps", fpsOk ? "pass" : "fail", media.fps, edl.output.fps, fpsOk ? `${media.fps} fps` : `${media.fps} fps, expected ${edl.output.fps}`));
    const delta = Math.abs(media.durationSec - edl.durationSec);
    items.push(
      item("verify.duration", delta <= 0.1 ? "pass" : delta <= 0.5 ? "warn" : "fail", round2(media.durationSec), round2(edl.durationSec),
        `Length ${fmtSec(media.durationSec)}, planned ${fmtSec(edl.durationSec)}`),
    );
    let frames = null;
    try {
      frames = await countFrames(videoPath, tmpDir);
    } catch {
      frames = null;
    }
    const wanted = Math.round(edl.durationSec * edl.output.fps);
    if (frames === null) items.push(item("verify.frames", "warn", null, wanted, "Frames could not be counted"));
    else items.push(item("verify.frames", Math.abs(frames - wanted) <= 1 ? "pass" : "warn", frames, wanted, `${frames} frames, expected ${wanted}`));
    items.push(item("verify.audio", media.hasAudio ? "pass" : "fail", media.hasAudio ? "yes" : "no", "yes", media.hasAudio ? "Has sound" : "The clip has no sound track"));
    items.push(
      media.durationSec <= platformMax + 0.05
        ? item("verify.platform_max", "pass", round2(media.durationSec), platformMax, `Within the ${platformMax} s limit`)
        : item("verify.platform_max", "fail", round2(media.durationSec), platformMax, `${fmtSec(media.durationSec)} is over the ${platformMax} s limit`),
    );

    // detection pass
    const plan = detectionGraph(caps);
    if (plan.maps.length > 0 && media.hasAudio) {
      try {
        const { stderr } = await runFfmpegIn(tmpDir, ["-i", videoPath, "-filter_complex", plan.graph, ...plan.maps.flatMap((m) => ["-map", m]), "-f", "null", "-"], { timeoutMs: 120_000 });
        items.push(...evaluateDetection(edl, parseDetection(stderr), { sourceHadAudio, jumpCuts, skipped: plan.skipped }));
      } catch (error) {
        for (const id of ["video.black", "video.freeze", "audio.silence", "audio.loudness", "audio.true_peak", "audio.clipping"]) {
          items.push(item(id, "skipped", null, null, `Could not run the detection pass: ${String(error.message).split("\n")[0]}`));
        }
      }
    } else {
      for (const id of ["video.black", "video.freeze", "audio.silence", "audio.loudness", "audio.true_peak", "audio.clipping"]) {
        items.push(item(id, "skipped", null, null, "No detection filters available"));
      }
    }
  }

  const hasText = (planEdl.subtitles.enabled && planEdl.subtitles.cues.length > 0) || planEdl.hook.enabled;
  if (!hasText) items.push(item("subtitles.burned", "skipped", null, null, "No subtitles or title card in this clip"));
  else if (burnedSubtitles) items.push(item("subtitles.burned", "pass", "burned", "burned", "Subtitles are burned in"));
  else items.push(item("subtitles.burned", "warn", "not burned", "burned", "Subtitles were not burned into the picture (the .srt file is still there)"));

  items.push(
    renderMode === "full"
      ? item("render.mode", "pass", "full", "full", "Full render")
      : item("render.mode", "warn", renderMode, "full", renderMode === "safe" ? "Rendered in safe mode: zooms and colour effects were left out" : "Rendered in plain mode: crop and cut only"),
  );

  let videoKit = null;
  if (videoKitConfigured() && media) {
    const check = await videoKitCheck(videoPath, expectedCuts(edl), { tmpDir }).catch((e) => ({ ok: null, issues: [`video-kit check could not run: ${e.message}`], info: [] }));
    const verify = await videoKitVerify(videoPath, { fps: edl.output.fps, seconds: edl.durationSec }, { tmpDir }).catch((e) => ({ ok: null, line: null, issues: [`video-kit verify could not run: ${e.message}`] }));
    videoKit = { checkOk: check.ok, issues: [...check.issues, ...(verify.ok === true ? [] : verify.issues)], info: check.info, verifyOk: verify.ok, verifyLine: verify.line };
    items.push(
      check.ok === true
        ? item("videokit.check", "pass", "ok", "ok", "video-kit check: no issues")
        : item("videokit.check", "warn", check.ok === null ? "not run" : `${check.issues.length} issues`, "ok", check.issues[0] ?? "video-kit check found issues"),
    );
    items.push(
      verify.ok === true
        ? item("videokit.verify", "pass", "ok", "ok", "video-kit verify: OK")
        : item("videokit.verify", "warn", verify.ok === null ? "not run" : "FAIL", "ok", verify.issues[0] ?? "video-kit verify failed"),
    );
  } else {
    items.push(item("videokit.check", "skipped", null, null, "video-kit is not configured"));
    items.push(item("videokit.verify", "skipped", null, null, "video-kit is not configured"));
  }

  return {
    schemaVersion: 1,
    clipId: edl.clipId ?? null,
    rev,
    ranAt: Math.floor(now / 1000),
    status: worstStatus(items),
    renderMode,
    checks: items,
    videoKit,
  };
}

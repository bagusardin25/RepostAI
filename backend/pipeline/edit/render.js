import fs from "node:fs";
import path from "node:path";
import { effectiveEdl, prepareAssets } from "./assets.js";
import { runChecks } from "./checks.js";
import { buildAudioGraph, buildVideoGraph } from "./graph.js";
import { ffmpegCapabilities, missingRequired } from "./probe.js";
import { ffmpegThreads, graphFlag, runFfmpegIn } from "./run.js";
import { floorToGrid } from "./segments.js";
import { creditsMarkdown, resolveSound } from "./sounds.js";
import { buildSrt } from "./srt.js";
import { makeStoryboard } from "./storyboard.js";
import { makeTempDir, removeTempDir } from "./tmp.js";
import { defaultDeps } from "./edl.js";

/** Renders one EDL into the deliverables of a clip (SPEC §E.2). */

const fmt = (x) => String(Number(Number(x).toFixed(3)));

/** Parses the JSON block `loudnorm print_format=json` prints at the end of stderr. */
export function parseLoudnorm(stderr) {
  const blocks = String(stderr ?? "").match(/\{[^{}]*"input_i"[^{}]*\}/g);
  if (!blocks) return null;
  try {
    const json = JSON.parse(blocks[blocks.length - 1]);
    const n = (v) => (typeof v === "string" ? (v === "-inf" ? -Infinity : Number(v)) : v);
    return {
      input_i: n(json.input_i),
      input_tp: n(json.input_tp),
      input_lra: n(json.input_lra),
      input_thresh: n(json.input_thresh),
      target_offset: n(json.target_offset),
    };
  } catch {
    return null;
  }
}

/** The `-af` value for pass C: a linear second pass from the measurement, or a single pass for plain mode. */
export function loudnormFilter(loudness, measured) {
  const base = `I=${loudness.i}:TP=${loudness.tp}:LRA=${loudness.lra}`;
  if (!measured) return `loudnorm=${base}:print_format=summary,aresample=48000`;
  if (!Number.isFinite(measured.input_i)) return "aresample=48000";
  return (
    `loudnorm=${base}:measured_I=${measured.input_i}:measured_TP=${measured.input_tp}:measured_LRA=${measured.input_lra}:` +
    `measured_thresh=${measured.input_thresh}:offset=${measured.target_offset}:linear=true:print_format=summary,aresample=48000`
  );
}

function moveFile(from, to) {
  try {
    fs.renameSync(from, to);
  } catch (error) {
    if (error?.code !== "EXDEV" && error?.code !== "EPERM" && error?.code !== "EBUSY") throw error;
    fs.copyFileSync(from, to);
    fs.rmSync(from, { force: true });
  }
}

function revOf(baseName) {
  const m = String(baseName).match(/\.v(\d+)$/);
  return m ? Number(m[1]) : 0;
}

async function renderOnce({ edl, sourcePath, outDir, baseName, mode, onProgress, title, renderedAt, caps, deps }) {
  const tmp = makeTempDir(`render-${baseName}-`);
  try {
    const eff = effectiveEdl(edl, mode);
    const notes = [...eff.notes];
    const fps = eff.output.fps;
    const dur = eff.durationSec;
    const progress = (step, extra = {}) => {
      try {
        onProgress?.({ step, mode, ...extra });
      } catch {
        // a failing progress callback never fails a render
      }
    };
    progress("render");

    // sounds
    const resolved = { sfx: new Map(), music: null };
    if (mode !== "plain") {
      for (const cue of eff.audio.sfx) {
        if (!resolved.sfx.has(cue.id)) {
          const sound = await resolveSound(cue.id, { durationSec: dur }).catch(() => null);
          if (sound) resolved.sfx.set(cue.id, sound);
        }
      }
      if (eff.audio.music) resolved.music = await resolveSound(eff.audio.music.id, { durationSec: dur }).catch(() => null);
    }

    // files the graphs read
    const assets = prepareAssets({ edl: eff, tmpDir: tmp, caps, lutResolver: deps.lutPath });
    notes.push(...assets.notes);
    const srt = buildSrt(edl);
    if (srt) fs.writeFileSync(path.join(tmp, "out.srt"), srt);

    const off = Math.round(floorToGrid(Math.max(0, eff.window.startSec - 1), fps) * 1000) / 1000;
    const len = Math.round((eff.window.endSec - off + 1) * 1000) / 1000;

    // Pass A: audio mix
    const audio = buildAudioGraph(eff, { caps, off, len, sourcePath, hasAudio: eff.source.hasAudio, resolved, mode });
    notes.push(...audio.notes);
    fs.writeFileSync(path.join(tmp, "audio.txt"), audio.text);
    await runFfmpegIn(
      tmp,
      [...audio.inputs, ...graphFlag(caps, "audio.txt"), "-map", "[aout]", "-t", fmt(dur), "-c:a", "pcm_s16le", "-ar", "48000", "mix.wav"],
      { timeoutMs: 120_000 },
    );

    // Pass B: measure loudness (plain mode normalises in one pass instead)
    let measured = null;
    if (mode !== "plain") {
      const l = eff.audio.loudness;
      const { stderr } = await runFfmpegIn(tmp, ["-i", "mix.wav", "-af", `loudnorm=I=${l.i}:TP=${l.tp}:LRA=${l.lra}:print_format=json`, "-f", "null", "-"], { timeoutMs: 60_000 });
      measured = parseLoudnorm(stderr);
      if (!measured) notes.push("Loudness could not be measured; a single-pass normalisation was used");
      else if (!Number.isFinite(measured.input_i)) notes.push("The mixed sound is silent; loudness was not adjusted");
    }

    // Pass C: video + final audio
    const video = buildVideoGraph(eff, { caps, off, assFile: assets.assFile, lutFile: assets.lutFile, fontsDir: assets.fontsDir, mode });
    notes.push(...video.notes);
    fs.writeFileSync(path.join(tmp, "video.txt"), video.text);
    const af = loudnormFilter(eff.audio.loudness, mode === "plain" ? null : measured ?? null);
    const timeout = Math.max(180_000, 8_000 * dur + 60_000);
    await runFfmpegIn(
      tmp,
      [
        "-ss", fmt(off), "-t", fmt(len), "-i", sourcePath, "-i", "mix.wav",
        ...graphFlag(caps, "video.txt"),
        "-map", "[vout]", "-map", "1:a", "-af", af,
        "-threads", ffmpegThreads(),
        "-c:v", "libx264", "-preset", eff.output.x264Preset, "-crf", String(eff.output.crf),
        "-pix_fmt", "yuv420p", "-profile:v", "high", "-r", String(fps),
        "-c:a", "aac", "-b:a", `${eff.output.audioBitrateK}k`, "-ar", "48000",
        "-t", fmt(dur), "-movflags", "+faststart", "out.mp4",
      ],
      { timeoutMs: timeout },
    );

    // checks
    progress("checks");
    const burnedSubtitles = Boolean(video.burned && assets.assText);
    const checks = await runChecks({
      videoPath: path.join(tmp, "out.mp4"),
      edl: eff,
      planEdl: edl,
      sourceHadAudio: edl.source.hasAudio,
      renderMode: mode,
      burnedSubtitles,
      tmpDir: tmp,
      validation: { notes: edl.notes ?? [], errors: [] },
      caps,
      rev: revOf(baseName),
    });

    // storyboard (best effort: a missing tile filter or a failure never fails the clip)
    let board = null;
    try {
      board = await makeStoryboard({ edl: eff, videoPath: path.join(tmp, "out.mp4"), sourcePath, outPath: path.join(tmp, "storyboard.jpg"), tmpDir: tmp });
    } catch (error) {
      notes.push(`The storyboard could not be made: ${String(error.message).split("\n")[0]}`);
    }

    // credits
    const credits = creditsMarkdown({
      title: title ?? "",
      platform: edl.platform,
      fileName: `${baseName}.mp4`,
      renderedAt: renderedAt ?? new Date(),
      used: audio.used,
    });
    if (credits) fs.writeFileSync(path.join(tmp, "credits.md"), credits);

    fs.writeFileSync(path.join(tmp, "checks.json"), `${JSON.stringify(checks, null, 2)}\n`);

    // deliverables
    fs.mkdirSync(outDir, { recursive: true });
    const files = { mp4: null, srt: null, ass: null, storyboard: null, checks: null, credits: null };
    const place = (key, from, suffix) => {
      if (!fs.existsSync(path.join(tmp, from))) return;
      const name = `${baseName}${suffix}`;
      moveFile(path.join(tmp, from), path.join(outDir, name));
      files[key] = name;
    };
    place("mp4", "out.mp4", ".mp4");
    place("srt", "out.srt", ".srt");
    if (assets.assFile && mode !== "plain") place("ass", assets.assFile, ".ass");
    place("storyboard", "storyboard.jpg", ".storyboard.jpg");
    place("checks", "checks.json", ".checks.json");
    place("credits", "credits.md", ".credits.md");

    return {
      ok: true,
      mode,
      files,
      durationSec: dur,
      checks,
      storyboardTiles: board ? board.tiles : null,
      notes,
    };
  } finally {
    await removeTempDir(tmp);
  }
}

/**
 * Renders one clip. `mode` is where to start: full falls back to safe, then plain; all three failing throws
 * the first error. Temp folders are always removed; only deliverables are left in `outDir`.
 * @returns {Promise<object>} RenderResult
 */
export async function renderClip({ edl, sourcePath, outDir, baseName, mode = "full", onProgress, title = "", renderedAt, deps = defaultDeps }) {
  if (!sourcePath || !fs.existsSync(sourcePath)) throw new Error(`Source video not found: ${sourcePath}`);
  const caps = await ffmpegCapabilities();
  if (!caps.path) throw new Error("ffmpeg binary is not available");
  const missing = missingRequired(caps);
  if (missing.length > 0) throw new Error(`ffmpeg is missing required filters: ${missing.join(", ")}`);

  const order = mode === "full" ? ["full", "safe", "plain"] : mode === "safe" ? ["safe", "plain"] : ["plain"];
  let firstError = null;
  const failures = [];
  for (const attempt of order) {
    try {
      const result = await renderOnce({ edl, sourcePath, outDir, baseName, mode: attempt, onProgress, title, renderedAt, caps, deps });
      if (failures.length > 0) result.notes.unshift(...failures.map((f) => `The ${f.mode} render failed (${f.message}); used ${attempt} mode`));
      return result;
    } catch (error) {
      if (!firstError) firstError = error;
      failures.push({ mode: attempt, message: String(error.message).split("\n")[0].slice(0, 160) });
    }
  }
  throw firstError;
}

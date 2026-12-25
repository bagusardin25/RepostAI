/** Shared helpers for the edit-engine tests (not a test file itself). */
import fs from "node:fs";
import path from "node:path";
import { OPTIONAL_FILTERS, REQUIRED_FILTERS } from "./probe.js";

export const presets = JSON.parse(fs.readFileSync(new URL("./fixtures/presets.json", import.meta.url), "utf8"));

export function fixture(name) {
  return fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
}

/** A capabilities object with every filter present; `off` switches some off, `major` sets the version. */
export function allCaps({ off = [], major = 6 } = {}) {
  const filters = {};
  for (const name of new Set([...REQUIRED_FILTERS, ...OPTIONAL_FILTERS])) filters[name] = !off.includes(name);
  return { path: "ffmpeg", version: `${major}.0-test`, major, filters, scriptFlag: major >= 7 ? "-/filter_complex" : "-filter_complex_script" };
}

const SPOKEN = (
  "stop posting the same video everywhere because it never works. here is the rule i use now, one source, three jobs, " +
  "never copy paste. first find the sentence that makes sense when muted, and put it at second zero. second keep the " +
  "clip under 20 seconds unless the point needs more air. that is the whole product."
).split(" ");

/** `n` words of clip-local speech, `step` seconds apart starting at `start` (source seconds). */
export function sampleWords(n = 40, { start = 1, step = 0.3, length = 0.25 } = {}) {
  return Array.from({ length: n }, (_, i) => ({
    i,
    text: SPOKEN[i % SPOKEN.length],
    start: Math.round((start + i * step) * 1000) / 1000,
    end: Math.round((start + i * step + length) * 1000) / 1000,
    cue: Math.floor(i / 8),
  }));
}

export const sampleSource = { width: 1280, height: 720, fps: 30, durationSec: 60, hasAudio: true };
export const sampleSkill = { id: "test-skill", name: "Test skill", version: "1.0.0", source: "builtin", dir: "/skills/test-skill" };
export const fakeDeps = {
  resolveSkillAsset: (skill, rel) => `${skill.dir}/${rel}`,
  presetHash: () => "abc123def456",
  lutPath: () => null,
};
export const fakeZones = {
  subtitleMargins: (platform, position) => (position === "center" ? { alignment: 5, marginL: 160, marginR: 160, marginV: 0 } : { alignment: 2, marginL: 160, marginR: 160, marginV: 442 }),
  hookMarginV: () => 211,
};

/** buildEdl input for a preset id with 3 candidate segments over words 1.0 .. 13.0 s. */
export function sampleInput(presetId = "punchy-talking-head", over = {}) {
  const preset = structuredClone(presets[presetId]);
  const words = over.words ?? sampleWords(40);
  return {
    clipId: "clip-1",
    platform: "tiktok",
    planner: "fallback",
    window: { startSec: 1, endSec: 13 },
    plan: null,
    preset,
    skill: { ...sampleSkill, id: presetId, dir: `/skills/${presetId}` },
    words,
    segments: [
      { id: "s1", srcStart: 1, srcEnd: 5 },
      { id: "s2", srcStart: 5.5, srcEnd: 9 },
      { id: "s3", srcStart: 9.5, srcEnd: 13 },
    ],
    analysis: { hasAudio: true, silences: [], pauses: [], meanVolumeDb: -20, maxVolumeDb: -3 },
    source: sampleSource,
    hookText: "Stop posting the same video everywhere",
    safeZone: fakeZones,
    ...over,
  };
}

/** Writes the §I.4 test source (12 s, 1280x720@30, two silences) into `dir`. Needs ffmpeg. */
export async function makeTestSource(dir, name = "src.mp4") {
  const { runFfmpegIn } = await import("./run.js");
  const out = path.join(dir, name);
  await runFfmpegIn(
    dir,
    [
      "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=12",
      "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=48000:duration=12,volume='if(between(t,4,5.2)+between(t,8,8.9),0,0.5)':eval=frame",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", name,
    ],
    { timeoutMs: 60_000 },
  );
  return out;
}

/** A hand-written, valid EDL: 3 segments, a punch zoom, a fade transition, two cues and a box hook (30 fps, 1280x720 source). */
export function handEdl(over = {}) {
  const base = {
    schemaVersion: 1,
    clipId: "hand",
    platform: "tiktok",
    planner: "fallback",
    skill: { id: "hand", name: "Hand", version: "1.0.0", source: "builtin", presetHash: "000000000000" },
    source: { width: 1280, height: 720, fps: 30, durationSec: 12, hasAudio: true },
    window: { startSec: 1, endSec: 11 },
    output: { width: 1080, height: 1920, fps: 30, crf: 20, x264Preset: "veryfast", audioBitrateK: 160 },
    reframe: { mode: "subject", blurSigma: 40 },
    segments: [
      { id: "s1", srcStart: 1, srcEnd: 3, outStart: 0, outEnd: 2, crop: { cx: 0.5, cy: 0.5, zoom: 1 }, panTo: null },
      { id: "s2", srcStart: 5, srcEnd: 8, outStart: 2, outEnd: 5, crop: { cx: 0.4, cy: 0.5, zoom: 1.2 }, panTo: null },
      { id: "s3", srcStart: 9, srcEnd: 11, outStart: 5, outEnd: 7, crop: { cx: 0.5, cy: 0.5, zoom: 1 }, panTo: null },
    ],
    zooms: [{ start: 3, end: 4, scale: 1.2, style: "punch", ease: 0.06, focus: { cx: 0.5, cy: 0.42 } }],
    transitions: [{ afterSegment: "s2", at: 5, type: "fade", durationSec: 0.2 }],
    intro: { type: "none", durationSec: 0 },
    outro: { type: "none", durationSec: 0 },
    subtitles: {
      enabled: true,
      effect: "karaoke",
      style: {
        font: "Arial", bold: true, fontSize: 84, uppercase: true, primaryColour: "#FFFFFF", highlightColour: "#FFE14D",
        outlineColour: "#000000", outlineWidth: 6, shadowDepth: 2, backColour: "#000000B3", box: false, alignment: 2,
        marginL: 160, marginR: 160, marginV: 442, popInMs: 120, popInFromScale: 70, activeScale: 112,
        emphasisColours: ["#FFE14D", "#4DFF88"], emphasisScale: 115,
      },
      cues: [
        {
          start: 0.5, end: 1.6, text: "this is great", lines: ["THIS IS", "GREAT"],
          words: [
            { text: "THIS", start: 0.5, end: 0.8, line: 0, emphasis: "none" },
            { text: "IS", start: 0.8, end: 1.0, line: 0, emphasis: "none" },
            { text: "GREAT", start: 1.0, end: 1.4, line: 1, emphasis: "strong" },
          ],
        },
        {
          start: 2.5, end: 3.5, text: "Keep it under 20", lines: ["KEEP IT UNDER 20"],
          words: [
            { text: "KEEP", start: 2.5, end: 2.8, line: 0, emphasis: "none" },
            { text: "IT", start: 2.8, end: 3.0, line: 0, emphasis: "none" },
            { text: "UNDER", start: 3.0, end: 3.2, line: 0, emphasis: "keyword" },
            { text: "20", start: 3.2, end: 3.4, line: 0, emphasis: "none" },
          ],
        },
      ],
    },
    hook: {
      enabled: true, text: "STOP SCROLLING", lines: ["STOP", "SCROLLING"], start: 0, end: 2.4,
      style: { boxStyle: "box", font: "Arial", fontSize: 88, uppercase: true, textColour: "#111111", boxColour: "#FFE14D", animation: "bounce", marginV: 211 },
    },
    grade: { preset: "punchy", lut: null, vignette: 0.15, grain: 0, sharpen: 0.5 },
    audio: {
      loudness: { i: -14, tp: -1, lra: 9 }, highpassHz: 90, compressor: true, denoise: false,
      sfx: [{ id: "sfx:hit", at: 0, gainDb: -16, origin: "hook" }, { id: "sfx:tick", at: 3, gainDb: -16, origin: "zoom" }],
      music: null,
    },
    plan: null,
    durationSec: 7,
    notes: [],
  };
  return { ...base, ...over };
}

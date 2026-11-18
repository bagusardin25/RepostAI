import * as safeZone from "../../lib/safe-zones.js";
import { buildEdl, validateEdl } from "../edit/edl.js";
import { pauseAfter, wordWeight } from "../edit/words.js";

// Animated shorts, step 3 (docs/animated-shorts/PLAN.md): the silent animation becomes the source of a normal EDL, so
// the existing edit engine adds captions, the title card, sound effects, a music bed, loudness and its checks.

const r3 = (x) => Math.round(x * 1000) / 1000;

/**
 * Caption words with exact times: each scene's line is laid over its scene (0.2 s in, 0.3 s before the end), split
 * by syllable weight with a short pause after punctuation. `[{ i, text, start, end, cue }]`, cue = scene index.
 */
export function shortWords(short) {
  if (short.narration?.words?.length) return short.narration.words.map((w, i) => ({ ...w, i }));
  const words = [];
  short.scenes.forEach((scene, cue) => {
    const tokens = String(scene.line ?? "").split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return;
    const a = scene.start + 0.2;
    const b = Math.max(a + 0.4, scene.end - 0.3);
    const units = tokens.map((t, k) => ({ w: wordWeight(t), p: k < tokens.length - 1 ? pauseAfter(t) : 0 }));
    const total = units.reduce((n, u) => n + u.w + u.p, 0);
    let cursor = a;
    tokens.forEach((text, k) => {
      const len = ((b - a) * units[k].w) / total;
      words.push({ i: words.length, text, start: r3(cursor), end: r3(cursor + len), cue });
      cursor += len + ((b - a) * units[k].p) / total;
    });
  });
  return words;
}

/** One candidate segment per scene, in source seconds (the animation's own time). */
export function shortSegments(short) {
  return short.scenes.map((s) => ({ id: s.id, srcStart: s.start, srcEnd: s.end }));
}

/**
 * The skill's preset, adjusted for a drawn 9:16 source: no cuts, removals, crop or zooms (the animation moves by
 * itself), captions in the lower third (the stage is in the middle), sound effects and a music bed on, no grain.
 */
export function shortPreset(preset, { skillId = "clean-default", musicId = null, narrated = false } = {}) {
  const p = structuredClone(preset);
  Object.assign(p.pacing, { jumpCuts: false, removeFillers: false, removeFalseStarts: false, removeRepetitions: false });
  Object.assign(p.reframe, { mode: "center", allowPan: false, defaultFocus: { cx: 0.5, cy: 0.5 } });
  Object.assign(p.zoom, { enabled: false, autoEverySec: 0 });
  Object.assign(p.transitions, { default: "cut", allowed: ["cut"], intro: "none", outro: "none" });
  Object.assign(p.subtitles, { enabled: true, position: "lower" });
  p.hook.enabled = true;
  Object.assign(p.grade, { grain: 0, vignette: 0 });
  // a narrator is a clean studio voice: keep the skill's high-pass, no denoise; a silent drawing needs neither
  p.audio.highpassHz = narrated ? Math.max(60, Number(preset.audio.highpassHz) || 80) : 0;
  p.audio.denoise = false;
  p.audio.sfx = {
    ...p.audio.sfx,
    enabled: true,
    allowed: ["sfx:whoosh", "sfx:pop", "sfx:hit", "sfx:tick", "sfx:riser"],
    onHook: "sfx:hit",
    onTransition: null,
    onZoom: null,
    gainDb: Math.max(-16, Math.min(-10, Number(p.audio.sfx?.gainDb) || -14)),
    maxPerClip: 16,
  };
  p.audio.music = {
    ...p.audio.music,
    enabled: true,
    sound: musicId ?? (skillId === "hype-reel" ? "bed:pulse" : "bed:pad"),
    // under a narrator the music sits lower and ducks; alone it carries the short
    gainDb: narrated ? -22 : -20,
    duckDb: narrated ? Math.max(6, Number(preset.audio.music?.duckDb) || 8) : 0,
    fadeInSec: 0.4,
    fadeOutSec: 1.2,
  };
  return p;
}

/** Sound effects that follow the drawing: a swish into every scene, pops when props and list items appear. */
export function shortSfx(short, gainDb) {
  const out = [];
  short.scenes.forEach((s, index) => {
    const dur = s.end - s.start;
    if (index > 0) out.push({ id: "sfx:whoosh", at: Math.max(0, s.start - 0.12) });
    if (s.template === "hook") out.push({ id: "sfx:pop", at: s.start + Math.min(1.3, dur * 0.4) + 0.12 });
    if (s.template === "explain" && s.prop && s.prop !== "none") out.push({ id: "sfx:pop", at: s.start + 0.32 });
    if (s.template === "list") {
      const step = Math.min(1.4, (dur - 0.6) / Math.max(1, s.items.length));
      s.items.forEach((_, i) => out.push({ id: "sfx:tick", at: s.start + 0.35 + i * step }));
    }
    if (s.template === "compare") out.push({ id: "sfx:pop", at: s.start + 0.42 });
  });
  return out
    .filter((e) => e.at < short.durationSec - 0.1)
    .sort((a, b) => a.at - b.at)
    .map((e) => ({ ...e, at: r3(e.at), gainDb, origin: "plan" }));
}

/**
 * The EDL for a rendered short. `source` is probeMedia() of the animation; `skill` the registry skill (its preset is
 * adjusted by shortPreset). Returns validateEdl's `{ edl, notes, errors }`.
 */
export function buildShortEdl({ short, skill, source, platform = "tiktok", clipId = null, musicId = null, deps }) {
  const narrated = Boolean(short.narration?.lines?.length) && Boolean(source.hasAudio);
  const preset = shortPreset(skill.preset, { skillId: skill.id, musicId, narrated });
  const words = shortWords(short);
  const window = { startSec: 0, endSec: Math.min(short.durationSec, source.durationSec) };
  const plan = {
    removeWords: [], reframe: [], zooms: [], emphasis: [], transitions: [], sfx: [],
    titleCard: short.titleCard, gradePreset: null, notes: "Animated short: drawn by the library, edited by the skill.",
  };
  const edl = buildEdl(
    {
      clipId,
      platform,
      planner: short.planner === "claude" ? "claude" : "fallback",
      window,
      plan,
      preset,
      skill: { id: skill.id, name: skill.name, version: skill.version, source: skill.source, dir: skill.dir },
      words,
      segments: shortSegments(short).filter((s) => s.srcStart < window.endSec).map((s) => ({ ...s, srcEnd: Math.min(s.srcEnd, window.endSec) })),
      analysis: { hasAudio: narrated, silences: [], pauses: [], meanVolumeDb: null, maxVolumeDb: null },
      source: { width: source.width, height: source.height, fps: source.fps, durationSec: source.durationSec, hasAudio: narrated },
      hookText: short.titleCard,
      safeZone,
    },
    deps,
  );
  // The drawing's own beats replace the automatic sound effects (the hook hit stays first).
  const hook = edl.audio.sfx.filter((e) => e.origin === "hook");
  edl.audio.sfx = [...hook, ...shortSfx(short, preset.audio.sfx.gainDb).filter((e) => !hook.some((h) => Math.abs(h.at - e.at) < 0.3))];
  return validateEdl(edl, { sourceDurationSec: source.durationSec, platform }, deps);
}

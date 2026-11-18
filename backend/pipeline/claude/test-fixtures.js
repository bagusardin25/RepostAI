// Shared inputs for the Director tests (not a test file itself). Presets are copies of spec C.6.

export const CLEAN_PRESET = {
  schemaVersion: 1,
  extends: null,
  pacing: {
    jumpCuts: true, silenceThresholdDb: -35, minSilenceSec: 0.6, keepPaddingSec: 0.15, minSegmentSec: 1.0,
    removeFillers: true, removeFalseStarts: false, removeRepetitions: false,
    targetDurationSec: { tiktok: [15, 45], instagram: [20, 60], x: [10, 45] },
  },
  reframe: { mode: "subject", defaultFocus: { cx: 0.5, cy: 0.42 }, allowPan: false, maxPanPerSec: 0.05, blurSigma: 40 },
  zoom: { enabled: false, style: "push", scale: 1.06, maxScale: 1.1, minGapSec: 10, autoEverySec: 0, punchEaseSec: 0.12 },
  transitions: { default: "cut", allowed: ["cut"], durationSec: 0.12, intro: "none", outro: "fade", fadeSec: 0.4 },
  subtitles: {
    enabled: true, effect: "line", font: "Arial", bold: true, fontSize: 72, uppercase: false,
    primaryColour: "#FFFFFF", highlightColour: "#FFFFFF", outlineColour: "#000000", outlineWidth: 4, shadowDepth: 1,
    backColour: "#00000080", box: false, position: "lower", maxWordsPerCue: 6, maxCharsPerLine: 24, maxLines: 2,
    popInMs: 0, popInFromScale: 100, activeScale: 100,
    emphasis: { enabled: false, colours: ["#FFFFFF"], scale: 100, maxPerCue: 0, autoKeywords: false },
  },
  hook: {
    enabled: true, durationSec: 2.5, style: "plain", font: "Arial", fontSize: 76, uppercase: false,
    textColour: "#FFFFFF", boxColour: "#000000", maxChars: 48, animation: "fade",
  },
  grade: {
    preset: "clean", allowedPresets: ["clean", "neutral", "warm", "cool"], lut: null, lutStrength: 1,
    vignette: 0, grain: 0, sharpen: 0.3,
  },
  audio: {
    loudnessLufs: -14, truePeakDb: -1, lra: 11, highpassHz: 80, compressor: true, denoise: false,
    sfx: { enabled: false, allowed: [], onHook: null, onTransition: null, onZoom: null, gainDb: -16, maxPerClip: 0 },
    music: { enabled: false, sound: "bed:pad", gainDb: -28, duckDb: 10, fadeInSec: 0.6, fadeOutSec: 1.2 },
  },
  output: { fps: 30, crf: 20, x264Preset: "veryfast", audioBitrateK: 160 },
};

export const PUNCHY_PRESET = {
  ...structuredClone(CLEAN_PRESET),
  pacing: {
    jumpCuts: true, silenceThresholdDb: -35, minSilenceSec: 0.3, keepPaddingSec: 0.08, minSegmentSec: 0.6,
    removeFillers: true, removeFalseStarts: true, removeRepetitions: true,
    targetDurationSec: { tiktok: [15, 35], instagram: [20, 45], x: [10, 30] },
  },
  reframe: { mode: "subject", defaultFocus: { cx: 0.5, cy: 0.4 }, allowPan: false, maxPanPerSec: 0.05, blurSigma: 40 },
  zoom: { enabled: true, style: "punch", scale: 1.15, maxScale: 1.25, minGapSec: 3, autoEverySec: 6, punchEaseSec: 0.06 },
  transitions: { default: "cut", allowed: ["cut", "zoom", "flash"], durationSec: 0.12, intro: "none", outro: "none", fadeSec: 0.3 },
  subtitles: {
    ...structuredClone(CLEAN_PRESET.subtitles),
    effect: "karaoke",
    emphasis: { enabled: true, colours: ["#FFE14D", "#4DFF88"], scale: 115, maxPerCue: 1, autoKeywords: true },
  },
  grade: {
    preset: "punchy", allowedPresets: ["punchy", "clean", "vivid", "warm"], lut: null, lutStrength: 1,
    vignette: 0.15, grain: 0, sharpen: 0.5,
  },
  audio: {
    ...structuredClone(CLEAN_PRESET.audio),
    sfx: {
      enabled: true, allowed: ["sfx:pop", "sfx:whoosh", "sfx:hit", "sfx:tick"], onHook: "sfx:hit",
      onTransition: "sfx:whoosh", onZoom: "sfx:tick", gainDb: -16, maxPerClip: 6,
    },
  },
};

export const CATALOGUE = [
  { id: "punchy-talking-head", name: "Punchy talking head", description: "Fast jump cuts, punch-in zooms and karaoke captions for one person talking to camera.", tags: ["talking-head"], bestFor: ["talking_head", "vlog"] },
  { id: "clean-default", name: "Clean minimal", description: "Light jump cuts, plain readable captions and a clean grade. Safe for any video.", tags: ["default"], bestFor: ["talking_head", "interview", "presentation", "vlog", "other"] },
  { id: "hype-reel", name: "Hype reel", description: "Hard cuts, flashes and big zooms for high-energy moments.", tags: ["hype"], bestFor: ["vlog", "other"] },
];

export function skillInput(id = "clean-default", preset = CLEAN_PRESET) {
  const found = CATALOGUE.find((skill) => skill.id === id);
  return {
    id,
    name: found?.name ?? id,
    version: "1.0.0",
    source: "builtin",
    dir: `/skills/${id}`,
    body: `## When to use\nBody of ${id}.`,
    preset,
  };
}

/** 12 words over two cues, clip-local indices from 0, in source seconds. */
export function sampleWords() {
  const text = "Hey so um I used to spend four hours chopping clips";
  const list = text.split(" ");
  return list.map((word, i) => ({
    i,
    text: word,
    start: 8 + i * 0.4,
    end: 8 + i * 0.4 + 0.35,
    cue: i < 6 ? 0 : 1,
  }));
}

export function sampleSegments() {
  return [
    { id: "s1", srcStart: 8, srcEnd: 10.4 },
    { id: "s2", srcStart: 10.4, srcEnd: 13 },
  ];
}

export function sampleClipInput(platform = "tiktok", skill = skillInput()) {
  return {
    platform,
    window: { startSec: 8, endSec: 13 },
    skill,
    words: sampleWords(),
    segments: sampleSegments(),
    frames: [],
  };
}

export const PACK_PLAN = {
  sourceKind: "talking_head",
  clips: [
    { platform: "tiktok", startSec: 8, endSec: 26, reason: "0:08–0:26 · opens on the claim", hook: "Caption for TikTok, then a different hook for Reels, then a thread for X.", titleCard: "One hook per platform", caption: "Caption for TikTok, then a different hook for Reels.", hashtags: ["#tiktok", "#hook", "#reels"], skillId: "punchy-talking-head", skillReason: "One person to camera." },
    { platform: "instagram", startSec: 40, endSec: 70, reason: "0:40–1:10 · the rule", hook: "First, find the sentence that would still make sense if someone muted the video.", titleCard: "Find your muted sentence", caption: "Find the sentence that makes sense muted.", hashtags: ["#hook", "#video", "#sentence", "#muted"], skillId: "clean-default", skillReason: "A calm explanation." },
    { platform: "x", startSec: 74, endSec: 90, reason: "1:14–1:30 · the takeaway", hook: "If I approve a clip, I want the next one to remember that I hate cold intros.", titleCard: "Remember what I approve", caption: "A clipping partner that learns.", hashtags: ["#clipping"], skillId: "clean-default", skillReason: "Short takeaway." },
  ],
};

export const DRAFTS = {
  tiktokScript: { lines: ["Stop copying the same video.", "Each platform wants its own first three seconds."], onScreenText: "One source, three jobs", cta: "Follow for the next cut." },
  instagramCarousel: { slides: [{ title: "The problem", body: "Same clip everywhere." }, { title: "The rule", body: "One source, three jobs." }, { title: "Do this", body: "Hook first." }, { title: "Save", body: "Reuse it." }] },
  xThread: { tweets: ["Stop posting the same video everywhere.", "Three platforms, three hooks."] },
  linkedinPost: { text: "One source video, three jobs. Never copy-paste the same hook." },
};

export const EDIT_PLAN = {
  clips: [
    {
      platform: "tiktok",
      removeWords: [{ fromWord: 2, toWord: 2, reason: "filler" }],
      reframe: [{ segment: "s1", cx: 0.5, cy: 0.4, zoom: 1.1, panTo: null, subject: "the speaker" }, { segment: "s2", cx: 0.5, cy: 0.4, zoom: 1, panTo: null, subject: "the speaker" }],
      zooms: [{ fromWord: 6, toWord: 9, scale: 1.2, style: "punch" }],
      emphasis: [{ word: 6, level: "keyword" }],
      transitions: [{ afterSegment: "s1", type: "flash" }],
      sfx: [{ atWord: 6, sound: "sfx:tick" }],
      titleCard: "One hook per platform",
      gradePreset: "punchy",
      notes: "Cut the filler and punched in on the number.",
    },
  ],
};

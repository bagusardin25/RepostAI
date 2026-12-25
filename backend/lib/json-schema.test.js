import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { SAMPLE_SHORT_PLAN } from "../pipeline/anim/test-fixtures.js";
import { validate } from "./json-schema.js";

const schemasDir = new URL("../schemas/", import.meta.url);

function loadSchema(file) {
  return JSON.parse(fs.readFileSync(new URL(file, schemasDir), "utf8"));
}

function errorsOf(schema, value) {
  return validate(schema, value).errors;
}

describe("json-schema validator: keywords", () => {
  it("type accepts one name or an array, and integer means Number.isInteger", () => {
    assert.equal(validate({ type: "string" }, "a").ok, true);
    assert.deepEqual(errorsOf({ type: "string" }, 3), [": type string (got number)"]);
    assert.equal(validate({ type: ["string", "null"] }, null).ok, true);
    assert.deepEqual(errorsOf({ type: ["string", "null"] }, 4), [": type string|null (got number)"]);
    assert.equal(validate({ type: "integer" }, 3).ok, true);
    assert.equal(validate({ type: "integer" }, 3.5).ok, false);
    assert.equal(validate({ type: "number" }, 3.5).ok, true);
    assert.equal(validate({ type: "number" }, Number.NaN).ok, false);
    assert.equal(validate({ type: "array" }, {}).ok, false);
    assert.equal(validate({ type: "object" }, []).ok, false);
    assert.equal(validate({ type: "object" }, null).ok, false);
    assert.equal(validate({ type: "boolean" }, false).ok, true);
  });

  it("enum lists the allowed values after the keyword", () => {
    const schema = { properties: { style: { enum: ["punch", "push", "mixed"] } } };
    assert.deepEqual(errorsOf(schema, { style: "zoom" }), ["/style: enum punch|push|mixed"]);
    assert.equal(validate(schema, { style: "push" }).ok, true);
    assert.equal(validate({ enum: [24, 25, 30] }, 30).ok, true);
    assert.equal(validate({ enum: [24, 25, 30] }, "30").ok, false);
  });

  it("const compares deeply", () => {
    assert.equal(validate({ const: 1 }, 1).ok, true);
    assert.deepEqual(errorsOf({ properties: { schemaVersion: { const: 1 } } }, { schemaVersion: 2 }), ["/schemaVersion: const 1"]);
    assert.equal(validate({ const: { a: [1, 2] } }, { a: [1, 2] }).ok, true);
    assert.equal(validate({ const: { a: [1, 2] } }, { a: [1, 3] }).ok, false);
  });

  it("required reports each missing key with its pointer", () => {
    const schema = { properties: { clips: { type: "array", items: { type: "object", required: ["platform", "startSec"] } } } };
    assert.deepEqual(errorsOf(schema, { clips: [{ platform: "x", startSec: 0 }, { startSec: 1 }, {}] }), [
      "/clips/1: required platform",
      "/clips/2: required platform",
      "/clips/2: required startSec",
    ]);
  });

  it("a root error starts with ': '", () => {
    assert.deepEqual(errorsOf({ required: ["a"] }, {}), [": required a"]);
  });

  it("properties are checked only when present; optional keys may be missing", () => {
    const schema = { type: "object", properties: { a: { type: "string" }, b: { type: "number" } } };
    assert.equal(validate(schema, { a: "x" }).ok, true);
    assert.deepEqual(errorsOf(schema, { a: 1, b: "no" }), ["/a: type string (got number)", "/b: type number (got string)"]);
  });

  it("additionalProperties false rejects unknown keys; a schema validates them", () => {
    const closed = { properties: { a: {} }, additionalProperties: false };
    assert.deepEqual(errorsOf(closed, { a: 1, b: 2, c: 3 }), [": additionalProperties b", ": additionalProperties c"]);
    const typed = { properties: { a: {} }, additionalProperties: { type: "number" } };
    assert.equal(validate(typed, { a: "x", b: 2 }).ok, true);
    assert.deepEqual(errorsOf(typed, { b: "no" }), ["/b: type number (got string)"]);
    assert.equal(validate({ additionalProperties: true }, { anything: 1 }).ok, true);
  });

  it("items, minItems and maxItems", () => {
    const schema = { type: "array", items: { type: "number" }, minItems: 2, maxItems: 3 };
    assert.equal(validate(schema, [1, 2]).ok, true);
    assert.deepEqual(errorsOf(schema, [1]), [": minItems 2"]);
    assert.deepEqual(errorsOf(schema, [1, 2, 3, 4]), [": maxItems 3"]);
    assert.deepEqual(errorsOf(schema, [1, "b"]), ["/1: type number (got string)"]);
  });

  it("minimum and maximum are inclusive", () => {
    const schema = { properties: { startSec: { type: "number", minimum: 0, maximum: 10 } } };
    assert.equal(validate(schema, { startSec: 0 }).ok, true);
    assert.equal(validate(schema, { startSec: 10 }).ok, true);
    assert.deepEqual(errorsOf(schema, { startSec: -1 }), ["/startSec: minimum 0"]);
    assert.deepEqual(errorsOf(schema, { startSec: 11 }), ["/startSec: maximum 10"]);
  });

  it("minLength, maxLength and pattern", () => {
    const schema = { type: "string", minLength: 2, maxLength: 4, pattern: "^[a-z]+$" };
    assert.equal(validate(schema, "abc").ok, true);
    assert.deepEqual(errorsOf(schema, "a"), [": minLength 2"]);
    assert.deepEqual(errorsOf(schema, "abcde"), [": maxLength 4"]);
    assert.deepEqual(errorsOf(schema, "AB"), [": pattern ^[a-z]+$"]);
  });

  it("string length counts characters, not UTF-16 units", () => {
    assert.equal(validate({ maxLength: 2 }, "\u{1F600}\u{1F600}").ok, true);
  });

  it("anyOf passes when one alternative matches and names the closest miss otherwise", () => {
    const schema = { anyOf: [{ type: "string", pattern: "^a" }, { type: "null" }] };
    assert.equal(validate(schema, null).ok, true);
    assert.equal(validate(schema, "abc").ok, true);
    const errors = errorsOf({ properties: { x: schema } }, { x: "zzz" });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /^\/x: anyOf no alternative matched/);
  });

  it("$ref resolves #/$defs/<name>, also inside arrays and nested defs", () => {
    const schema = {
      type: "object",
      properties: { range: { $ref: "#/$defs/range" }, list: { type: "array", items: { $ref: "#/$defs/range" } } },
      $defs: { range: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 } },
    };
    assert.equal(validate(schema, { range: [1, 2], list: [[1, 2], [3, 4]] }).ok, true);
    assert.deepEqual(errorsOf(schema, { range: [1] }), ["/range: minItems 2"]);
    assert.deepEqual(errorsOf(schema, { list: [[1, 2], [3, "x"]] }), ["/list/1/1: type number (got string)"]);
  });

  it("an unknown $ref throws instead of passing silently", () => {
    assert.throws(() => validate({ properties: { a: { $ref: "#/$defs/missing" } } }, { a: 1 }), /\$ref/);
    assert.throws(() => validate({ properties: { a: { $ref: "other.json" } } }, { a: 1 }), /\$ref/);
  });

  it("keywords the validator does not support are ignored", () => {
    const schema = {
      $schema: "x",
      $id: "y",
      title: "t",
      description: "d",
      default: 5,
      type: "string",
      format: "email",
      uniqueItems: true,
    };
    assert.equal(validate(schema, "not an email").ok, true);
  });

  it("a type failure hides the other keywords for that value", () => {
    assert.deepEqual(errorsOf({ type: "string", minLength: 3, pattern: "^a" }, 7), [": type string (got number)"]);
  });

  it("pointer segments escape ~ and /", () => {
    const schema = { properties: { "a/b": { type: "number" }, "c~d": { type: "number" } } };
    assert.deepEqual(errorsOf(schema, { "a/b": "x", "c~d": "y" }), ["/a~1b: type number (got string)", "/c~0d: type number (got string)"]);
  });

  it("collects several errors in one pass, in document order", () => {
    const schema = { type: "object", required: ["a"], properties: { b: { type: "number", minimum: 5 } }, additionalProperties: false };
    assert.deepEqual(errorsOf(schema, { b: 1, z: 1 }), [": required a", "/b: minimum 5", ": additionalProperties z"]);
  });

  it("caps the number of errors so a huge bad array stays cheap", () => {
    const result = validate({ type: "array", items: { type: "string" } }, new Array(1000).fill(1));
    assert.equal(result.ok, false);
    assert.ok(result.errors.length <= 201);
  });

  it("every error follows the '<pointer>: <keyword> <detail>' shape", () => {
    const schema = loadSchema("skill-preset.schema.json");
    const { errors } = validate(schema, { schemaVersion: 2, zoom: { style: "spin", scale: 9 }, extra: 1 });
    assert.ok(errors.length > 5);
    for (const error of errors) {
      assert.match(error, /^(\/[^:]*)?: [A-Za-z]+( .*)?$/, error);
    }
    assert.ok(errors.includes("/zoom/style: enum punch|push|mixed"));
    assert.ok(errors.includes("/zoom/scale: maximum 1.6"));
    assert.ok(errors.includes("/schemaVersion: const 1"));
    assert.ok(errors.includes(": additionalProperties extra"));
    assert.ok(errors.includes(": required pacing"));
  });
});

// ---- hand-written valid examples of every schema in backend/schemas/ ----

const colour = "#FFFFFF";

const presetExample = {
  schemaVersion: 1,
  extends: null,
  pacing: {
    jumpCuts: true, silenceThresholdDb: -35, minSilenceSec: 0.6, keepPaddingSec: 0.15, minSegmentSec: 1,
    removeFillers: true, removeFalseStarts: false, removeRepetitions: false,
    targetDurationSec: { tiktok: [15, 45], instagram: [20, 60], x: [10, 45] },
  },
  reframe: { mode: "subject", defaultFocus: { cx: 0.5, cy: 0.42 }, allowPan: false, maxPanPerSec: 0.05, blurSigma: 40 },
  zoom: { enabled: false, style: "push", scale: 1.06, maxScale: 1.1, minGapSec: 10, autoEverySec: 0, punchEaseSec: 0.12 },
  transitions: { default: "cut", allowed: ["cut"], durationSec: 0.12, intro: "none", outro: "fade", fadeSec: 0.4 },
  subtitles: {
    enabled: true, effect: "line", font: "Arial", bold: true, fontSize: 72, uppercase: false,
    primaryColour: colour, highlightColour: colour, outlineColour: "#000000", outlineWidth: 4, shadowDepth: 1,
    backColour: "#00000080", box: false, position: "lower", maxWordsPerCue: 6, maxCharsPerLine: 24, maxLines: 2,
    popInMs: 0, popInFromScale: 100, activeScale: 100,
    emphasis: { enabled: false, colours: [colour], scale: 100, maxPerCue: 0, autoKeywords: false },
  },
  hook: {
    enabled: true, durationSec: 2.5, style: "plain", font: "Arial", fontSize: 76, uppercase: false,
    textColour: colour, boxColour: "#000000", maxChars: 48, animation: "fade",
  },
  grade: { preset: "clean", allowedPresets: ["clean", "neutral"], lut: null, lutStrength: 1, vignette: 0, grain: 0, sharpen: 0.3 },
  audio: {
    loudnessLufs: -14, truePeakDb: -1, lra: 11, highpassHz: 80, compressor: true, denoise: false,
    sfx: { enabled: false, allowed: [], onHook: null, onTransition: null, onZoom: null, gainDb: -16, maxPerClip: 0 },
    music: { enabled: false, sound: "bed:pad", gainDb: -28, duckDb: 10, fadeInSec: 0.6, fadeOutSec: 1.2 },
  },
  output: { fps: 30, crf: 20, x264Preset: "veryfast", audioBitrateK: 160 },
};

const edlExample = {
  schemaVersion: 1,
  clipId: "clip_1",
  platform: "tiktok",
  planner: "fallback",
  skill: { id: "clean-default", name: "Clean minimal", version: "1.0.0", source: "builtin", presetHash: "0123456789ab" },
  source: { width: 1280, height: 720, fps: 30, durationSec: 12, hasAudio: true },
  window: { startSec: 0, endSec: 12 },
  output: { width: 1080, height: 1920, fps: 30, crf: 20, x264Preset: "veryfast", audioBitrateK: 160 },
  reframe: { mode: "subject", blurSigma: 40 },
  segments: [
    { id: "s1", srcStart: 0, srcEnd: 4, outStart: 0, outEnd: 4, crop: { cx: 0.5, cy: 0.42, zoom: 1 }, panTo: null },
    { id: "s2", srcStart: 5.2, srcEnd: 8, outStart: 4, outEnd: 6.8, crop: { cx: 0.4, cy: 0.4, zoom: 1.1 }, panTo: { cx: 0.5, cy: 0.4 } },
  ],
  zooms: [{ start: 1, end: 2, scale: 1.15, style: "punch", ease: 0.06, focus: { cx: 0.5, cy: 0.4 } }],
  transitions: [{ afterSegment: "s1", at: 4, type: "fade", durationSec: 0.2 }],
  intro: { type: "none", durationSec: 0 },
  outro: { type: "fade", durationSec: 0.4 },
  subtitles: {
    enabled: true,
    effect: "karaoke",
    style: {
      font: "Arial", bold: true, fontSize: 84, uppercase: true, primaryColour: colour, highlightColour: "#FFE14D",
      outlineColour: "#000000", outlineWidth: 6, shadowDepth: 2, backColour: "#00000099", box: false, alignment: 2,
      marginL: 60, marginR: 60, marginV: 420, popInMs: 120, popInFromScale: 70, activeScale: 112,
      emphasisColours: ["#FFE14D"], emphasisScale: 115,
    },
    cues: [
      {
        start: 0.2, end: 1.4, text: "Hello there", lines: ["HELLO THERE"],
        words: [
          { text: "HELLO", start: 0.2, end: 0.7, line: 0, emphasis: "none" },
          { text: "THERE", start: 0.7, end: 1.4, line: 0, emphasis: "strong" },
        ],
      },
    ],
  },
  hook: {
    enabled: true, text: "Hello there", lines: ["Hello there"], start: 0, end: 2.4,
    style: { boxStyle: "box", font: "Arial", fontSize: 88, uppercase: true, textColour: "#111111", boxColour: "#FFE14D", animation: "bounce", marginV: 300 },
  },
  grade: {
    preset: "cinematic",
    lut: { skillId: "cinematic-story", file: "assets/teal-orange.cube", path: "/skills/cinematic-story/assets/teal-orange.cube", strength: 0.6 },
    vignette: 0.45, grain: 6, sharpen: 0.2,
  },
  audio: {
    loudness: { i: -14, tp: -1, lra: 11 },
    highpassHz: 80, compressor: true, denoise: false,
    sfx: [{ id: "sfx:whoosh", at: 4, gainDb: -16, origin: "transition" }],
    music: { id: "bed:pad", gainDb: -28, duckDb: 10, fadeInSec: 0.6, fadeOutSec: 1.2 },
  },
  plan: null,
  durationSec: 6.8,
  notes: [],
};

const checksExample = {
  schemaVersion: 1,
  clipId: null,
  rev: 1,
  ranAt: 1763424000,
  status: "warn",
  renderMode: "full",
  checks: [
    { id: "verify.size", status: "pass", value: "1080x1920", expected: "1080x1920", message: "Size 1080x1920" },
    { id: "audio.loudness", status: "warn", value: -15.4, expected: -14, message: "Loudness -15.4 LUFS (target -14)" },
    { id: "videokit.check", status: "skipped", value: null, expected: null, message: "video-kit not configured" },
  ],
  videoKit: { checkOk: true, issues: [], info: ["ok"], verifyOk: null, verifyLine: null },
};

const soundLibraryExample = {
  sounds: [
    {
      id: "door-knock", file: "door-knock.wav", what: "Two knocks", kind: "sfx", tags: ["door"], length: 1.4,
      licence: "CC-BY 4.0", attribution_required: true, author: "A. Author", source: "https://example.org/knock", credit: "Door knock by A. Author",
      regions: { first: { from: 0, dur: 0.5, what: "first knock" } },
      extraFieldIsIgnored: true,
    },
  ],
};

const packPlanExample = {
  sourceKind: "talking_head",
  clips: [
    {
      platform: "tiktok", startSec: 12, endSec: 40, reason: "0:12-0:40 the claim", hook: "Most people get this wrong.",
      titleCard: "Most people get this wrong", caption: "A short caption", hashtags: ["#edit"], skillId: "punchy-talking-head", skillReason: "One person to camera.",
    },
  ],
};

const editPlanExample = {
  clips: [
    {
      platform: "tiktok",
      removeWords: [{ fromWord: 3, toWord: 4, reason: "filler" }],
      reframe: [{ segment: "s1", cx: 0.5, cy: 0.4, zoom: 1.1, panTo: null, subject: "the speaker" }],
      zooms: [{ fromWord: 5, toWord: 9, scale: 1.2, style: "punch" }],
      emphasis: [{ word: 6, level: "strong" }],
      transitions: [{ afterSegment: "s1", type: "cut" }],
      sfx: [{ atWord: 5, sound: "sfx:tick" }],
      titleCard: "Most people get this wrong",
      gradePreset: null,
      notes: "Cut one filler.",
    },
  ],
};

const draftsExample = {
  tiktokScript: { lines: ["a", "b", "c", "d"], onScreenText: "text", cta: "Follow" },
  instagramCarousel: { slides: [{ title: "t", body: "b" }] },
  xThread: { tweets: ["one", "two", "three"] },
  linkedinPost: { text: "A post." },
};

const followUpExample = { reminder: "Used your short-hook rule.", nextMove: "Review the three clips." };

const styleMemoryExample = {
  rules: [{ text: "Keep hooks under seven words.", kind: "keep", platform: "all", scope: "hook", evidence: 3 }],
  skillPreferences: [{ skillId: "hype-reel", platform: "x", weight: -0.6, reason: "Rejected twice." }],
  summary: "Short and direct. Fast cuts.",
  changes: ["a", "b", "c"],
};

const examples = {
  "skill-preset.schema.json": presetExample,
  "edl.schema.json": edlExample,
  "checks.schema.json": checksExample,
  "sound-library.schema.json": soundLibraryExample,
  "claude/pack-plan.schema.json": packPlanExample,
  "claude/edit-plan.schema.json": editPlanExample,
  "claude/drafts.schema.json": draftsExample,
  "claude/follow-up.schema.json": followUpExample,
  "claude/style-memory.schema.json": styleMemoryExample,
  "claude/short-plan.schema.json": SAMPLE_SHORT_PLAN,
};

function listSchemaFiles() {
  const root = fileURLToPath(schemasDir);
  const files = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".schema.json")) files.push(entry.name);
    if (entry.isDirectory()) {
      for (const inner of fs.readdirSync(path.join(root, entry.name))) {
        if (inner.endsWith(".schema.json")) files.push(`${entry.name}/${inner}`);
      }
    }
  }
  return files.sort();
}

describe("json-schema validator: every schema in backend/schemas", () => {
  const files = listSchemaFiles();

  it("finds the ten schemas and has an example for each", () => {
    assert.equal(files.length, 10);
    assert.deepEqual([...files].sort(), Object.keys(examples).sort());
  });

  for (const file of files) {
    it(`${file}: loads, and its hand-written example is valid`, () => {
      const schema = loadSchema(file);
      assert.equal(typeof schema.title, "string");
      const result = validate(schema, examples[file]);
      assert.deepEqual(result.errors, []);
      assert.equal(result.ok, true);
    });

    it(`${file}: rejects a non-object root`, () => {
      const schema = loadSchema(file);
      assert.ok(validate(schema, 42).errors.length >= 1);
      assert.ok(validate(schema, "x").errors.length >= 1);
    });
  }

  for (const file of files.filter((name) => name !== "sound-library.schema.json")) {
    it(`${file}: an unknown root key is refused and a missing required key is named`, () => {
      const schema = loadSchema(file);
      const value = structuredClone(examples[file]);
      value.surprise = true;
      assert.ok(errorsOf(schema, value).includes(": additionalProperties surprise"));
      delete value.surprise;
      const firstRequired = schema.required[0];
      delete value[firstRequired];
      assert.ok(errorsOf(schema, value).includes(`: required ${firstRequired}`));
    });
  }

  it("deep errors carry full pointers (EDL cue word, preset zoom, pack plan clip)", () => {
    const edl = structuredClone(edlExample);
    edl.subtitles.cues[0].words[1].emphasis = "loud";
    edl.segments[1].id = "segment2";
    const edlErrors = errorsOf(loadSchema("edl.schema.json"), edl);
    assert.ok(edlErrors.includes("/subtitles/cues/0/words/1/emphasis: enum none|keyword|strong"));
    assert.ok(edlErrors.some((error) => error.startsWith("/segments/1/id: pattern ")));

    const preset = structuredClone(presetExample);
    preset.zoom.scale = 2;
    preset.grade.lut = "teal.cube";
    const presetErrors = errorsOf(loadSchema("skill-preset.schema.json"), preset);
    assert.ok(presetErrors.includes("/zoom/scale: maximum 1.6"));
    assert.ok(presetErrors.some((error) => error.startsWith("/grade/lut: anyOf")));

    const plan = structuredClone(packPlanExample);
    delete plan.clips[0].platform;
    plan.clips[0].startSec = -3;
    const planErrors = errorsOf(loadSchema("claude/pack-plan.schema.json"), plan);
    assert.ok(planErrors.includes("/clips/0: required platform"));
    assert.ok(planErrors.includes("/clips/0/startSec: minimum 0"));
  });
});

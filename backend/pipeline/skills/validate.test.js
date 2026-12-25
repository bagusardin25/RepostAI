import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { MAX_BODY_CHARS, parseCube, validatePreset, validateSkillMeta } from "./validate.js";

const basePreset = {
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
    primaryColour: "#FFFFFF", highlightColour: "#FFFFFF", outlineColour: "#000000", outlineWidth: 4, shadowDepth: 1,
    backColour: "#00000080", box: false, position: "lower", maxWordsPerCue: 6, maxCharsPerLine: 24, maxLines: 2,
    popInMs: 0, popInFromScale: 100, activeScale: 100,
    emphasis: { enabled: false, colours: ["#FFFFFF"], scale: 100, maxPerCue: 0, autoKeywords: false },
  },
  hook: {
    enabled: true, durationSec: 2.5, style: "plain", font: "Arial", fontSize: 76, uppercase: false,
    textColour: "#FFFFFF", boxColour: "#000000", maxChars: 48, animation: "fade",
  },
  grade: { preset: "clean", allowedPresets: ["clean", "neutral", "warm", "cool"], lut: null, lutStrength: 1, vignette: 0, grain: 0, sharpen: 0.3 },
  audio: {
    loudnessLufs: -14, truePeakDb: -1, lra: 11, highpassHz: 80, compressor: true, denoise: false,
    sfx: { enabled: false, allowed: [], onHook: null, onTransition: null, onZoom: null, gainDb: -16, maxPerClip: 0 },
    music: { enabled: false, sound: "bed:pad", gainDb: -28, duckDb: 10, fadeInSec: 0.6, fadeOutSec: 1.2 },
  },
  output: { fps: 30, crf: 20, x264Preset: "veryfast", audioBitrateK: 160 },
};

const clone = () => structuredClone(basePreset);

function cubeText(size, { title = "Test", fill = () => [0.5, 0.5, 0.5] } = {}) {
  const lines = [`TITLE "${title}"`, `LUT_3D_SIZE ${size}`];
  for (let b = 0; b < size; b += 1) {
    for (let g = 0; g < size; g += 1) {
      for (let r = 0; r < size; r += 1) lines.push(fill(r, g, b).map((v) => v.toFixed(6)).join(" "));
    }
  }
  return `${lines.join("\n")}\n`;
}

const tmpRoots = [];
function tmpDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-validate-"));
  tmpRoots.push(dir);
  return dir;
}
after(() => {
  for (const dir of tmpRoots) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows may still hold a handle.
    }
  }
});

describe("validatePreset: schema", () => {
  it("accepts a complete preset", () => {
    assert.deepEqual(validatePreset(clone()), []);
  });

  it("returns schema errors as '<pointer>: <keyword> <detail>' and stops there", () => {
    const preset = clone();
    preset.zoom.style = "spin";
    delete preset.output;
    const errors = validatePreset(preset);
    assert.ok(errors.includes("/zoom/style: enum punch|push|mixed"));
    assert.ok(errors.includes(": required output"));
  });

  it("rejects a preset that is not an object", () => {
    assert.ok(validatePreset(null).length > 0);
    assert.ok(validatePreset("x").length > 0);
  });
});

describe("validatePreset: semantic rules (spec C.2)", () => {
  it("targetDurationSec min must not exceed max, per platform", () => {
    const preset = clone();
    preset.pacing.targetDurationSec.instagram = [60, 20];
    assert.deepEqual(validatePreset(preset), ["/pacing/targetDurationSec/instagram: minimum 60 is larger than maximum 20"]);
  });

  it("zoom.scale must not exceed zoom.maxScale", () => {
    const preset = clone();
    preset.zoom.scale = 1.3;
    preset.zoom.maxScale = 1.2;
    assert.equal(validatePreset(preset).length, 1);
    assert.match(validatePreset(preset)[0], /^\/zoom\/scale: 1\.3 exceeds zoom\.maxScale 1\.2$/);
    preset.zoom.maxScale = 1.3;
    assert.deepEqual(validatePreset(preset), []);
  });

  it("transitions.default must be in transitions.allowed", () => {
    const preset = clone();
    preset.transitions.default = "fade";
    assert.match(validatePreset(preset)[0], /^\/transitions\/default: fade is not in transitions\.allowed$/);
  });

  it("grade.preset must be in grade.allowedPresets", () => {
    const preset = clone();
    preset.grade.preset = "vivid";
    assert.match(validatePreset(preset)[0], /^\/grade\/preset: vivid is not in grade\.allowedPresets$/);
  });

  it("each sfx slot must be in sfx.allowed when sfx are enabled", () => {
    const preset = clone();
    preset.audio.sfx = { enabled: true, allowed: ["sfx:pop"], onHook: "sfx:hit", onTransition: "sfx:pop", onZoom: "sfx:tick", gainDb: -16, maxPerClip: 3 };
    const errors = validatePreset(preset);
    assert.deepEqual(errors, [
      "/audio/sfx/onHook: sfx:hit is not in audio.sfx.allowed",
      "/audio/sfx/onZoom: sfx:tick is not in audio.sfx.allowed",
    ]);
  });

  it("sfx slots are not checked when sfx are disabled", () => {
    const preset = clone();
    preset.audio.sfx = { enabled: false, allowed: [], onHook: "sfx:hit", onTransition: null, onZoom: null, gainDb: -16, maxPerClip: 0 };
    assert.deepEqual(validatePreset(preset), []);
  });

  it("an unknown music or sfx id is not a validation error (resolved at render time)", () => {
    const preset = clone();
    preset.audio.music.sound = "lib:my-own-bed";
    preset.audio.sfx = { enabled: true, allowed: ["kit:door:knock"], onHook: "kit:door:knock", onTransition: null, onZoom: null, gainDb: -16, maxPerClip: 1 };
    assert.deepEqual(validatePreset(preset), []);
  });

  it("reports several semantic problems at once", () => {
    const preset = clone();
    preset.zoom.scale = 1.1;
    preset.zoom.maxScale = 1.05;
    preset.grade.preset = "mono";
    assert.equal(validatePreset(preset).length, 2);
  });
});

describe("validatePreset: LUT file", () => {
  it("a missing LUT file is an error when dir is given", () => {
    const dir = tmpDir();
    const preset = clone();
    preset.grade.lut = "assets/missing.cube";
    assert.match(validatePreset(preset, { dir })[0], /^\/grade\/lut: file assets\/missing\.cube does not exist in the skill folder$/);
  });

  it("without dir the LUT file is not looked for", () => {
    const preset = clone();
    preset.grade.lut = "assets/missing.cube";
    assert.deepEqual(validatePreset(preset), []);
  });

  it("a valid LUT passes and an invalid one reports the parse error", () => {
    const dir = tmpDir();
    fs.mkdirSync(path.join(dir, "assets"));
    fs.writeFileSync(path.join(dir, "assets", "ok.cube"), cubeText(2));
    fs.writeFileSync(path.join(dir, "assets", "bad.cube"), "LUT_3D_SIZE 2\n0 0 0\n");
    const preset = clone();
    preset.grade.lut = "assets/ok.cube";
    assert.deepEqual(validatePreset(preset, { dir }), []);
    preset.grade.lut = "assets/bad.cube";
    assert.match(validatePreset(preset, { dir })[0], /not a valid \.cube file \(expected 8 data rows for size 2, found 1\)/);
  });

  it("a LUT larger than 2 MB is refused", () => {
    const dir = tmpDir();
    fs.mkdirSync(path.join(dir, "assets"));
    fs.writeFileSync(path.join(dir, "assets", "big.cube"), `LUT_3D_SIZE 2\n${"#".repeat(2 * 1024 * 1024 + 10)}\n`);
    const preset = clone();
    preset.grade.lut = "assets/big.cube";
    assert.match(validatePreset(preset, { dir })[0], /larger than 2 MB/);
  });

  it("a LUT path that climbs out of the folder is refused by the schema pattern", () => {
    const preset = clone();
    preset.grade.lut = "assets/../../secret.cube";
    assert.ok(validatePreset(preset, { dir: tmpDir() }).some((error) => error.startsWith("/grade/lut: anyOf")));
  });
});

describe("parseCube", () => {
  it("parses size, title and rows", () => {
    const parsed = parseCube(cubeText(2, { title: "Two", fill: (r, g, b) => [r, g, b] }));
    assert.equal(parsed.error, undefined);
    assert.equal(parsed.size, 2);
    assert.equal(parsed.title, "Two");
    assert.equal(parsed.rows.length, 8);
    assert.deepEqual(parsed.rows[1], [1, 0, 0]);
    assert.deepEqual(parsed.rows[7], [1, 1, 1]);
  });

  it("accepts comments, blank lines, CRLF and the default DOMAIN lines", () => {
    const text = `# made by hand\r\nTITLE "x"\r\nDOMAIN_MIN 0.0 0.0 0.0\r\nDOMAIN_MAX 1.0 1.0 1.0\r\n\r\nLUT_3D_SIZE 2\r\n${"0.1 0.2 0.3\r\n".repeat(8)}`;
    const parsed = parseCube(text);
    assert.equal(parsed.size, 2);
    assert.equal(parsed.rows.length, 8);
  });

  it("accepts values up to 1.5 and refuses larger or negative ones", () => {
    assert.equal(parseCube(cubeText(2, { fill: () => [1.5, 0, 0] })).size, 2);
    assert.match(parseCube(cubeText(2, { fill: () => [1.6, 0, 0] })).error, /between 0 and 1\.5/);
    assert.match(parseCube(cubeText(2, { fill: () => [-0.1, 0, 0] })).error, /between 0 and 1\.5/);
  });

  it("refuses sizes outside 2 to 65 and non-integer sizes", () => {
    assert.match(parseCube("LUT_3D_SIZE 1\n0 0 0\n").error, /from 2 to 65/);
    assert.match(parseCube("LUT_3D_SIZE 66\n").error, /from 2 to 65/);
    assert.match(parseCube("LUT_3D_SIZE 2.5\n").error, /from 2 to 65/);
  });

  it("accepts the largest size's header and counts size^3 rows", () => {
    const parsed = parseCube(cubeText(5));
    assert.equal(parsed.rows.length, 125);
    assert.match(parseCube(cubeText(3).replace(/\n[^\n]*\n$/, "\n")).error, /expected 27 data rows for size 3, found 26/);
  });

  it("errors: missing size, data before size, 1D LUT, malformed row, unknown keyword, non-text", () => {
    assert.equal(parseCube("# nothing\n").error, "LUT_3D_SIZE is missing");
    assert.match(parseCube("0 0 0\nLUT_3D_SIZE 2\n").error, /data row before LUT_3D_SIZE/);
    assert.match(parseCube("LUT_1D_SIZE 16\n").error, /1D LUTs are not supported/);
    assert.match(parseCube("LUT_3D_SIZE 2\n0 0\n").error, /line 2: expected three numbers/);
    assert.match(parseCube("LUT_3D_SIZE 2\n0 0 x\n").error, /expected three numbers/);
    assert.match(parseCube("LUT_3D_SIZE 2\nFOO 1\n").error, /unknown keyword FOO/);
    assert.match(parseCube("LUT_3D_SIZE 2\nLUT_3D_SIZE 2\n").error, /appears twice/);
    assert.match(parseCube("DOMAIN_MAX 2 2 2\nLUT_3D_SIZE 2\n").error, /default domain/);
    assert.match(parseCube(null).error, /not text/);
  });
});

describe("validateSkillMeta", () => {
  const good = {
    id: "punchy-talking-head",
    name: "Punchy talking head",
    description: "Fast cuts.",
    version: "1.0.0",
    tags: ["a", "b"],
    bestFor: ["talking_head", "vlog"],
  };

  it("accepts valid metadata", () => {
    assert.deepEqual(validateSkillMeta(good, "## When to use\ntext"), []);
  });

  it("requires id, name, description, version and a body", () => {
    assert.deepEqual(validateSkillMeta({}, ""), [
      "id: required",
      "name: required",
      "description: required",
      "version: required",
      "body: required",
    ]);
  });

  it("checks the id pattern, version shape and length limits", () => {
    const errors = validateSkillMeta(
      { ...good, id: "Bad Id", name: "n".repeat(61), description: "d".repeat(201), version: "1.0" },
      "body",
    );
    assert.deepEqual(errors, [
      "id: must match ^[a-z0-9][a-z0-9-]{1,47}$",
      "name: at most 60 characters",
      "description: at most 200 characters",
      "version: must look like 1.0.0",
    ]);
    assert.ok(validateSkillMeta({ ...good, id: "a" }, "b").includes("id: must match ^[a-z0-9][a-z0-9-]{1,47}$"));
    assert.deepEqual(validateSkillMeta({ ...good, id: `a${"b".repeat(47)}` }, "b"), []);
  });

  it("limits tags to 8 of at most 24 characters and requires lists", () => {
    const many = Array.from({ length: 9 }, (_, i) => `t${i}`);
    assert.deepEqual(validateSkillMeta({ ...good, tags: many }, "b"), ["tags: at most 8"]);
    assert.deepEqual(validateSkillMeta({ ...good, tags: ["x".repeat(25)] }, "b"), ["tags: each at most 24 characters"]);
    assert.match(validateSkillMeta({ ...good, tags: "a, b" }, "b")[0], /^tags: must be a list/);
    assert.match(validateSkillMeta({ ...good, bestFor: "vlog" }, "b")[0], /^bestFor: must be a list/);
  });

  it("bestFor values come from the pack-plan sourceKind enum", () => {
    const errors = validateSkillMeta({ ...good, bestFor: ["vlog", "cooking_show"] }, "b");
    assert.equal(errors.length, 1);
    assert.match(errors[0], /^bestFor: unknown source kind cooking_show \(use talking_head, podcast, interview, screen_recording, presentation, vlog, other\)$/);
  });

  it("limits the body to 6000 characters", () => {
    assert.deepEqual(validateSkillMeta(good, "x".repeat(MAX_BODY_CHARS)), []);
    assert.deepEqual(validateSkillMeta(good, "x".repeat(MAX_BODY_CHARS + 1)), [`body: at most 6000 characters (has ${MAX_BODY_CHARS + 1})`]);
  });

  it("tags and bestFor are optional and unknown keys are ignored", () => {
    assert.deepEqual(validateSkillMeta({ id: "abc", name: "N", description: "D", version: "2.1.3", author: "me" }, "b"), []);
  });
});

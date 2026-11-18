import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { cropRect, buildEdl, mapSourceToOutput, mapWords, summarizeEdl, validateEdl, wholeSentences } from "./edl.js";
import { fakeDeps, presets, sampleInput, sampleWords } from "./testkit.js";

const jsonSchema = await import("../../lib/json-schema.js").catch(() => null);
const edlSchema = JSON.parse(fs.readFileSync(new URL("../../schemas/edl.schema.json", import.meta.url), "utf8"));
const near = (a, b, tol = 0.02) => Math.abs(a - b) <= tol;

const build = (presetId, over = {}, deps = fakeDeps) => buildEdl(sampleInput(presetId, over), deps);

describe("buildEdl basics (clean-default)", () => {
  const edl = build("clean-default");

  it("copies output settings from the preset and fixes 1080x1920", () => {
    assert.deepEqual(edl.output, { width: 1080, height: 1920, fps: 30, crf: 20, x264Preset: "veryfast", audioBitrateK: 160 });
    assert.deepEqual(edl.reframe, { mode: "subject", blurSigma: 40 });
  });

  it("lays the kept segments end to end in output time", () => {
    assert.deepEqual(edl.segments.map((s) => [s.id, s.outStart, s.outEnd]), [["s1", 0, 4], ["s2", 4, 7.5], ["s3", 7.5, 11]]);
    assert.equal(edl.durationSec, 11);
  });

  it("snapshots the skill and its preset hash through the injected deps", () => {
    assert.deepEqual(edl.skill, { id: "clean-default", name: "Test skill", version: "1.0.0", source: "builtin", presetHash: "abc123def456" });
    assert.equal(edl.planner, "fallback");
    assert.equal(edl.clipId, "clip-1");
  });

  it("uses the default focus for every segment with no plan and keeps pans off", () => {
    for (const s of edl.segments) {
      assert.deepEqual(s.crop, { cx: 0.5, cy: 0.42, zoom: 1 });
      assert.equal(s.panTo, null);
    }
  });

  it("has no zooms, transitions or sound effects and a fade-out at the end", () => {
    assert.deepEqual(edl.zooms, []);
    assert.deepEqual(edl.transitions, []);
    assert.deepEqual(edl.audio.sfx, []);
    assert.deepEqual(edl.intro, { type: "none", durationSec: 0 });
    assert.deepEqual(edl.outro, { type: "fade", durationSec: 0.4 });
    assert.equal(edl.audio.music, null);
  });

  it("copies the loudness target and voice cleanup", () => {
    assert.deepEqual(edl.audio.loudness, { i: -14, tp: -1, lra: 11 });
    assert.equal(edl.audio.highpassHz, 80);
    assert.equal(edl.audio.compressor, true);
    assert.equal(edl.audio.denoise, false);
  });

  it("builds a plain hook of 2.5 s from the hook text with the safe-zone margin", () => {
    assert.equal(edl.hook.enabled, true);
    assert.equal(edl.hook.text, "Stop posting the same video everywhere");
    assert.equal(edl.hook.start, 0);
    assert.equal(edl.hook.end, 2.5);
    assert.equal(edl.hook.style.boxStyle, "plain");
    assert.equal(edl.hook.style.marginV, 211);
    assert.ok(edl.hook.lines.length >= 1 && edl.hook.lines.length <= 3);
  });

  it("gives the clean grade and no LUT", () => {
    assert.deepEqual(edl.grade, { preset: "clean", lut: null, vignette: 0, grain: 0, sharpen: 0.3 });
  });

  it("is a pure function: the same input gives the same EDL", () => {
    assert.deepEqual(build("clean-default"), build("clean-default"));
  });
});

describe("buildEdl word removals", () => {
  const pauses = [{ start: 6.95, end: 7.0 }, { start: 7.55, end: 7.6 }];
  const analysis = { hasAudio: true, silences: [], pauses };
  const plan = (extra = {}) => ({
    platform: "tiktok", removeWords: [{ fromWord: 20, toWord: 21, reason: "filler" }], reframe: [], zooms: [], emphasis: [], transitions: [],
    sfx: [], titleCard: "", gradePreset: null, notes: "", ...extra,
  });

  it("splits a segment at a removal with pause edges and gives the pieces letter suffixes", () => {
    const edl = build("punchy-talking-head", { analysis, plan: plan() });
    assert.deepEqual(edl.segments.map((s) => s.id), ["s1", "s2a", "s2b", "s3"]);
    const [a, b] = [edl.segments[1], edl.segments[2]];
    assert.ok(near(a.srcEnd, 6.975) && near(b.srcStart, 7.575));
    assert.equal(a.outEnd, b.outStart);
  });

  it("makes the boundary of a removal a cut, whatever the plan says", () => {
    const edl = build("punchy-talking-head", {
      analysis,
      plan: plan({ transitions: [{ afterSegment: "s2", type: "flash" }] }),
    });
    assert.equal(edl.transitions.length, 1);
    assert.equal(edl.transitions[0].afterSegment, "s2b");
    assert.ok(!edl.transitions.some((t) => t.afterSegment === "s2a"));
  });

  it("keeps a removal whose reason the skill does not allow, with a note", () => {
    const edl = build("clean-default", { analysis, plan: plan({ removeWords: [{ fromWord: 20, toWord: 21, reason: "false_start" }] }) });
    assert.equal(edl.segments.length, 3);
    assert.match(edl.notes[0], /^Kept a false start \(2 words\)/);
  });

  it("keeps a removal with no pause, segment edge or cue start nearby", () => {
    const edl = build("punchy-talking-head", { analysis: { hasAudio: true, silences: [], pauses: [] }, plan: plan() });
    assert.equal(edl.segments.length, 3);
    assert.match(edl.notes.join("|"), /Kept a filler at 0:07\.0 \(2 words\): no clear pause to cut on/);
  });

  it("cancels a removal that would leave a piece shorter than half the minimum segment", () => {
    const input = sampleInput("punchy-talking-head", { analysis, plan: plan() });
    input.preset.pacing.minSegmentSec = 5;
    const edl = buildEdl(input, fakeDeps);
    assert.equal(edl.segments.length, 3);
    assert.match(edl.notes.join("|"), /pieces left would be too short/);
  });

  it("refuses word numbers outside the clip", () => {
    const edl = build("punchy-talking-head", { analysis, plan: plan({ removeWords: [{ fromWord: 90, toWord: 91, reason: "filler" }] }) });
    assert.equal(edl.segments.length, 3);
    assert.match(edl.notes.join("|"), /out of range/);
  });

  it("drops the words of a removed span from the subtitles", () => {
    const edl = build("punchy-talking-head", { analysis, plan: plan() });
    const shown = edl.subtitles.cues.flatMap((c) => c.words.map((w) => w.text)).join(" ");
    const all = build("punchy-talking-head", { analysis }).subtitles.cues.flatMap((c) => c.words.map((w) => w.text)).join(" ");
    assert.ok(shown.split(" ").length < all.split(" ").length);
  });
});

describe("buildEdl reframe", () => {
  const planWith = (reframe) => ({ platform: "tiktok", removeWords: [], reframe, zooms: [], emphasis: [], transitions: [], sfx: [], titleCard: "", gradePreset: null, notes: "" });

  it("takes the plan's crop per candidate segment in subject mode", () => {
    const edl = build("punchy-talking-head", {
      plan: planWith([{ segment: "s1", cx: 0.3, cy: 0.5, zoom: 1.2, panTo: null, subject: "host" }]),
    });
    assert.deepEqual(edl.segments[0].crop, { cx: 0.3, cy: 0.5, zoom: 1.2 });
    assert.deepEqual(edl.segments[1].crop, { cx: 0.5, cy: 0.4, zoom: 1 });
  });

  it("ignores the plan in center mode", () => {
    const input = sampleInput("punchy-talking-head", { plan: planWith([{ segment: "s1", cx: 0.1, cy: 0.1, zoom: 1.4, panTo: null, subject: "x" }]) });
    input.preset.reframe.mode = "center";
    const edl = buildEdl(input, fakeDeps);
    assert.deepEqual(edl.segments[0].crop, { cx: 0.5, cy: 0.4, zoom: 1 });
  });

  it("keeps the whole frame in fit-blur mode and records the focus only", () => {
    const edl = build("educational-explainer", { plan: planWith([{ segment: "s1", cx: 0.25, cy: 0.6, zoom: 1.4, panTo: null, subject: "chart" }]) });
    assert.equal(edl.reframe.mode, "fit-blur");
    assert.deepEqual(edl.segments[0].crop, { cx: 0.25, cy: 0.6, zoom: 1 });
  });

  it("limits the crop zoom so the crop stays at least 360 source pixels tall", () => {
    const input = sampleInput("punchy-talking-head", { plan: planWith([{ segment: "s1", cx: 0.5, cy: 0.5, zoom: 1.5, panTo: null, subject: "x" }]) });
    input.source = { ...input.source, width: 800, height: 450 };
    const edl = buildEdl(input, fakeDeps);
    assert.ok(edl.segments[0].crop.zoom <= 450 / 360 + 1e-9);
    assert.match(edl.notes.join("|"), /Crop zoom limited/);
  });

  it("pans only when the skill allows it and slows a pan that is too fast", () => {
    const planPan = planWith([{ segment: "s1", cx: 0.3, cy: 0.5, zoom: 1.1, panTo: { cx: 0.9, cy: 0.5 }, subject: "x" }]);
    assert.equal(build("punchy-talking-head", { plan: planPan }).segments[0].panTo, null);
    const edl = build("cinematic-story", { plan: planPan });
    const pan = edl.segments[0].panTo;
    assert.ok(pan);
    // 4 s segment at 0.03 of the width per second: at most 0.12 of travel
    assert.ok(near(pan.cx - 0.3, 0.12, 0.005));
  });

  it("does not pan a segment shorter than 2 s", () => {
    const input = sampleInput("cinematic-story", { plan: planWith([{ segment: "s1", cx: 0.3, cy: 0.5, zoom: 1.1, panTo: { cx: 0.4, cy: 0.5 }, subject: "x" }]) });
    input.segments[0] = { id: "s1", srcStart: 1, srcEnd: 2.5 };
    assert.equal(buildEdl(input, fakeDeps).segments[0].panTo, null);
  });
});

describe("cropRect", () => {
  const edl = { source: { width: 1280, height: 720 } };
  it("makes the largest even 9:16 window of a 16:9 source", () => {
    assert.deepEqual(cropRect(edl, { crop: { cx: 0.5, cy: 0.5, zoom: 1 } }), { x: 438, y: 0, w: 404, h: 720 });
  });
  it("tightens with zoom and clamps inside the frame", () => {
    const r = cropRect(edl, { crop: { cx: 0, cy: 0, zoom: 2 } });
    assert.deepEqual(r, { x: 0, y: 0, w: 202, h: 360 });
    const far = cropRect(edl, { crop: { cx: 1, cy: 1, zoom: 2 } });
    assert.equal(far.x + far.w, 1280);
    assert.equal(far.y + far.h, 720);
  });
  it("crops a portrait source by width", () => {
    const r = cropRect({ source: { width: 720, height: 1600 } }, { crop: { cx: 0.5, cy: 0.5, zoom: 1 } });
    assert.equal(r.w, 720);
    assert.equal(r.h, 1280);
  });
});

describe("buildEdl zooms", () => {
  const planWith = (extra) => ({ platform: "tiktok", removeWords: [], reframe: [], zooms: [], emphasis: [], transitions: [], sfx: [], titleCard: "", gradePreset: null, notes: "", ...extra });

  it("turns a planned zoom into output times with the preset's ease and a clamped scale", () => {
    const edl = build("punchy-talking-head", { plan: planWith({ zooms: [{ fromWord: 4, toWord: 6, scale: 1.5, style: "push" }] }) });
    assert.equal(edl.zooms.length, 1);
    const z = edl.zooms[0];
    assert.equal(z.scale, 1.25);
    assert.equal(z.style, "punch");
    assert.equal(z.ease, 0.06);
    assert.ok(near(z.start, 1.2, 0.04) && near(z.end, 2.25, 0.05));
    assert.deepEqual(z.focus, { cx: 0.5, cy: 0.42 });
  });

  it("follows the plan's style when the preset is mixed", () => {
    const edl = build("hype-reel", { plan: planWith({ zooms: [{ fromWord: 4, toWord: 5, scale: 1.2, style: "push" }] }) });
    assert.equal(edl.zooms[0].style, "push");
  });

  it("drops a later zoom that is closer than minGapSec", () => {
    const edl = build("punchy-talking-head", { plan: planWith({ zooms: [{ fromWord: 4, toWord: 5, scale: 1.2, style: "punch" }, { fromWord: 6, toWord: 7, scale: 1.2, style: "punch" }] }) });
    assert.equal(edl.zooms.length, 1);
    assert.match(edl.notes.join("|"), /too close/);
  });

  it("makes automatic zooms at the cadence when the plan has none", () => {
    const edl = build("punchy-talking-head");
    assert.ok(edl.zooms.length >= 1);
    assert.ok(edl.zooms[0].start >= 6 - 0.01);
    for (const z of edl.zooms) assert.ok(z.end - z.start <= 2.01);
    assert.equal(edl.zooms[0].scale, 1.15);
  });

  it("makes no zooms when the skill has them off", () => {
    assert.deepEqual(build("clean-default", { plan: planWith({ zooms: [{ fromWord: 4, toWord: 5, scale: 1.2, style: "punch" }] }) }).zooms, []);
  });

  it("maps the focus into the fitted frame in fit-blur mode", () => {
    const edl = build("educational-explainer", {
      plan: planWith({ reframe: [{ segment: "s1", cx: 0.25, cy: 0.5, zoom: 1, panTo: null, subject: "chart" }], zooms: [{ fromWord: 2, toWord: 3, scale: 1.2, style: "push" }] }),
    });
    assert.equal(edl.zooms[0].focus.cx, 0.25);
    // 16:9 source fitted to width 1080 is 607.5 px tall, centred: cy 0.5 stays at the middle
    assert.ok(near(edl.zooms[0].focus.cy, 0.5, 0.002));
  });
});

describe("buildEdl transitions", () => {
  const planWith = (transitions) => ({ platform: "tiktok", removeWords: [], reframe: [], zooms: [], emphasis: [], transitions, sfx: [], titleCard: "", gradePreset: null, notes: "" });

  it("uses an allowed planned type at the boundary after a segment", () => {
    const edl = build("punchy-talking-head", { plan: planWith([{ afterSegment: "s1", type: "flash" }]) });
    assert.deepEqual(edl.transitions, [{ afterSegment: "s1", at: 4, type: "flash", durationSec: 0.12 }]);
  });

  it("falls back to the default (a cut, so no entry) for a type the skill does not allow", () => {
    const edl = build("clean-default", { plan: planWith([{ afterSegment: "s1", type: "whip" }]) });
    assert.deepEqual(edl.transitions, []);
    assert.match(edl.notes.join("|"), /Transition "whip" after s1 is not allowed/);
  });

  it("uses the default transition at every boundary when it is not a cut", () => {
    const edl = build("cinematic-story");
    assert.deepEqual(edl.transitions.map((t) => [t.afterSegment, t.type, t.durationSec]), [["s1", "fade", 0.3], ["s2", "fade", 0.3]]);
    assert.deepEqual(edl.intro, { type: "fade", durationSec: 0.6 });
  });
});

describe("buildEdl subtitles", () => {
  it("breaks cues at the word limit, sentence ends and gaps", () => {
    const edl = build("punchy-talking-head");
    for (const cue of edl.subtitles.cues) assert.ok(cue.words.length <= 3);
    const texts = edl.subtitles.cues.map((c) => c.text);
    assert.ok(texts[0].split(" ").length <= 3);
    // "works." ends a sentence, so the next cue starts at "here"
    const idx = texts.findIndex((t) => /works\.$/.test(t));
    assert.ok(idx >= 0);
    assert.match(texts[idx + 1], /^here/);
  });

  it("uppercases display words, strips punctuation but keeps a final question mark, and escapes braces", () => {
    const words = sampleWords(3);
    words[0].text = "“hello,”";
    words[1].text = "wor{l}d?";
    words[2].text = "back\\slash";
    const edl = build("punchy-talking-head", { words });
    const display = edl.subtitles.cues.flatMap((c) => c.words.map((w) => w.text));
    assert.deepEqual(display, ["HELLO", "WORLD?", "BACK/SLASH"]);
    assert.equal(edl.subtitles.cues[0].text.startsWith("“hello,”"), true);
  });

  it("splits long cues into lines at the most even point and records each word's line", () => {
    const words = sampleWords(5);
    words[0].text = "internationalization";
    words[1].text = "extraordinarily";
    const input = sampleInput("clean-default", { words });
    const edl = buildEdl(input, fakeDeps);
    const cue = edl.subtitles.cues[0];
    assert.ok(cue.lines.length >= 2 && cue.lines.length <= 2);
    assert.equal(cue.lines.join(" "), cue.words.map((w) => w.text).join(" "));
    assert.equal(cue.words[0].line, 0);
    assert.equal(cue.words[cue.words.length - 1].line, cue.lines.length - 1);
  });

  it("emphasises the words the plan names (strong first) and nothing else", () => {
    const plan = { platform: "tiktok", removeWords: [], reframe: [], zooms: [], transitions: [], sfx: [], titleCard: "", gradePreset: null, notes: "", emphasis: [{ word: 1, level: "keyword" }, { word: 2, level: "strong" }] };
    const edl = build("punchy-talking-head", { plan });
    const first = edl.subtitles.cues[0];
    // maxPerCue is 1: the strong word wins over the keyword
    assert.deepEqual(first.words.map((w) => w.emphasis), ["none", "none", "strong"]);
    const total = edl.subtitles.cues.reduce((n, c) => n + c.words.filter((w) => w.emphasis !== "none").length, 0);
    assert.equal(total, 1);
  });

  it("picks keywords by rule when the plan names none and the skill allows it", () => {
    const words = sampleWords(40);
    words[5].text = "20";
    const edl = build("punchy-talking-head", { words });
    const marked = edl.subtitles.cues.flatMap((c) => c.words).filter((w) => w.emphasis !== "none");
    assert.ok(marked.length > 0);
    assert.ok(marked.some((w) => w.emphasis === "strong" && /\d/.test(w.text)));
  });

  it("emphasises nothing when the skill has emphasis off", () => {
    const edl = build("clean-default");
    assert.ok(edl.subtitles.cues.every((c) => c.words.every((w) => w.emphasis === "none")));
  });

  it("starts a new cue at a visible transition", () => {
    const plan = { platform: "tiktok", removeWords: [], reframe: [], zooms: [], emphasis: [], transitions: [{ afterSegment: "s1", type: "flash" }], sfx: [], titleCard: "", gradePreset: null, notes: "" };
    const edl = build("podcast-highlight", { plan: { ...plan, transitions: [{ afterSegment: "s1", type: "fade" }] } });
    const boundary = edl.transitions[0].at;
    for (const cue of edl.subtitles.cues) assert.ok(!(cue.start < boundary - 0.05 && cue.end > boundary + 0.3), "a cue crosses the transition");
  });

  it("copies style and the safe-zone placement", () => {
    const edl = build("hype-reel");
    assert.equal(edl.subtitles.style.alignment, 5);
    assert.equal(edl.subtitles.style.marginV, 0);
    assert.equal(build("punchy-talking-head").subtitles.style.marginV, 442);
    assert.equal(edl.subtitles.style.emphasisScale, 125);
    assert.deepEqual(edl.subtitles.style.emphasisColours, ["#FF3D6E", "#3DF2FF", "#FFE600"]);
  });

  it("has no cues when the skill turns subtitles off", () => {
    const input = sampleInput("clean-default");
    input.preset.subtitles.enabled = false;
    const edl = buildEdl(input, fakeDeps);
    assert.equal(edl.subtitles.enabled, false);
    assert.deepEqual(edl.subtitles.cues, []);
  });

  it("merges a cue that would last under 0.2 s into its neighbour", () => {
    const words = sampleWords(6, { step: 0.12, length: 0.1 });
    const edl = build("punchy-talking-head", { words, segments: [{ id: "s1", srcStart: 1, srcEnd: 2 }] });
    for (const cue of edl.subtitles.cues) assert.ok(cue.end - cue.start >= 0.19);
  });
});

describe("buildEdl hook", () => {
  it("prefers the plan's titleCard, uppercases, and trims to maxChars with an ellipsis", () => {
    const plan = { platform: "tiktok", removeWords: [], reframe: [], zooms: [], emphasis: [], transitions: [], sfx: [], titleCard: "this title is far too long to fit on the card for the hype reel", gradePreset: null, notes: "" };
    const edl = build("hype-reel", { plan });
    assert.ok(edl.hook.text.length <= 32);
    assert.ok(edl.hook.text.endsWith("…"));
    assert.equal(edl.hook.text, edl.hook.text.toUpperCase());
    assert.equal(edl.hook.end, 1.8);
    assert.ok(edl.hook.lines.length <= 3);
  });

  it("is off when the text is empty or the skill style is none", () => {
    assert.equal(build("clean-default", { hookText: "" }).hook.enabled, false);
    const input = sampleInput("clean-default");
    input.preset.hook.style = "none";
    assert.equal(buildEdl(input, fakeDeps).hook.enabled, false);
  });

  it("never lasts longer than the clip", () => {
    const edl = build("clean-default", { segments: [{ id: "s1", srcStart: 1, srcEnd: 2 }] });
    assert.equal(edl.hook.end, 1);
  });
});

describe("buildEdl grade and audio", () => {
  const planWith = (extra) => ({ platform: "tiktok", removeWords: [], reframe: [], zooms: [], emphasis: [], transitions: [], sfx: [], titleCard: "", gradePreset: null, notes: "", ...extra });

  it("takes the plan's grade only when the skill allows it", () => {
    assert.equal(build("punchy-talking-head", { plan: planWith({ gradePreset: "vivid" }) }).grade.preset, "vivid");
    assert.equal(build("punchy-talking-head", { plan: planWith({ gradePreset: "mono" }) }).grade.preset, "punchy");
  });

  it("resolves the LUT through the registry helper and keeps its strength", () => {
    const edl = build("cinematic-story");
    assert.deepEqual(edl.grade.lut, { skillId: "cinematic-story", file: "assets/teal-orange.cube", path: "/skills/cinematic-story/assets/teal-orange.cube", strength: 0.6 });
    assert.equal(edl.grade.vignette, 0.45);
    assert.equal(edl.grade.grain, 6);
  });

  it("skips the LUT with a note when it cannot be resolved", () => {
    const edl = build("cinematic-story", {}, { ...fakeDeps, resolveSkillAsset: () => { throw new Error("escapes the skill folder"); } });
    assert.equal(edl.grade.lut, null);
    assert.match(edl.notes.join("|"), /could not be found/);
  });

  it("places plan sound effects at the output time of their word and drops sounds the skill does not allow", () => {
    const plan = planWith({ sfx: [{ atWord: 6, sound: "sfx:pop" }, { atWord: 9, sound: "sfx:riser" }] });
    const edl = build("punchy-talking-head", { plan });
    const planned = edl.audio.sfx.filter((s) => s.origin === "plan");
    assert.deepEqual(planned.map((s) => s.id), ["sfx:pop"]);
    assert.ok(near(planned[0].at, 1.8, 0.05));
    assert.match(edl.notes.join("|"), /sfx:riser is not allowed/);
  });

  it("adds the hook sound at 0, a sound before each visible transition and one on each punch zoom", () => {
    const plan = planWith({ transitions: [{ afterSegment: "s1", type: "zoom" }], zooms: [{ fromWord: 10, toWord: 11, scale: 1.2, style: "punch" }] });
    const edl = build("punchy-talking-head", { plan });
    const byOrigin = (o) => edl.audio.sfx.filter((s) => s.origin === o);
    assert.deepEqual(byOrigin("hook").map((s) => [s.id, s.at]), [["sfx:hit", 0]]);
    assert.deepEqual(byOrigin("transition").map((s) => [s.id, s.at]), [["sfx:whoosh", 3.85]]);
    assert.equal(byOrigin("zoom")[0].id, "sfx:tick");
    assert.ok(edl.audio.sfx.every((s) => s.gainDb === -16));
  });

  it("keeps sounds at least 0.8 s apart, plan entries first, and caps them at maxPerClip", () => {
    const plan = planWith({ sfx: [{ atWord: 0, sound: "sfx:pop" }] });
    const edl = build("punchy-talking-head", { plan });
    // the plan sound at 0 s displaces the hook sound that would sit at the same time
    assert.ok(!edl.audio.sfx.some((s) => s.origin === "hook"));
    for (let i = 1; i < edl.audio.sfx.length; i += 1) assert.ok(edl.audio.sfx[i].at - edl.audio.sfx[i - 1].at >= 0.8 - 1e-6);
    assert.ok(edl.audio.sfx.length <= 6);
  });

  it("has no sound effects when the skill turns them off and a music bed only when enabled", () => {
    const quiet = build("clean-default", { plan: planWith({ sfx: [{ atWord: 3, sound: "sfx:pop" }] }) });
    assert.deepEqual(quiet.audio.sfx, []);
    const podcast = build("podcast-highlight");
    assert.deepEqual(podcast.audio.music, { id: "bed:pad", gainDb: -30, duckDb: 12, fadeInSec: 1, fadeOutSec: 1.5 });
    assert.deepEqual(podcast.audio.loudness, { i: -16, tp: -1.5, lra: 11 });
  });
});

describe("EDL against the JSON Schema", { skip: !jsonSchema && "lib/json-schema.js is not there yet" }, () => {
  for (const id of Object.keys(presets)) {
    it(`a ${id} EDL validates`, () => {
      const edl = validateEdl(build(id), { sourceDurationSec: 60, platform: "tiktok" }, fakeDeps).edl;
      const result = jsonSchema.validate(edlSchema, edl);
      assert.deepEqual(result.errors, []);
      assert.equal(result.ok, true);
    });
  }

  it("a broken EDL does not", () => {
    const edl = build("clean-default");
    edl.output.fps = 31;
    assert.equal(jsonSchema.validate(edlSchema, edl).ok, false);
  });
});

describe("validateEdl", () => {
  const fresh = (id = "clean-default", over = {}) => build(id, over);
  const run = (edl, opts = { sourceDurationSec: 60, platform: "tiktok" }) => validateEdl(edl, opts, fakeDeps);

  it("leaves a good EDL untouched and is idempotent", () => {
    const { edl, notes, errors } = run(fresh("punchy-talking-head"));
    assert.deepEqual(errors, []);
    assert.deepEqual(notes, []);
    const again = run(edl);
    assert.deepEqual(again.edl, edl);
    assert.deepEqual(again.notes, []);
  });

  it("returns a deep copy", () => {
    const original = fresh();
    const { edl } = run(original);
    edl.segments[0].srcStart = 99;
    assert.notEqual(original.segments[0].srcStart, 99);
  });

  it("1. moves the window inside the source and clips segments to the window", () => {
    const edl = fresh();
    edl.window = { startSec: 2, endSec: 70 };
    const { edl: out, notes } = run(edl, { sourceDurationSec: 12, platform: "tiktok" });
    assert.equal(out.window.endSec, 12);
    assert.equal(out.segments[0].srcStart, 2);
    assert.ok(out.segments[out.segments.length - 1].srcEnd <= 12);
    assert.ok(notes.length > 0);
  });

  it("1. sorts segments, removes overlaps and drops pieces under two frames", () => {
    const edl = fresh();
    edl.segments = [edl.segments[1], edl.segments[0], { ...edl.segments[2], srcStart: 9, srcEnd: 9.03, id: "s9" }];
    edl.segments[1].srcEnd = 5.8;
    const { edl: out, notes } = run(edl);
    assert.deepEqual(out.segments.map((s) => s.id), ["s1", "s2"]);
    assert.ok(out.segments[1].srcStart >= out.segments[0].srcEnd);
    assert.match(notes.join("|"), /shorter than 2 frames/);
  });

  it("1. reports an empty edit as an error", () => {
    const edl = fresh();
    edl.window = { startSec: 100, endSec: 120 };
    const { errors } = run(edl, { sourceDurationSec: 60, platform: "tiktok" });
    assert.deepEqual(errors, ["Empty edit"]);
  });

  it("2. snaps source times to the frame grid and recomputes output times", () => {
    const edl = fresh();
    edl.segments[0].srcStart = 1.013;
    edl.segments[1].srcEnd = 9.017;
    const { edl: out } = run(edl);
    for (const s of out.segments) {
      assert.ok(Math.abs(s.srcStart * 30 - Math.round(s.srcStart * 30)) < 2e-3);
      assert.ok(Math.abs(s.srcEnd * 30 - Math.round(s.srcEnd * 30)) < 2e-3);
    }
    assert.equal(out.segments[0].outStart, 0);
    assert.equal(out.durationSec, out.segments[out.segments.length - 1].outEnd);
  });

  it("3. shortens an edit longer than the platform maximum", () => {
    const edl = fresh("clean-default", { window: { startSec: 0, endSec: 300 }, segments: [{ id: "s1", srcStart: 0, srcEnd: 100 }] });
    const { edl: out, notes } = run(edl, { sourceDurationSec: 300, platform: "tiktok" });
    assert.ok(out.durationSec <= 60.001);
    assert.ok(out.durationSec > 59);
    assert.match(notes.join("|"), /60 s limit/);
  });

  it("4. only notes an edit shorter than the minimum clip length", () => {
    const { edl: out, notes } = run(fresh("clean-default", { segments: [{ id: "s1", srcStart: 1, srcEnd: 3 }] }));
    assert.equal(out.segments.length, 1);
    assert.match(notes.join("|"), /shorter than the 8 s minimum/);
  });

  it("5. clips zooms, caps their scale and drops overlapping or tiny ones", () => {
    const edl = fresh();
    const f = { cx: 0.5, cy: 0.42 };
    edl.zooms = [
      { start: 1, end: 2, scale: 2, style: "punch", ease: 0.06, focus: f },
      { start: 1.5, end: 2.5, scale: 1.1, style: "punch", ease: 0.06, focus: f },
      { start: 5, end: 5.02, scale: 1.1, style: "punch", ease: 0.06, focus: f },
      { start: 10.5, end: 14, scale: 1.1, style: "push", ease: 0.06, focus: f },
    ];
    const { edl: out } = run(edl);
    assert.equal(out.zooms.length, 2);
    assert.equal(out.zooms[0].scale, 1.6);
    assert.ok(out.zooms[1].end <= out.durationSec + 1e-6);
  });

  it("6. keeps transitions only at real boundaries and shortens them to fit", () => {
    const edl = fresh("punchy-talking-head");
    edl.transitions = [
      { afterSegment: "s1", at: 0, type: "flash", durationSec: 0.6 },
      { afterSegment: "s9", at: 3, type: "fade", durationSec: 0.2 },
      { afterSegment: "s3", at: 11, type: "fade", durationSec: 0.2 },
      { afterSegment: "s2", at: 0, type: "cut", durationSec: 0.1 },
    ];
    edl.segments[1].srcEnd = 5.9;
    const { edl: out } = run(edl);
    assert.equal(out.transitions.length, 1);
    assert.equal(out.transitions[0].afterSegment, "s1");
    assert.equal(out.transitions[0].at, out.segments[0].outEnd);
    assert.ok(out.transitions[0].durationSec <= 0.6);
  });

  it("6. limits a transition to half the shorter neighbour", () => {
    const edl = fresh("punchy-talking-head", { segments: [{ id: "s1", srcStart: 1, srcEnd: 1.5 }, { id: "s2", srcStart: 5, srcEnd: 9 }] });
    edl.transitions = [{ afterSegment: "s1", at: 0.5, type: "fade", durationSec: 0.4 }];
    const { edl: out } = run(edl);
    assert.ok(out.transitions[0].durationSec <= 0.25 + 1e-6);
  });

  it("7. clips cues to the clip, merges cues under 0.2 s and keeps words inside their cue", () => {
    const edl = fresh();
    const cues = edl.subtitles.cues;
    cues[1].start = cues[0].end - 0.05;
    cues[2].end = cues[2].start + 0.1;
    cues[cues.length - 1].end = edl.durationSec + 5;
    cues[3].words[0].end = cues[3].end + 2;
    const before = cues.length;
    const { edl: out } = run(edl);
    assert.ok(out.subtitles.cues.length < before);
    for (let i = 0; i < out.subtitles.cues.length; i += 1) {
      const c = out.subtitles.cues[i];
      assert.ok(c.end <= out.durationSec + 1e-6);
      if (i > 0) assert.ok(c.start >= out.subtitles.cues[i - 1].end - 1e-6);
      for (const w of c.words) assert.ok(w.start >= c.start - 1e-6 && w.end <= c.end + 1e-6);
    }
  });

  it("8. cuts the hook to the clip and switches it off for a clip under one second", () => {
    const long = fresh();
    long.hook.end = 99;
    assert.equal(run(long).edl.hook.end, long.durationSec);
    const tiny = fresh("clean-default", { segments: [{ id: "s1", srcStart: 1, srcEnd: 1.5 }] });
    const { edl: out, notes } = run(tiny);
    assert.equal(out.hook.enabled, false);
    assert.match(notes.join("|"), /title card was turned off/);
  });

  it("9. drops sound effects that fall outside the clip", () => {
    const edl = fresh("punchy-talking-head");
    edl.audio.sfx = [{ id: "sfx:pop", at: 2, gainDb: -16, origin: "plan" }, { id: "sfx:pop", at: 99, gainDb: -16, origin: "plan" }, { id: "sfx:pop", at: edl.durationSec - 0.01, gainDb: -16, origin: "plan" }];
    const { edl: out } = run(edl);
    assert.deepEqual(out.audio.sfx.map((s) => s.at), [2]);
  });

  it("10. clamps crops and pans into range", () => {
    const edl = fresh();
    edl.segments[0].crop = { cx: -0.4, cy: 3, zoom: 7 };
    edl.segments[0].panTo = { cx: 2, cy: -1 };
    const { edl: out } = run(edl);
    assert.deepEqual(out.segments[0].crop, { cx: 0, cy: 1, zoom: 2 });
    assert.deepEqual(out.segments[0].panTo, { cx: 1, cy: 0 });
  });

  it("11. re-resolves a missing LUT path from the skill and drops it when still missing", () => {
    const edl = fresh("cinematic-story");
    edl.grade.lut.path = "/definitely/not/here.cube";
    const found = validateEdl(edl, { sourceDurationSec: 60, platform: "tiktok" }, { ...fakeDeps, lutPath: (id, file) => `/skills/${id}/${file}` });
    assert.equal(found.edl.grade.lut.path, "/skills/cinematic-story/assets/teal-orange.cube");
    const missing = validateEdl(edl, { sourceDurationSec: 60, platform: "tiktok" }, fakeDeps);
    assert.equal(missing.edl.grade.lut, null);
    assert.match(missing.notes.join("|"), /colour look file is missing/);
  });
});

describe("summarizeEdl and mapSourceToOutput", () => {
  const plan = {
    platform: "tiktok", removeWords: [{ fromWord: 20, toWord: 21, reason: "filler" }], reframe: [], zooms: [{ fromWord: 4, toWord: 6, scale: 1.2, style: "punch" }],
    emphasis: [], transitions: [{ afterSegment: "s1", type: "flash" }], sfx: [], titleCard: "", gradePreset: null, notes: "",
  };
  const analysis = { hasAudio: true, silences: [], pauses: [{ start: 6.95, end: 7.0 }, { start: 7.55, end: 7.6 }] };
  const edl = validateEdl(build("punchy-talking-head", { plan, analysis }), { sourceDurationSec: 60, platform: "tiktok" }, fakeDeps).edl;

  it("summarises the edit for a clip card", () => {
    const s = summarizeEdl(edl);
    assert.equal(s.durationSec, edl.durationSec);
    assert.equal(s.windowSec, 12);
    assert.equal(s.cuts, 3);
    assert.equal(s.wordsRemoved, 2);
    assert.equal(s.zooms, 1);
    assert.deepEqual(s.transitions, { flash: 1 });
    assert.equal(s.subtitleEffect, "karaoke");
    assert.equal(s.hook, true);
    assert.equal(s.grade, "punchy");
    assert.equal(s.lut, false);
    assert.equal(s.music, null);
    assert.equal(s.loudnessLufs, -14);
    assert.equal(s.reframeMode, "subject");
    assert.ok(s.removedSec > 0);
  });

  it("does not count words whose removal was refused", () => {
    const refused = build("clean-default", { plan: { ...plan, removeWords: [{ fromWord: 20, toWord: 21, reason: "false_start" }] } });
    assert.equal(summarizeEdl(refused).wordsRemoved, 0);
  });

  it("maps source seconds to output seconds and cut moments to null", () => {
    assert.equal(mapSourceToOutput(edl, 1), 0);
    assert.ok(near(mapSourceToOutput(edl, 2), 1, 1e-6));
    assert.equal(mapSourceToOutput(edl, 5.2), null);
    assert.equal(mapSourceToOutput(edl, 7.2), null);
    assert.equal(mapSourceToOutput(edl, 0.5), null);
    assert.equal(mapSourceToOutput(edl, 13), edl.durationSec);
  });
});

describe("subtitles and cuts stay on what the viewer hears (live run 1)", () => {
  const word = (i, text, start, end) => ({ i, text, start, end, cue: 0 });

  it("subtitles a word cut by a boundary only when at least 60 % of it is kept", () => {
    const words = [word(0, "kept", 1.0, 1.5), word(1, "mostly", 1.8, 2.3), word(2, "barely", 2.6, 3.1)];
    const segments = [{ srcStart: 0.9, srcEnd: 2.2, outStart: 0 }, { srcStart: 2.85, srcEnd: 4, outStart: 1.3 }];
    // "mostly": 0.4 of 0.5 s kept (80 %); "barely": 0.25 of 0.5 s kept (50 %)
    assert.deepEqual(mapWords(words, segments).map((w) => w.text), ["kept", "mostly"]);
  });

  it("knows whole sentences from punctuation, and lets unpunctuated captions pass", () => {
    const words = ["One", "two.", "Three", "four.", "Five"].map((text, i) => word(i, text, i, i + 0.5));
    assert.equal(wholeSentences(words, 2, 3), true);
    assert.equal(wholeSentences(words, 4, 4), true, "the last word of the clip ends a sentence");
    assert.equal(wholeSentences(words, 1, 2), false);
    assert.equal(wholeSentences(words, 0, 0), false);
    const plain = ["so", "this", "is"].map((text, i) => word(i, text, i, i + 0.5));
    assert.equal(wholeSentences(plain, 1, 1), true);
  });

  const pauses = [{ start: 6.95, end: 7.0 }, { start: 7.55, end: 7.6 }];
  const analysis = { hasAudio: true, silences: [], pauses };
  const plan = (reason) => ({
    platform: "tiktok", removeWords: [{ fromWord: 20, toWord: 21, reason }], reframe: [], zooms: [], emphasis: [], transitions: [],
    sfx: [], titleCard: "", gradePreset: null, notes: "",
  });
  const withText = (edits) => sampleWords(40).map((w) => (edits[w.i] ? { ...w, text: edits[w.i] } : w));

  it("keeps a tangent that starts or ends inside a sentence, with a note", () => {
    const edl = build("punchy-talking-head", { analysis, plan: plan("tangent"), words: withText({ 5: "first.", 30: "later." }) });
    assert.equal(edl.segments.length, 3);
    assert.match(edl.notes.join("|"), /Kept a tangent at 0:07\.0 \(2 words\): it is not a whole sentence/);
  });

  it("cuts a tangent that is a whole sentence", () => {
    const edl = build("punchy-talking-head", { analysis, plan: plan("tangent"), words: withText({ 19: "before.", 21: "aside." }) });
    assert.deepEqual(edl.segments.map((s) => s.id), ["s1", "s2a", "s2b", "s3"]);
  });

  it("still cuts a filler inside a sentence", () => {
    const edl = build("punchy-talking-head", { analysis, plan: plan("filler"), words: withText({ 5: "first.", 30: "later." }) });
    assert.deepEqual(edl.segments.map((s) => s.id), ["s1", "s2a", "s2b", "s3"]);
  });
});

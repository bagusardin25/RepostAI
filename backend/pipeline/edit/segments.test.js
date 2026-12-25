import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { candidateSegments, ceilToGrid, floorToGrid, refineWindow, roundToGrid, silenceBetweenSentences, snapToSentences } from "./segments.js";
import { presets } from "./testkit.js";

const clean = presets["clean-default"];
const punchy = presets["punchy-talking-head"];

const grid = (t, fps) => Math.abs(t * fps - Math.round(t * fps)) < 2e-3;

describe("frame grid helpers", () => {
  it("floors, ceils and rounds to 1/fps without stepping off values already on the grid", () => {
    assert.equal(floorToGrid(1.0, 30), 1);
    assert.equal(ceilToGrid(1.0, 30), 1);
    assert.ok(Math.abs(floorToGrid(1.02, 30) - 1) < 1e-9);
    assert.ok(Math.abs(ceilToGrid(1.02, 30) - 1.0333333) < 1e-6);
    assert.ok(Math.abs(roundToGrid(1.02, 30) - 1.0333333) < 1e-6);
    assert.equal(floorToGrid(2 / 30, 30) * 30, 2);
  });
});

describe("refineWindow", () => {
  const words = [
    { i: 0, text: "hello", start: 1.0, end: 1.4, cue: 0 },
    { i: 1, text: "there.", start: 1.5, end: 2.0, cue: 0 },
    { i: 2, text: "next", start: 5.0, end: 5.4, cue: 1 },
    { i: 3, text: "sentence", start: 5.5, end: 6.2, cue: 1 },
    { i: 4, text: "ends.", start: 6.3, end: 6.9, cue: 1 },
    { i: 5, text: "after", start: 7.5, end: 8.0, cue: 2 },
  ];
  const opts = { platform: "tiktok", fps: 30, sourceDurationSec: 60 };

  it("starts just before the first word and ends just after the last", () => {
    const r = refineWindow({ startSec: 0.5, endSec: 7.0 }, words, {}, clean, opts);
    assert.ok(r.startSec <= 1.0 && r.startSec >= 0.8);
    assert.ok(r.endSec >= 6.9 && r.endSec <= 7.1);
    assert.equal(r.words.length, 5);
  });

  it("never starts before the previous word's end", () => {
    const tight = refineWindow({ startSec: 5.0, endSec: 7.0 }, words, {}, { ...clean, pacing: { ...clean.pacing, keepPaddingSec: 0.5 } }, opts);
    assert.ok(tight.startSec >= 2.0 - 1 / 30);
  });

  it("never ends after the next word's start", () => {
    const tight = refineWindow({ startSec: 1.0, endSec: 2.0 }, words, {}, { ...clean, pacing: { ...clean.pacing, keepPaddingSec: 3 } }, opts);
    assert.ok(tight.endSec <= 5.0);
  });

  it("snaps the start down and the end up to the frame grid", () => {
    const r = refineWindow({ startSec: 0.5, endSec: 7.0 }, words, {}, punchy, opts);
    assert.ok(grid(r.startSec, 30) && grid(r.endSec, 30));
  });

  it("keeps the planned window when no word falls inside", () => {
    const r = refineWindow({ startSec: 20, endSec: 30 }, words, {}, clean, opts);
    assert.equal(r.startSec, 20);
    assert.equal(r.endSec, 30);
    assert.deepEqual(r.words, []);
  });

  it("drops words from the end when the window is too long and prefers a sentence end", () => {
    const long = [];
    for (let i = 0; i < 200; i += 1) long.push({ i, text: i % 10 === 9 ? "end." : "word", start: i * 0.4, end: i * 0.4 + 0.3, cue: Math.floor(i / 10) });
    const r = refineWindow({ startSec: 0, endSec: 80 }, long, {}, clean, { ...opts, platform: "tiktok" });
    assert.ok(r.endSec - r.startSec <= 60.01);
    assert.match(r.words[r.words.length - 1].text, /end\./);
  });

  it("stays inside the source", () => {
    const r = refineWindow({ startSec: 1, endSec: 9 }, words, {}, clean, { ...opts, sourceDurationSec: 7.0 });
    assert.ok(r.endSec <= 7.0);
  });
});

describe("candidateSegments", () => {
  const opts = { fps: 30 };

  it("returns one segment when jump cuts are off", () => {
    const off = { ...clean, pacing: { ...clean.pacing, jumpCuts: false } };
    const segs = candidateSegments({ window: { startSec: 1, endSec: 10 }, silences: [{ start: 3, end: 5 }], preset: off, ...opts });
    assert.deepEqual(segs, [{ id: "s1", srcStart: 1, srcEnd: 10 }]);
  });

  it("cuts the middle of a long silence and keeps padding on both sides", () => {
    const segs = candidateSegments({ window: { startSec: 0, endSec: 12 }, silences: [{ start: 4, end: 5.2 }], preset: clean, ...opts });
    assert.equal(segs.length, 2);
    assert.ok(Math.abs(segs[0].srcEnd - 4.15) < 0.04);
    assert.ok(Math.abs(segs[1].srcStart - 5.05) < 0.04);
    assert.deepEqual(segs.map((s) => s.id), ["s1", "s2"]);
  });

  it("ignores silences shorter than the minimum", () => {
    const segs = candidateSegments({ window: { startSec: 0, endSec: 12 }, silences: [{ start: 4, end: 4.5 }], preset: clean, ...opts });
    assert.equal(segs.length, 1);
  });

  it("skips a cut that would leave under two frames", () => {
    const tiny = { ...punchy, pacing: { ...punchy.pacing, keepPaddingSec: 0.15, minSilenceSec: 0.3 } };
    const segs = candidateSegments({ window: { startSec: 0, endSec: 12 }, silences: [{ start: 4, end: 4.31 }], preset: tiny, ...opts });
    assert.equal(segs.length, 1);
  });

  it("merges pieces shorter than the minimum by undoing the shorter adjacent cut", () => {
    const preset = { ...clean, pacing: { ...clean.pacing, minSegmentSec: 1.0, minSilenceSec: 0.6, keepPaddingSec: 0.1 } };
    const segs = candidateSegments({
      window: { startSec: 0, endSec: 10 },
      silences: [{ start: 3, end: 4 }, { start: 4.5, end: 5.6 }],
      preset,
      ...opts,
    });
    // the piece between the silences is 0.5 s, so one cut is undone
    assert.equal(segs.length, 2);
    assert.ok(segs.every((s) => s.srcEnd - s.srcStart >= 1));
  });

  it("puts every boundary on the frame grid and numbers the pieces", () => {
    const segs = candidateSegments({
      window: { startSec: 0.03, endSec: 11.97 },
      silences: [{ start: 3.013, end: 4.21 }, { start: 7.5, end: 8.6 }],
      preset: punchy,
      ...opts,
    });
    assert.deepEqual(segs.map((s) => s.id), ["s1", "s2", "s3"]);
    for (const s of segs) assert.ok(grid(s.srcStart, 30) && grid(s.srcEnd, 30), JSON.stringify(s));
  });

  it("trims a silence that touches the window start or end instead of making an empty piece", () => {
    const segs = candidateSegments({ window: { startSec: 2, endSec: 10 }, silences: [{ start: 1.5, end: 3.0 }, { start: 9, end: 11 }], preset: clean, ...opts });
    assert.equal(segs.length, 1);
    assert.ok(segs[0].srcStart >= 2.8 && segs[0].srcEnd <= 9.2);
  });

  it("never returns more than 200 segments", () => {
    const silences = [];
    for (let i = 0; i < 300; i += 1) silences.push({ start: 2 + i * 2, end: 3 + i * 2 });
    const preset = { ...punchy, pacing: { ...punchy.pacing, minSegmentSec: 0.5, minSilenceSec: 0.5 } };
    const segs = candidateSegments({ window: { startSec: 0, endSec: 700 }, silences, preset, ...opts });
    assert.ok(segs.length <= 200);
  });
});

describe("snapToSentences and refineWindow on sentence edges (live run 1)", () => {
  // Words a second apart; `.` ends a sentence.
  const seq = (texts, from = 10) => texts.map((text, i) => ({ i, text, start: from + i, end: from + i + 0.8, cue: 0 }));
  const opts = { platform: "x", fps: 30, sourceDurationSec: 600 };

  it("drops the first words of the next sentence at the end (X clip: ...territory. I'll give you)", () => {
    const list = seq(["It", "starts", "to", "verge", "into", "slop", "territory.", "I'll", "give", "you", "an", "example."]);
    assert.deepEqual(snapToSentences(list, 0, 9), { firstIdx: 0, lastIdx: 6 });
    const r = refineWindow({ startSec: 10, endSec: 19.8 }, list, {}, clean, opts);
    assert.equal(r.words.at(-1).text, "territory.");
    assert.ok(r.endSec < 17 + 0.01, `ends before "I'll" starts (${r.endSec})`);
  });

  it("drops the tail of the previous sentence at the start (Instagram clip: trend. What OpenAI...)", () => {
    const list = seq(["continues", "that", "trend.", "What", "OpenAI", "models", "are", "good", "for.", "Next"]);
    assert.deepEqual(snapToSentences(list, 2, 8), { firstIdx: 3, lastIdx: 8 });
    const r = refineWindow({ startSec: 12, endSec: 18.8 }, list, {}, clean, opts);
    assert.equal(r.words[0].text, "What");
    assert.ok(r.startSec > 12.8 - 0.01, `starts after "trend." ends (${r.startSec})`);
  });

  it("extends to a sentence end that is closer than the one behind", () => {
    const list = seq(["One", "two", "three.", "Four", "five", "six", "seven", "eight", "nine."]);
    // backward to "three." costs 5 s (over the limit); forward to "nine." costs 1 s
    assert.deepEqual(snapToSentences(list, 0, 7), { firstIdx: 0, lastIdx: 8 });
  });

  it("never extends past the platform maximum", () => {
    const list = seq(["One", "two", "three.", "Four", "five", "six", "seven", "eight", "nine."]);
    assert.deepEqual(snapToSentences(list, 0, 7, { maxDuration: 8.5 }), { firstIdx: 0, lastIdx: 7 });
  });

  it("keeps at least 60 % of the planned speech when backing up", () => {
    const list = seq(["One.", "two", "three", "four", "five"]);
    // the only earlier sentence end would leave 0.8 s of 4.8 s
    assert.deepEqual(snapToSentences(list, 0, 4), { firstIdx: 0, lastIdx: 4 });
  });

  it("leaves captions without punctuation as they are", () => {
    const list = seq(["so", "this", "is", "it", "and", "then"]);
    assert.deepEqual(snapToSentences(list, 1, 4), { firstIdx: 1, lastIdx: 4 });
  });
});

describe("candidateSegments only jump-cuts where it does not break a line (live run 1)", () => {
  const w = (text, start, end) => ({ text, start, end });
  // "...takes that to an | extreme. | It gets so minimal" with a breath inside the first sentence and dead air after it
  const words = [
    w("takes", 10.0, 10.3), w("that", 10.35, 10.6), w("to", 10.65, 10.8), w("an", 10.85, 11.0),
    w("extreme.", 11.5, 12.0),
    w("It", 12.8, 12.95), w("gets", 13.0, 13.3), w("so", 13.35, 13.5), w("minimal.", 13.55, 14.1),
  ];
  const window = { startSec: 9.9, endSec: 14.2 };
  const inside = { start: 11.0, end: 11.5 }; // 0.5 s breath before "extreme."
  const between = { start: 12.0, end: 12.8 }; // 0.8 s after "extreme."

  it("cuts dead air between sentences but not a breath inside one (Instagram: to an | extreme)", () => {
    const segs = candidateSegments({ window, silences: [inside, between], preset: punchy, fps: 30, words });
    assert.equal(segs.length, 2);
    assert.ok(segs[0].srcEnd > 12.0 && segs[1].srcStart < 12.8, JSON.stringify(segs));
  });

  it("still cuts a long pause inside a sentence", () => {
    const long = [w("takes", 8.0, 8.3), w("that", 8.35, 8.6), w("to", 8.65, 8.8), w("an", 8.85, 9.0), w("extreme.", 10.3, 10.8)];
    const segs = candidateSegments({ window: { startSec: 7.9, endSec: 10.9 }, silences: [{ start: 9.0, end: 10.3 }], preset: punchy, fps: 30, words: long });
    assert.equal(segs.length, 2);
  });

  it("skips a cut that would save under a quarter second", () => {
    const short = { start: 12.0, end: 12.35 }; // 0.35 s minus 2 x 0.08 s padding = 0.19 s saved
    const segs = candidateSegments({ window, silences: [short], preset: punchy, fps: 30, words });
    assert.equal(segs.length, 1);
  });

  it("treats every silence as a sentence edge when the captions have no punctuation", () => {
    assert.equal(silenceBetweenSentences(inside, [w("so", 10, 10.5), w("then", 11.6, 12)]), true);
    assert.equal(silenceBetweenSentences(inside, words), false);
    assert.equal(silenceBetweenSentences(between, words), true);
  });
});

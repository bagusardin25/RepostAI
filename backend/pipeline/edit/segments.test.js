import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { candidateSegments, ceilToGrid, floorToGrid, refineWindow, roundToGrid } from "./segments.js";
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

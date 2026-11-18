import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { estimateWordTimings, pauseAfter, wordWeight } from "./words.js";

describe("word weights and pauses", () => {
  it("counts vowel groups, at least one, at most eight", () => {
    assert.equal(wordWeight("stop"), 1);
    assert.equal(wordWeight("everywhere"), 5);
    assert.equal(wordWeight("rhythm"), 1);
    assert.equal(wordWeight("a"), 1);
    assert.equal(wordWeight("internationalization"), 8);
  });

  it("counts one per digit and folds accents", () => {
    assert.equal(wordWeight("2026"), 4);
    assert.equal(wordWeight("café"), 2);
    assert.equal(wordWeight("naïve"), 2);
  });

  it("gives words with no Latin vowel a length-based weight", () => {
    assert.equal(wordWeight("日本語です"), 2);
    assert.equal(wordWeight("hmm"), 1);
  });

  it("adds a full pause after sentence ends and half after commas", () => {
    assert.equal(pauseAfter("works."), 1);
    assert.equal(pauseAfter("really?"), 1);
    assert.equal(pauseAfter("wait…"), 1);
    assert.equal(pauseAfter("so,"), 0.5);
    assert.equal(pauseAfter("then:"), 0.5);
    assert.equal(pauseAfter("plain"), 0);
  });
});

describe("estimateWordTimings", () => {
  const cues = [
    { startSec: 0, text: "Stop posting the same video." },
    { startSec: 4, text: "Here is the rule, always." },
    { startSec: 8, text: "That is all" },
  ];

  it("spreads a cue's words over its span up to the next cue", () => {
    const words = estimateWordTimings(cues, { startSec: 0, endSec: 20, durationSec: 60, pauses: [] });
    const first = words.filter((w) => w.cue === 0);
    assert.equal(first.length, 5);
    assert.ok(first[0].start >= 0 && first[0].start < 0.05);
    assert.ok(first[first.length - 1].end <= 4.01 && first[first.length - 1].end > 3);
  });

  it("numbers words from zero and keeps them in order without overlap", () => {
    const words = estimateWordTimings(cues, { startSec: 0, endSec: 20, durationSec: 60 });
    words.forEach((w, i) => assert.equal(w.i, i));
    for (let k = 1; k < words.length; k += 1) assert.ok(words[k].start >= words[k - 1].end - 1e-6);
  });

  it("gives longer words more time", () => {
    const words = estimateWordTimings([{ startSec: 0, text: "a internationalization" }], { startSec: 0, endSec: 10, durationSec: 10 });
    assert.ok(words[1].end - words[1].start > 3 * (words[0].end - words[0].start));
  });

  it("ends the last cue after 1.5 s or 0.42 s per word, whichever is longer", () => {
    const words = estimateWordTimings([{ startSec: 10, text: "one two three four five six seven eight" }], { startSec: 0, endSec: 30, durationSec: 60 });
    assert.ok(Math.abs(words[words.length - 1].end - (10 + 8 * 0.42)) < 0.2);
    const short = estimateWordTimings([{ startSec: 10, text: "hi" }], { startSec: 0, endSec: 30, durationSec: 60 });
    assert.ok(short[0].end <= 11.6);
  });

  it("never runs past the source duration", () => {
    const words = estimateWordTimings([{ startSec: 10, text: "one two three four five six seven eight" }], { startSec: 0, endSec: 30, durationSec: 11 });
    assert.ok(words[words.length - 1].end <= 11.1);
  });

  it("skips speech time covered by a long pause", () => {
    const withPause = estimateWordTimings([{ startSec: 0, text: "alpha beta gamma delta" }], { startSec: 0, endSec: 10, durationSec: 10, pauses: [{ start: 1, end: 3 }] });
    const none = estimateWordTimings([{ startSec: 0, text: "alpha beta gamma delta" }], { startSec: 0, endSec: 10, durationSec: 10, pauses: [] });
    // no word is placed inside the pause
    for (const w of withPause) assert.ok(!(w.start > 1.01 && w.start < 2.99), `word at ${w.start} sits in the pause`);
    assert.notDeepEqual(withPause.map((w) => w.start), none.map((w) => w.start));
  });

  it("ignores pauses of 0.12 s or less", () => {
    const a = estimateWordTimings(cues, { startSec: 0, endSec: 20, durationSec: 60, pauses: [{ start: 1, end: 1.1 }] });
    const b = estimateWordTimings(cues, { startSec: 0, endSec: 20, durationSec: 60, pauses: [] });
    assert.deepEqual(a, b);
  });

  it("only returns words that overlap the requested range", () => {
    const words = estimateWordTimings(cues, { startSec: 4, endSec: 8, durationSec: 60 });
    assert.ok(words.length > 0);
    assert.ok(words.every((w) => w.end > 4 && w.start < 8));
    assert.equal(words[0].i, 0);
  });

  it("lets cues that share a start second share the span by weight", () => {
    const words = estimateWordTimings(
      [{ startSec: 0, text: "one two" }, { startSec: 0, text: "three four" }, { startSec: 6, text: "next" }],
      { startSec: 0, endSec: 10, durationSec: 10 },
    );
    const a = words.filter((w) => w.cue === 0);
    const b = words.filter((w) => w.cue === 1);
    assert.ok(a[a.length - 1].end <= b[0].start + 0.2);
    assert.ok(b[b.length - 1].end <= 6.01);
  });

  it("lengthens a word shorter than 0.08 s and pushes its neighbours", () => {
    const words = estimateWordTimings([{ startSec: 0, text: "a a a a a a a a a a a a a a a a a a a a" }], { startSec: 0, endSec: 1.5, durationSec: 1.5 });
    for (const w of words) assert.ok(w.end - w.start >= 0.0799);
  });

  it("returns nothing for no cues", () => {
    assert.deepEqual(estimateWordTimings([], { startSec: 0, endSec: 10 }), []);
    assert.deepEqual(estimateWordTimings([{ startSec: 0, text: "   " }], { startSec: 0, endSec: 10 }), []);
  });
});

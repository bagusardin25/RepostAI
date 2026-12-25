import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { autoKeywords, STOP_WORDS } from "./keywords.js";

const w = (...texts) => texts.map((text) => ({ text }));

describe("emphasis keywords", () => {
  it("ships an English and Indonesian stop list of roughly 150 words", () => {
    assert.ok(STOP_WORDS.size >= 120 && STOP_WORDS.size <= 260);
    assert.ok(STOP_WORDS.has("because"));
    assert.ok(STOP_WORDS.has("karena"));
  });

  it("picks a word with a digit as strong", () => {
    assert.deepEqual(autoKeywords(w("keep", "it", "under", "20", "seconds"), 1), [{ index: 3, level: "strong" }]);
  });

  it("otherwise picks the longest letters-only word of six or more characters", () => {
    assert.deepEqual(autoKeywords(w("the", "sentence", "makes", "sense"), 1), [{ index: 1, level: "keyword" }]);
  });

  it("skips stop words and short words", () => {
    assert.deepEqual(autoKeywords(w("because", "about", "never"), 1), []);
  });

  it("strips punctuation before judging a word", () => {
    assert.deepEqual(autoKeywords(w("wow,", "amazing!"), 1), [{ index: 1, level: "keyword" }]);
  });

  it("returns up to the maximum, digits first, in cue order", () => {
    const picks = autoKeywords(w("only", "3", "powerful", "frameworks", "matter"), 2);
    assert.deepEqual(picks, [{ index: 1, level: "strong" }, { index: 3, level: "keyword" }]);
  });

  it("returns nothing when the maximum is zero", () => {
    assert.deepEqual(autoKeywords(w("amazing", "123"), 0), []);
  });

  it("breaks length ties by position", () => {
    assert.deepEqual(autoKeywords(w("planet", "market"), 1), [{ index: 0, level: "keyword" }]);
  });
});

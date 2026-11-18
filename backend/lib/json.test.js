import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractJsonObject } from "./json.js";

describe("extractJsonObject", () => {
  it("reads a JSON object wrapped in markup (the case that moved from mind-text.test.js)", () => {
    assert.deepEqual(extractJsonObject('<p>{"clips":[{"platform":"x"}]}</p>'), { clips: [{ platform: "x" }] });
  });

  it("reads a plain object", () => {
    assert.deepEqual(extractJsonObject('{"a":1}'), { a: 1 });
  });

  it("reads an object inside a fenced block with chatter around it", () => {
    const text = 'Sure, here you go:\n```json\n{"clips":[{"platform":"tiktok"}]}\n```\nAnything else?';
    assert.deepEqual(extractJsonObject(text), { clips: [{ platform: "tiktok" }] });
  });

  it("reads an object after plain words", () => {
    assert.deepEqual(extractJsonObject('Here: {"reminder":"r","nextMove":"n"} done'), { reminder: "r", nextMove: "n" });
  });

  it("throws a plain error when there is no object", () => {
    assert.throws(() => extractJsonObject("no json here"), /did not contain a JSON object/);
    assert.throws(() => extractJsonObject("[1, 2, 3]"), /did not contain a JSON object/);
  });

  it("throws on JSON that is cut off", () => {
    assert.throws(() => extractJsonObject('{"clips": [1, }'), SyntaxError);
  });
});

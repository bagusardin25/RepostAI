import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MindNoClipsError, fallbackNote, looksLikeCreditRefusal, minCognition } from "./minds.js";

describe("looksLikeCreditRefusal", () => {
  // Replies the production Mind sent in October and November 2026 instead of clips.
  const refusals = [
    "Your \"Why Mentoring Matters at NASA\" request just came through - and I'd rather be straight with you than go quiet on it: I've run out of cognition credits, so I can't build the package right now.",
    "New source spotted - and I want to be straight with you again: my cognition credits are at zero, so I can't build that package right now.",
    "Hi - separate from the RepostAI queue, a quick operational note from me. My cognition credits are running low: the runway meter shows about 10 cycles left.",
  ];

  for (const text of refusals) {
    it(`spots: ${text.slice(0, 60)}…`, () => {
      assert.equal(looksLikeCreditRefusal(text), true);
    });
  }

  it("leaves ordinary replies alone", () => {
    assert.equal(looksLikeCreditRefusal("Saved - future TikTok packages follow your edit cutting the hook from 14 words to 7."), false);
    assert.equal(looksLikeCreditRefusal('{"reminder":"Opened on the point","nextMove":"Review the three clips"}'), false);
    assert.equal(looksLikeCreditRefusal("This clip is out of order with the rest."), false);
    assert.equal(looksLikeCreditRefusal(""), false);
  });
});

describe("fallbackNote", () => {
  it("keeps a Mind reason as written", () => {
    const note = fallbackNote(new MindNoClipsError("The Mind replied that it was out of cognition credits."));
    assert.equal(note, "The Mind replied that it was out of cognition credits.");
  });

  it("names any other error as a failure to reach the Mind", () => {
    assert.equal(fallbackNote(new Error("fetch failed")), "Could not reach the Mind: fetch failed");
    assert.ok(fallbackNote(new Error("x".repeat(500))).length <= 240);
  });
});

describe("minCognition", () => {
  it("reads a non-negative number and defaults to 1", () => {
    assert.equal(minCognition("5"), 5);
    assert.equal(minCognition("0"), 0);
    assert.equal(minCognition(undefined), 1);
    assert.equal(minCognition(""), 1);
    assert.equal(minCognition("-3"), 1);
    assert.equal(minCognition("lots"), 1);
  });
});

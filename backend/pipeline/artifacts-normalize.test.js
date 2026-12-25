import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fallbackArtifacts, mergeArtifacts, normalizeArtifacts } from "./artifacts.js";
import { FIXTURE_TRANSCRIPT } from "./fixture.js";

describe("normalizeArtifacts", () => {
  it("accepts the drafts nested under an artifacts key", () => {
    const artifacts = normalizeArtifacts({ artifacts: { xThread: { tweets: ["Nested tweet."] } } }, FIXTURE_TRANSCRIPT);
    assert.equal(artifacts.xThread.tweets[0], "Nested tweet.");
  });

  it("trims tweets to 280 characters, lines to 160, slide bodies to 320 and LinkedIn to 3000", () => {
    const artifacts = normalizeArtifacts(
      {
        tiktokScript: { lines: ["l".repeat(400)], onScreenText: "o", cta: "c" },
        instagramCarousel: { slides: [{ title: "t", body: "b".repeat(900) }] },
        xThread: { tweets: ["x".repeat(500)] },
        linkedinPost: { text: "p".repeat(5000) },
      },
      FIXTURE_TRANSCRIPT,
    );
    assert.equal(artifacts.tiktokScript.lines[0].length, 160);
    assert.equal(artifacts.instagramCarousel.slides[0].body.length, 320);
    assert.equal(artifacts.xThread.tweets[0].length, 280);
    assert.equal(artifacts.linkedinPost.text.length, 3000);
  });

  it("returns the fallback for something that is not an object, and never throws", () => {
    assert.deepEqual(normalizeArtifacts(null, FIXTURE_TRANSCRIPT), fallbackArtifacts(FIXTURE_TRANSCRIPT));
    assert.deepEqual(normalizeArtifacts("text", FIXTURE_TRANSCRIPT), fallbackArtifacts(FIXTURE_TRANSCRIPT));
    assert.ok(normalizeArtifacts({ tiktokScript: 5, xThread: null }, FIXTURE_TRANSCRIPT).xThread.tweets.length > 0);
  });
});

describe("mergeArtifacts", () => {
  it("keeps what was parsed and takes only the empty pieces from the fallback", () => {
    const fallback = fallbackArtifacts(FIXTURE_TRANSCRIPT);
    const parsed = {
      tiktokScript: { lines: ["Only line"], onScreenText: "", cta: "Follow." },
      instagramCarousel: { slides: [] },
      xThread: { tweets: [] },
      linkedinPost: { text: "Own post" },
    };
    const merged = mergeArtifacts(parsed, fallback);
    assert.deepEqual(merged.tiktokScript, { lines: ["Only line"], onScreenText: fallback.tiktokScript.onScreenText, cta: "Follow." });
    assert.deepEqual(merged.instagramCarousel, fallback.instagramCarousel);
    assert.deepEqual(merged.xThread, fallback.xThread);
    assert.equal(merged.linkedinPost.text, "Own post");
  });
});

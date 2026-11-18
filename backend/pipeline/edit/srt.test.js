import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildSrt, srtTime } from "./srt.js";
import { handEdl } from "./testkit.js";

describe("SubRip", () => {
  it("formats times as HH:MM:SS,mmm", () => {
    assert.equal(srtTime(0), "00:00:00,000");
    assert.equal(srtTime(1.5), "00:00:01,500");
    assert.equal(srtTime(61.0004), "00:01:01,000");
    assert.equal(srtTime(3725.0625), "01:02:05,063");
  });

  it("numbers cues from 1 and writes the original spoken text", () => {
    assert.equal(
      buildSrt(handEdl()),
      "1\n00:00:00,500 --> 00:00:01,600\nthis is great\n\n2\n00:00:02,500 --> 00:00:03,500\nKeep it under 20\n",
    );
  });

  it("returns null when there are no cues", () => {
    const edl = handEdl();
    edl.subtitles.cues = [];
    assert.equal(buildSrt(edl), null);
  });
});

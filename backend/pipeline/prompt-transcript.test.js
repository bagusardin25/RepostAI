import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mergeCues, promptTranscript } from "./prompt-transcript.js";
import { parseTranscriptCues } from "./recipes.js";

function clock(sec) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(Math.floor(sec / 3600))}:${pad(Math.floor((sec % 3600) / 60))}:${pad(sec % 60)}`;
}

/** A caption track like YouTube's auto-captions: one short cue every 3 seconds. */
function captions(durationSec, words = "we talk about the next idea here") {
  const lines = [];
  for (let sec = 0; sec < durationSec; sec += 3) lines.push(`[${clock(sec)}] ${words} ${sec}`);
  return lines.join("\n");
}

describe("mergeCues", () => {
  it("joins short cues into blocks that keep the first cue's time", () => {
    const blocks = mergeCues([
      { startSec: 0, text: "one" },
      { startSec: 3, text: "two" },
      { startSec: 9, text: "three" },
      { startSec: 12, text: "four" },
    ]);
    assert.deepEqual(blocks, [
      { startSec: 0, text: "one two three" },
      { startSec: 12, text: "four" },
    ]);
  });
});

describe("promptTranscript", () => {
  it("sends a transcript within budget unchanged", () => {
    const transcript = captions(120);
    assert.deepEqual(promptTranscript(transcript), { text: transcript, excerpted: false });
  });

  it("joins cues when that alone fits the budget", () => {
    const transcript = captions(900);
    assert.ok(transcript.length > 12_000);
    const { text, excerpted } = promptTranscript(transcript);
    assert.equal(excerpted, false);
    assert.ok(text.length <= 12_000);
    const cues = parseTranscriptCues(text);
    assert.equal(cues[0].startSec, 0);
    assert.ok(cues.at(-1).startSec >= 880, "the end of the video is still there");
  });

  it("covers the whole of a long video within budget", () => {
    const transcript = captions(90 * 60);
    const { text, excerpted } = promptTranscript(transcript);
    assert.equal(excerpted, true);
    assert.ok(text.length <= 12_000, `prompt transcript is ${text.length} characters`);

    const starts = parseTranscriptCues(text).map((cue) => cue.startSec);
    const sixth = (90 * 60) / 6;
    for (let section = 0; section < 6; section += 1) {
      assert.ok(
        starts.some((sec) => sec >= section * sixth && sec < (section + 1) * sixth),
        `section ${section + 1} of 6 has an excerpt`,
      );
    }
    // Each excerpt is long enough for a clip: at least two minutes of speech.
    const firstGap = starts.findIndex((sec, i) => i > 0 && sec - starts[i - 1] > 60);
    assert.ok(starts[firstGap - 1] - starts[0] >= 120, "the first excerpt runs at least two minutes");
    assert.match(text, /not shown/);
  });

  it("only shows timestamps the transcript has", () => {
    const transcript = captions(60 * 60);
    const original = new Set(parseTranscriptCues(transcript).map((cue) => cue.startSec));
    for (const cue of parseTranscriptCues(promptTranscript(transcript).text)) {
      assert.ok(original.has(cue.startSec), `${cue.startSec}s is in the original transcript`);
    }
  });

  it("cuts a transcript without timestamps to the budget", () => {
    const { text, excerpted } = promptTranscript("word ".repeat(5000));
    assert.equal(excerpted, true);
    assert.equal(text.length, 12_000);
  });
});

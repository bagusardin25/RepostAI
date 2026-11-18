import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseSilenceLog, parseVolume, pickDetectors } from "./analyze.js";
import { fixture } from "./testkit.js";

const near = (a, b, tol = 0.06) => Math.abs(a - b) <= tol;

describe("silencedetect parsing from captured ffmpeg output", () => {
  it("separates dead air and pauses by instance name on ffmpeg 8.1", () => {
    const instances = parseSilenceLog(fixture("analyze-8.1.txt"));
    assert.equal(instances.length, 2);
    const { silences, pauses } = pickDetectors(instances);
    assert.equal(silences.length, 2);
    assert.ok(near(silences[0].start, 4.01) && near(silences[0].end, 5.205));
    assert.ok(near(silences[1].start, 8.0) && near(silences[1].end, 8.917));
    assert.equal(pauses.length, 2);
    assert.ok(pauses[0].start <= silences[0].start + 0.01);
  });

  it("separates them by address on ffmpeg 6.1, which prints the bare filter name", () => {
    const instances = parseSilenceLog(fixture("analyze-6.1.txt"));
    assert.equal(instances.length, 2);
    assert.ok(instances.every((i) => i.name === "silencedetect"));
    const { silences, pauses } = pickDetectors(instances);
    assert.equal(silences.length, 2);
    assert.equal(pauses.length, 2);
    assert.ok(near(silences[0].end, 5.205));
  });

  it("adds the window offset to every time", () => {
    const text = "[silencedetect@dead @ 0000] silence_start: 1.5\n[silencedetect@dead @ 0000] silence_end: 2.5 | silence_duration: 1\n";
    const [inst] = parseSilenceLog(text, { offsetSec: 10 });
    assert.deepEqual(inst.intervals, [{ start: 11.5, end: 12.5 }]);
  });

  it("ends a silence that never closes at the window end", () => {
    const text = "[silencedetect@dead @ 0000] silence_start: 3.2\n";
    const [inst] = parseSilenceLog(text, { offsetSec: 0, endSec: 5 });
    assert.deepEqual(inst.intervals, [{ start: 3.2, end: 5 }]);
  });

  it("reads Parsed_silencedetect_N names from older graphs", () => {
    const text =
      "[Parsed_silencedetect_2 @ 0x1] silence_start: 1\n[Parsed_silencedetect_2 @ 0x1] silence_end: 2 | silence_duration: 1\n" +
      "[Parsed_silencedetect_3 @ 0x2] silence_start: 0.5\n[Parsed_silencedetect_3 @ 0x2] silence_end: 2.2 | silence_duration: 1.7\n";
    const { silences, pauses } = pickDetectors(parseSilenceLog(text));
    assert.deepEqual(silences, [{ start: 1, end: 2 }]);
    assert.deepEqual(pauses, [{ start: 0.5, end: 2.2 }]);
  });

  it("copes with progress text glued to a log line by carriage returns", () => {
    const text = "size=       0kB time=00:00:00.00 bitrate=N/A    [silencedetect @ 00AB] silence_start: 4.01067\r[silencedetect @ 00AB] silence_end: 5 | silence_duration: 1\n";
    const [inst] = parseSilenceLog(text);
    assert.equal(inst.intervals.length, 1);
  });

  it("a single detector doubles as both lists", () => {
    const text = "[silencedetect @ 00AB] silence_start: 1\n[silencedetect @ 00AB] silence_end: 2 | silence_duration: 1\n";
    const { silences, pauses } = pickDetectors(parseSilenceLog(text));
    assert.deepEqual(silences, pauses);
  });

  it("no output means no silences", () => {
    assert.deepEqual(pickDetectors(parseSilenceLog("")), { silences: [], pauses: [] });
  });
});

describe("volumedetect parsing", () => {
  it("reads mean and max volume", () => {
    assert.deepEqual(parseVolume(fixture("analyze-8.1.txt")), { meanVolumeDb: -27.9, maxVolumeDb: -19.5 });
  });

  it("reads -inf and missing values", () => {
    assert.equal(parseVolume("mean_volume: -inf dB\nmax_volume: -inf dB").meanVolumeDb, -Infinity);
    assert.deepEqual(parseVolume("nothing"), { meanVolumeDb: null, maxVolumeDb: null });
  });
});

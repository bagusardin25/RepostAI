import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ffmpegAvailable } from "../ffmpeg.js";
import { baseArgs, ffmpegThreads, graphFlag, runFfmpegIn } from "./run.js";

describe("graph flag by ffmpeg major version", () => {
  it("uses -/filter_complex from 7 and -filter_complex_script before", () => {
    assert.deepEqual(graphFlag({ major: 8 }, "v.txt"), ["-/filter_complex", "v.txt"]);
    assert.deepEqual(graphFlag({ major: 7 }, "v.txt"), ["-/filter_complex", "v.txt"]);
    assert.deepEqual(graphFlag({ major: 6 }, "v.txt"), ["-filter_complex_script", "v.txt"]);
    assert.deepEqual(graphFlag({ major: 5 }, "a.txt"), ["-filter_complex_script", "a.txt"]);
    assert.deepEqual(graphFlag(null, "a.txt"), ["-filter_complex_script", "a.txt"]);
  });

  it("starts every run with the standard flags and the thread cap", () => {
    const args = baseArgs();
    assert.deepEqual(args.slice(0, 3), ["-hide_banner", "-nostdin", "-y"]);
    assert.equal(args[3], "-filter_threads");
    assert.equal(args[4], ffmpegThreads());
  });

  it("reads FFMPEG_THREADS and ignores nonsense", () => {
    const before = process.env.FFMPEG_THREADS;
    process.env.FFMPEG_THREADS = "3";
    assert.equal(ffmpegThreads(), "3");
    process.env.FFMPEG_THREADS = "abc";
    assert.equal(ffmpegThreads(), "2");
    if (before === undefined) delete process.env.FFMPEG_THREADS;
    else process.env.FFMPEG_THREADS = before;
  });
});

describe("runFfmpegIn", { skip: !ffmpegAvailable() && "ffmpeg not available" }, () => {
  it("runs in the given folder so graphs can name files relatively", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-run-"));
    try {
      await runFfmpegIn(dir, ["-f", "lavfi", "-i", "color=c=red:s=64x64:d=0.2:r=10", "-frames:v", "1", "red.png"]);
      assert.ok(fs.existsSync(path.join(dir, "red.png")));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("throws with the tail of stderr when ffmpeg fails", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-run-"));
    try {
      await assert.rejects(runFfmpegIn(dir, ["-i", "missing-file.mp4", "-f", "null", "-"]), (error) => {
        assert.match(error.message, /ffmpeg failed/);
        assert.match(error.stderr, /missing-file/);
        return true;
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns stderr instead of throwing with allowFail", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-run-"));
    try {
      const out = await runFfmpegIn(dir, ["-i", "missing-file.mp4"], { allowFail: true, plain: true });
      assert.match(out.stderr, /No such file|Error opening|Invalid data/i);
      assert.notEqual(out.code, 0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

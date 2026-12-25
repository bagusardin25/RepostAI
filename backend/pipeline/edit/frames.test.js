import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-frames-"));
process.env.DATA_DIR = path.join(root, "data");

const { extractFrames, frameArgs, frameSize } = await import("./frames.js");
const { ffmpegCapabilities, parseProbe } = await import("./probe.js");
const { runFfmpegIn } = await import("./run.js");
const { makeTestSource } = await import("./testkit.js");

const caps = await ffmpegCapabilities();
const skip = (!caps.path && "ffmpeg not available") || false;

async function imageSize(file) {
  const { stderr } = await runFfmpegIn(path.dirname(file), ["-i", file], { allowFail: true, plain: true });
  const info = parseProbe(stderr);
  return { width: info.width, height: info.height };
}

describe("frame sizes and arguments", () => {
  it("scales the longest side to the target and keeps both sides even", () => {
    assert.deepEqual(frameSize(1280, 720, 512), { width: 512, height: 288 });
    assert.deepEqual(frameSize(1280, 720, 640), { width: 640, height: 360 });
    assert.deepEqual(frameSize(1080, 1920, 512), { width: 288, height: 512 });
    assert.deepEqual(frameSize(1001, 563, 512), { width: 512, height: 288 });
  });

  it("builds one input-seeking run per frame with a single JPEG output", () => {
    assert.deepEqual(frameArgs({ sourcePath: "s.mp4", t: 1.23456, size: { width: 512, height: 288 }, grid: false, outName: "f.jpg" }), [
      "-ss", "1.235", "-i", "s.mp4", "-frames:v", "1", "-vf", "scale=512:288:flags=bicubic", "-q:v", "5", "f.jpg",
    ]);
  });

  it("adds the quarter grid when asked", () => {
    const args = frameArgs({ sourcePath: "s.mp4", t: 0, size: { width: 640, height: 360 }, grid: true, outName: "f.jpg" });
    assert.equal(args[7], "scale=640:360:flags=bicubic,drawgrid=w=iw/4:h=ih/4:t=1:c=white@0.35");
  });
});

describe("extractFrames", { skip }, () => {
  let source;
  before(async () => {
    source = await makeTestSource(root);
  });
  after(() => fs.rmSync(root, { recursive: true, force: true }));

  it("extracts one labelled JPEG per time at the requested size", async () => {
    const outDir = path.join(root, "plan-frames");
    const frames = await extractFrames(source, [1, 5, 9.5], { longSide: 512, outDir, labelPrefix: "overview" });
    assert.equal(frames.length, 3);
    assert.deepEqual(frames.map((f) => f.t), [1, 5, 9.5]);
    assert.deepEqual(frames.map((f) => path.basename(f.path)), ["overview-00.jpg", "overview-01.jpg", "overview-02.jpg"]);
    assert.equal(frames[0].label, "overview 1 at 1.0 s");
    for (const f of frames) {
      assert.deepEqual([f.width, f.height], [512, 288]);
      assert.deepEqual(await imageSize(f.path), { width: 512, height: 288 });
    }
  });

  it("draws the grid on edit frames", async () => {
    const outDir = path.join(root, "plan-grid");
    const plain = await extractFrames(source, [2], { longSide: 640, outDir: path.join(root, "plan-nogrid") });
    const grid = await extractFrames(source, [2], { longSide: 640, outDir, grid: true });
    assert.notEqual(fs.statSync(plain[0].path).size, fs.statSync(grid[0].path).size);
  });

  it("returns an empty list for no times and needs an output folder", async () => {
    assert.deepEqual(await extractFrames(source, [], { outDir: path.join(root, "plan-empty") }), []);
    await assert.rejects(extractFrames(source, [1], {}), /output folder/);
  });
});

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-board-"));
process.env.DATA_DIR = path.join(root, "data");
for (const key of ["DATABASE_URL", "SKILLS_DIR", "SOUNDS_DIR", "RENDER_TMP_DIR", "VIDEO_KIT_DIR"]) delete process.env[key];

const { boardAss, boardFilter, boardLayout, makeStoryboard, storyboardTimes } = await import("./storyboard.js");
const { ffmpegCapabilities, parseProbe, resetCapabilitiesForTests } = await import("./probe.js");
const { renderClip } = await import("./render.js");
const { runFfmpegIn } = await import("./run.js");
const { handEdl, makeTestSource } = await import("./testkit.js");

resetCapabilitiesForTests(null);
const caps = await ffmpegCapabilities();
const skip = (!caps.path && "ffmpeg not available") || false;

async function imageSize(file) {
  const { stderr } = await runFfmpegIn(path.dirname(file), ["-i", file], { allowFail: true, plain: true });
  const info = parseProbe(stderr);
  return { width: info.width, height: info.height };
}

const manySegments = (n) => {
  const segments = [];
  for (let i = 0; i < n; i += 1) segments.push({ id: `s${i + 1}`, srcStart: i * 2, srcEnd: i * 2 + 1, outStart: i, outEnd: i + 1, crop: { cx: 0.5, cy: 0.5, zoom: 1 }, panTo: null });
  return handEdl({ segments, zooms: [], transitions: [], durationSec: n });
};

describe("storyboard layout and labels", () => {
  it("picks the hook frame plus each segment's midpoint", () => {
    const tiles = storyboardTimes(handEdl());
    assert.deepEqual(tiles.map((t) => t.segment), ["s1", "s1", "s2", "s3"]);
    assert.deepEqual(tiles.map((t) => t.frame), [15, 30, 105, 180]);
    assert.deepEqual(tiles.map((t) => t.t), [0.5, 1, 3.5, 6]);
  });

  it("uses half the clip for the hook frame of a very short clip", () => {
    const tiles = storyboardTimes(manySegments(1));
    assert.equal(tiles[0].t, 0.5);
    const short = storyboardTimes(handEdl({ segments: [{ id: "s1", srcStart: 0, srcEnd: 0.6, outStart: 0, outEnd: 0.6, crop: { cx: 0.5, cy: 0.5, zoom: 1 }, panTo: null }], durationSec: 0.6 }));
    assert.equal(short[0].t, 0.3);
  });

  it("keeps the hook frame and subsamples the rest to 11 when there are more than 12 tiles", () => {
    const tiles = storyboardTimes(manySegments(30));
    assert.equal(tiles.length, 12);
    assert.equal(tiles[0].t, 0.5);
    assert.equal(tiles[1].segment, "s1");
    assert.equal(tiles[11].segment, "s30");
  });

  it("makes frame numbers unique by moving a collision one frame on", () => {
    const edl = handEdl({ segments: [{ id: "s1", srcStart: 0, srcEnd: 1, outStart: 0, outEnd: 1, crop: { cx: 0.5, cy: 0.5, zoom: 1 }, panTo: null }], durationSec: 1, zooms: [], transitions: [] });
    const tiles = storyboardTimes(edl);
    assert.equal(new Set(tiles.map((t) => t.frame)).size, tiles.length);
  });

  it("sizes the sheet: 4 columns at most, tiles 270x480, padding and margin 6", () => {
    assert.deepEqual(boardLayout(1), { cols: 1, rows: 1, width: 282, height: 492 });
    assert.deepEqual(boardLayout(4), { cols: 4, rows: 1, width: 1110, height: 492 });
    assert.deepEqual(boardLayout(5), { cols: 4, rows: 2, width: 1110, height: 978 });
    assert.deepEqual(boardLayout(12), { cols: 4, rows: 3, width: 1110, height: 1464 });
  });

  it("writes the tile filter with the exact select, tile and ass parts", () => {
    const tiles = [{ frame: 15 }, { frame: 30 }, { frame: 105 }];
    assert.equal(
      boardFilter(tiles, boardLayout(3)),
      "select='eq(n\\,15)+eq(n\\,30)+eq(n\\,105)',scale=270:480,tile=layout=3x1:nb_frames=3:padding=6:margin=6:color=0x1E1E1E,ass=filename=board.ass",
    );
  });

  it("labels each tile with an ASS event at its corner and never uses the text-drawing filter", () => {
    const tiles = [{ segment: "s1", t: 0.5, frame: 15 }, { segment: "s2", t: 61.25, frame: 1837 }];
    const text = boardAss(tiles, boardLayout(2));
    assert.ok(text.includes("PlayResX: 558\nPlayResY: 492"));
    assert.ok(text.includes("Style: Label,Arial,22,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,1,0,0,0,1"));
    assert.ok(text.includes("Dialogue: 0,0:00:00.00,9:00:00.00,Label,,0,0,0,,{\\pos(16,476)}s1 · 0:00.5"));
    assert.ok(text.includes("{\\pos(292,476)}s2 · 1:01.3"));
    assert.ok(!/draw[t]ext/i.test(text));
  });
});

describe("storyboard images", { skip }, () => {
  let source;
  const tmp = path.join(root, "tmp");
  before(async () => {
    fs.mkdirSync(tmp, { recursive: true });
    source = await makeTestSource(root);
  });
  after(() => {
    resetCapabilitiesForTests(null);
    fs.rmSync(root, { recursive: true, force: true });
  });

  const edl = () =>
    handEdl({
      window: { startSec: 1, endSec: 10 },
      segments: [
        { id: "s1", srcStart: 1, srcEnd: 3, outStart: 0, outEnd: 2, crop: { cx: 0.5, cy: 0.5, zoom: 1 }, panTo: null },
        { id: "s2", srcStart: 5.5, srcEnd: 7.5, outStart: 2, outEnd: 4, crop: { cx: 0.4, cy: 0.5, zoom: 1.2 }, panTo: null },
        { id: "s3", srcStart: 9, srcEnd: 10, outStart: 4, outEnd: 5, crop: { cx: 0.5, cy: 0.5, zoom: 1 }, panTo: null },
      ],
      zooms: [], transitions: [], durationSec: 5,
      audio: { ...handEdl().audio, sfx: [], music: null },
    });

  it("from the EDL before any render: a JPEG of the sheet size for four tiles", async () => {
    const out = path.join(root, "from-edl.jpg");
    const result = await makeStoryboard({ edl: edl(), videoPath: null, sourcePath: source, outPath: out, tmpDir: tmp });
    assert.equal(result.path, out);
    assert.deepEqual(result.tiles.map((t) => t.segment), ["s1", "s1", "s2", "s3"]);
    assert.deepEqual([result.width, result.height], [1110, 492]);
    assert.deepEqual(await imageSize(out), { width: 1110, height: 492 });
    assert.equal(fs.readFileSync(out).subarray(0, 2).toString("hex"), "ffd8");
  });

  it("from the rendered mp4: the same sheet", async () => {
    const outDir = path.join(root, "clips");
    const rendered = await renderClip({ edl: edl(), sourcePath: source, outDir, baseName: "b.v1" });
    const out = path.join(root, "from-mp4.jpg");
    const result = await makeStoryboard({ edl: edl(), videoPath: path.join(outDir, rendered.files.mp4), sourcePath: source, outPath: out, tmpDir: tmp });
    assert.deepEqual(await imageSize(out), { width: 1110, height: 492 });
    assert.equal(result.tiles.length, 4);
  });

  it("returns null when the tile filter is missing", async () => {
    const { allCaps } = await import("./testkit.js");
    resetCapabilitiesForTests(allCaps({ off: ["tile"] }));
    try {
      assert.equal(await makeStoryboard({ edl: edl(), videoPath: null, sourcePath: source, outPath: path.join(root, "x.jpg"), tmpDir: tmp }), null);
    } finally {
      resetCapabilitiesForTests(null);
    }
  });
});

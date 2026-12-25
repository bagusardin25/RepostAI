import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ffmpegAvailable } from "../ffmpeg.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-render-"));
process.env.DATA_DIR = path.join(root, "data");
for (const key of ["DATABASE_URL", "SKILLS_DIR", "SOUNDS_DIR", "RENDER_TMP_DIR", "VIDEO_KIT_DIR"]) delete process.env[key];

const { ffmpegCapabilities, probeMedia, resetCapabilitiesForTests } = await import("./probe.js");
const { analyzeWindow } = await import("./analyze.js");
const { renderClip } = await import("./render.js");
const { tmpRoot } = await import("./tmp.js");
const { handEdl, makeTestSource } = await import("./testkit.js");
const { runFfmpegIn } = await import("./run.js");

resetCapabilitiesForTests(null);
const caps = await ffmpegCapabilities();
const skip = (!caps.path && "ffmpeg not available") || false;
const outDir = path.join(root, "clips");
let source;

/** The §I.4 clip: 3 segments, a punch zoom, a fade transition, karaoke with two emphasised words, a box hook, a graded look. */
function clipEdl(over = {}) {
  const lut = path.join(root, "identity.cube");
  fs.writeFileSync(lut, "LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n");
  const edl = handEdl({
    window: { startSec: 1, endSec: 10 },
    segments: [
      { id: "s1", srcStart: 1, srcEnd: 3, outStart: 0, outEnd: 2, crop: { cx: 0.5, cy: 0.5, zoom: 1 }, panTo: null },
      { id: "s2", srcStart: 5.5, srcEnd: 7.5, outStart: 2, outEnd: 4, crop: { cx: 0.4, cy: 0.5, zoom: 1.2 }, panTo: null },
      { id: "s3", srcStart: 9, srcEnd: 10, outStart: 4, outEnd: 5, crop: { cx: 0.5, cy: 0.5, zoom: 1 }, panTo: null },
    ],
    zooms: [{ start: 2.4, end: 3.4, scale: 1.2, style: "punch", ease: 0.06, focus: { cx: 0.5, cy: 0.42 } }],
    transitions: [{ afterSegment: "s2", at: 4, type: "fade", durationSec: 0.2 }],
    durationSec: 5,
    hook: { ...handEdl().hook, end: 1.8 },
    grade: { preset: "punchy", lut: { skillId: "test", file: "assets/id.cube", path: lut, strength: 0.5 }, vignette: 0.15, grain: 3, sharpen: 0.5 },
    audio: {
      loudness: { i: -14, tp: -1, lra: 9 }, highpassHz: 90, compressor: true, denoise: false,
      sfx: [{ id: "sfx:whoosh", at: 1.0, gainDb: -16, origin: "plan" }],
      music: { id: "bed:pad", gainDb: -28, duckDb: 10, fadeInSec: 0.3, fadeOutSec: 0.5 },
    },
    ...over,
  });
  edl.subtitles.cues[1] = {
    ...edl.subtitles.cues[1], start: 2.5, end: 3.9,
    words: edl.subtitles.cues[1].words.map((w, i) => ({ ...w, start: 2.5 + i * 0.3, end: 2.5 + i * 0.3 + 0.3 })),
  };
  return edl;
}

const dirs = (parent) => (fs.existsSync(parent) ? fs.readdirSync(parent).filter((n) => /^(render|plan)-/.test(n)) : []);

describe("render engine on real ffmpeg", { skip }, () => {
  before(async () => {
    fs.mkdirSync(root, { recursive: true });
    source = await makeTestSource(root);
  });
  after(() => {
    resetCapabilitiesForTests(null);
  });

  it("analyzeWindow finds the two silences of the test source within 0.06 s", async () => {
    const a = await analyzeWindow(source, { startSec: 0, endSec: 12, silenceThresholdDb: -35, minSilenceSec: 0.6 });
    assert.equal(a.hasAudio, true);
    assert.equal(a.silences.length, 2);
    assert.ok(Math.abs(a.silences[0].start - 4.0) <= 0.06 && Math.abs(a.silences[0].end - 5.2) <= 0.06);
    assert.ok(Math.abs(a.silences[1].start - 8.0) <= 0.06 && Math.abs(a.silences[1].end - 8.9) <= 0.06);
    assert.ok(a.pauses.length >= 2);
  });

  it("analyzeWindow returns early for a source without sound", async () => {
    const mute = path.join(root, "mute.mp4");
    await runFfmpegIn(root, ["-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=1", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "mute.mp4"]);
    assert.deepEqual(await analyzeWindow(mute, { startSec: 0, endSec: 1, silenceThresholdDb: -35, minSilenceSec: 0.6 }), {
      hasAudio: false, silences: [], pauses: [], meanVolumeDb: null, maxVolumeDb: null,
    });
  });

  it("a full render makes the deliverables and meets the numbers of the spec", async () => {
    const edl = clipEdl();
    const progress = [];
    const result = await renderClip({ edl, sourcePath: source, outDir, baseName: "clip.v1", title: "Test", onProgress: (p) => progress.push(p.step) });
    assert.equal(result.ok, true);
    assert.equal(result.mode, "full");
    assert.deepEqual(result.notes, []);
    for (const key of ["mp4", "srt", "ass", "storyboard", "checks"]) {
      assert.ok(result.files[key], key);
      assert.ok(fs.existsSync(path.join(outDir, result.files[key])), key);
    }
    assert.equal(result.files.credits, null);
    assert.ok(!fs.existsSync(path.join(outDir, "clip.v1.credits.md")));
    assert.deepEqual(progress, ["render", "checks"]);

    const info = await probeMedia(path.join(outDir, result.files.mp4));
    assert.equal(info.width, 1080);
    assert.equal(info.height, 1920);
    assert.equal(info.fps, 30);
    assert.ok(Math.abs(info.durationSec - edl.durationSec) <= 0.1, `duration ${info.durationSec}`);
    assert.equal(info.hasAudio, true);

    const byId = Object.fromEntries(result.checks.checks.map((c) => [c.id, c]));
    assert.notEqual(result.checks.status, "fail", JSON.stringify(result.checks.checks.filter((c) => c.status === "fail")));
    assert.equal(byId["verify.frames"].status, "pass");
    assert.equal(byId["verify.size"].status, "pass");
    assert.equal(byId["subtitles.burned"].status, "pass");
    assert.equal(byId["render.mode"].status, "pass");
    assert.ok(Math.abs(byId["audio.loudness"].value - -14) <= 1.0, `loudness ${byId["audio.loudness"].value}`);
    assert.equal(byId["videokit.check"].status, "skipped");
    assert.equal(result.checks.renderMode, "full");

    const saved = JSON.parse(fs.readFileSync(path.join(outDir, result.files.checks), "utf8"));
    assert.deepEqual(saved, result.checks);
    assert.equal(saved.rev, 1);
    assert.ok(fs.readFileSync(path.join(outDir, result.files.srt), "utf8").startsWith("1\n00:00:00,500"));
    assert.ok(fs.readFileSync(path.join(outDir, result.files.ass), "utf8").includes("[Events]"));
    assert.deepEqual(result.storyboardTiles.map((t) => t.segment), ["s1", "s1", "s2", "s3"]);
    assert.deepEqual(dirs(tmpRoot()), []);
  });

  it("safe mode makes a playable clip with no zooms or colour effects and says so", async () => {
    const result = await renderClip({ edl: clipEdl(), sourcePath: source, outDir, baseName: "safe.v1", mode: "safe" });
    assert.equal(result.mode, "safe");
    assert.equal(result.checks.renderMode, "safe");
    assert.equal(result.checks.checks.find((c) => c.id === "render.mode").status, "warn");
    const info = await probeMedia(path.join(outDir, result.files.mp4));
    assert.equal(info.width, 1080);
    assert.ok(Math.abs(info.durationSec - 5) <= 0.1);
    assert.ok(result.files.ass);
    assert.deepEqual(dirs(tmpRoot()), []);
  });

  it("plain mode makes one centre crop of the window with no burned text but keeps the .srt", async () => {
    const edl = clipEdl();
    const result = await renderClip({ edl, sourcePath: source, outDir, baseName: "plain.v1", mode: "plain" });
    assert.equal(result.mode, "plain");
    assert.equal(result.files.ass, null);
    assert.ok(result.files.srt);
    const info = await probeMedia(path.join(outDir, result.files.mp4));
    assert.equal(info.width, 1080);
    assert.equal(info.height, 1920);
    assert.ok(Math.abs(info.durationSec - 9) <= 0.1, `plain duration ${info.durationSec}`);
    const burned = result.checks.checks.find((c) => c.id === "subtitles.burned");
    assert.equal(burned.status, "warn");
    assert.equal(result.checks.checks.find((c) => c.id === "render.mode").status, "warn");
    assert.deepEqual(dirs(tmpRoot()), []);
  });

  it("a missing source throws and leaves no temp folder and no files", async () => {
    const strictOut = path.join(root, "strict-out");
    await assert.rejects(renderClip({ edl: clipEdl(), sourcePath: path.join(root, "nope.mp4"), outDir: strictOut, baseName: "x.v1" }), /Source video not found/);
    assert.deepEqual(dirs(tmpRoot()), []);
    assert.equal(fs.existsSync(strictOut) ? fs.readdirSync(strictOut).length : 0, 0);
  });

  it("a render that fails in every mode throws the first error and leaves nothing behind", async () => {
    const broken = path.join(root, "broken.mp4");
    fs.writeFileSync(broken, "this is not a video");
    const strictOut = path.join(root, "broken-out");
    await assert.rejects(renderClip({ edl: clipEdl(), sourcePath: broken, outDir: strictOut, baseName: "b.v1" }), /ffmpeg failed/);
    assert.deepEqual(dirs(tmpRoot()), []);
    assert.equal(fs.existsSync(strictOut) ? fs.readdirSync(strictOut).length : 0, 0);
  });

  it("a library sound that needs attribution writes a credits file with the credit", async () => {
    const lib = path.join(root, "soundlib");
    fs.mkdirSync(lib, { recursive: true });
    await runFfmpegIn(lib, ["-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000:duration=1", "-c:a", "pcm_s16le", "chime.wav"]);
    fs.writeFileSync(
      path.join(lib, "sounds.json"),
      JSON.stringify({ sounds: [{ id: "chime", file: "chime.wav", what: "A chime", licence: "CC BY 4.0", attribution_required: true, author: "Someone", source: "https://example.org/chime", credit: "Chime by Someone, CC BY 4.0" }] }),
    );
    process.env.SOUNDS_DIR = lib;
    try {
      const edl = clipEdl();
      edl.audio.sfx = [{ id: "lib:chime", at: 1.2, gainDb: -12, origin: "plan" }, { id: "sfx:whoosh", at: 3, gainDb: -16, origin: "plan" }];
      const result = await renderClip({ edl, sourcePath: source, outDir, baseName: "credit.v1", title: "Credits test" });
      assert.equal(result.files.credits, "credit.v1.credits.md");
      const text = fs.readFileSync(path.join(outDir, result.files.credits), "utf8");
      assert.ok(text.includes("## Attribution\n- Chime by Someone, CC BY 4.0\n"));
      assert.ok(text.includes("| lib:chime | A chime | CC BY 4.0 | Someone | https://example.org/chime | 1.20 s |"));
      assert.ok(text.includes("| sfx:whoosh |"));
      assert.ok(text.includes('Clip: TikTok clip of "Credits test" (credit.v1.mp4)'));
    } finally {
      delete process.env.SOUNDS_DIR;
    }
  });

  it("an unknown sound id is skipped with a note and the clip still renders", async () => {
    const edl = clipEdl();
    edl.audio.sfx = [{ id: "kit:missing", at: 1, gainDb: -12, origin: "plan" }];
    const result = await renderClip({ edl, sourcePath: source, outDir, baseName: "missing-sound.v1" });
    assert.equal(result.mode, "full");
    assert.match(result.notes.join("|"), /kit:missing is not available/);
  });

  it("a source with no sound gets a silent track and loudness is skipped", async () => {
    const mute = path.join(root, "mute2.mp4");
    await runFfmpegIn(root, ["-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:duration=4", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "mute2.mp4"]);
    const edl = handEdl({
      source: { width: 640, height: 360, fps: 30, durationSec: 4, hasAudio: false },
      window: { startSec: 0, endSec: 3 },
      segments: [{ id: "s1", srcStart: 0, srcEnd: 3, outStart: 0, outEnd: 3, crop: { cx: 0.5, cy: 0.5, zoom: 1 }, panTo: null }],
      zooms: [], transitions: [], durationSec: 3,
      subtitles: { ...handEdl().subtitles, enabled: false, cues: [] },
      hook: { ...handEdl().hook, enabled: false, lines: [] },
      audio: { loudness: { i: -14, tp: -1, lra: 9 }, highpassHz: 0, compressor: false, denoise: false, sfx: [], music: null },
      grade: { preset: "neutral", lut: null, vignette: 0, grain: 0, sharpen: 0 },
    });
    const result = await renderClip({ edl, sourcePath: mute, outDir, baseName: "mute.v1" });
    const byId = Object.fromEntries(result.checks.checks.map((c) => [c.id, c]));
    assert.equal(byId["verify.audio"].status, "pass");
    assert.equal(byId["audio.loudness"].status, "skipped");
    assert.notEqual(result.checks.status, "fail");
    assert.equal(byId["subtitles.burned"].status, "skipped");
  });

  it("leaves no render or plan folder in the temp root after the whole run", () => {
    assert.deepEqual(dirs(tmpRoot()), []);
  });
});

after(() => {
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    // Windows may hold a file for a moment
  }
});

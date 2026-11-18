import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expectedCuts, parseKitCheck, parseKitVerify, videoKitCheck, videoKitConfigured, videoKitScript, videoKitVerify } from "./videokit.js";
import { fixture, handEdl } from "./testkit.js";

describe("kit stdout parsing from captured samples", () => {
  it("check: ISSUES lines become issues and info lines become info", () => {
    const r = parseKitCheck(fixture("kit-check-issues.txt"));
    assert.equal(r.ok, false);
    assert.ok(r.issues.length >= 5);
    assert.match(r.issues[0], /^jump at 0\.20 s/);
    assert.deepEqual(r.info, ["scene cuts (expected jumps) at 4.07, 6.97 s", "audio mean -16.1 dB, max -5 dB"]);
  });

  it("check: OK: no issues", () => {
    const r = parseKitCheck(fixture("kit-check-ok.txt"));
    assert.deepEqual(r, { ok: true, issues: [], info: ["scene cuts (expected jumps) at 4.07, 6.97 s"] });
  });

  it("check: neither marker means it could not run, with the first stderr line", () => {
    const r = parseKitCheck("", fixture("kit-error.txt"));
    assert.equal(r.ok, null);
    assert.match(r.issues[0], /^video-kit check could not run: ERROR no video stream in /);
  });

  it("verify: a line equal to OK passes and the size line is kept", () => {
    const r = parseKitVerify(fixture("kit-verify-ok.txt"));
    assert.equal(r.ok, true);
    assert.match(r.line, /^v\.mp4: 1080x1920 yuv420p/);
  });

  it("verify: a FAIL line fails and becomes the issue", () => {
    const r = parseKitVerify(fixture("kit-verify-fail.txt"));
    assert.equal(r.ok, false);
    assert.deepEqual(r.issues, ["FAIL 306 frames, want 360; duration 10.2, want 12"]);
  });

  it("verify: no verdict means it could not run", () => {
    assert.equal(parseKitVerify("", "boom").ok, null);
  });
});

describe("expected cuts", () => {
  it("lists boundaries, zoom edges, transition edges and the hook end in output seconds", () => {
    const cuts = expectedCuts(handEdl());
    for (const t of [2, 5, 3, 4, 4.9, 5.1, 2.4]) assert.ok(cuts.includes(t), `${t} in ${cuts}`);
    assert.ok(cuts.every((t) => t > 0 && t <= 7));
  });

  it("adds the start and end of every caption cue and every word highlight", () => {
    const edl = handEdl();
    const times = [];
    for (const cue of edl.subtitles.cues) times.push(cue.start, cue.end, ...cue.words.map((word) => word.start));
    assert.ok(times.length > 0);
    const cuts = expectedCuts(edl);
    for (const t of times.filter((value) => value > 0 && value < edl.durationSec)) {
      assert.ok(cuts.includes(Math.round(t * 100) / 100), `${t} in ${cuts}`);
    }
  });

  it("counts the end of the clip when a zoom runs to it", () => {
    const edl = handEdl();
    edl.zooms = [{ start: edl.durationSec - 2, end: edl.durationSec, scale: 1.2, style: "punch", ease: 0.04, focus: { cx: 0.5, cy: 0.42 } }];
    assert.ok(expectedCuts(edl).includes(edl.durationSec));
  });

  it("leaves caption times out when subtitles are off", () => {
    const edl = handEdl();
    const withCaptions = expectedCuts(edl);
    edl.subtitles.enabled = false;
    assert.ok(expectedCuts(edl).length < withCaptions.length);
  });
});

describe("adapter against a stub kit", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-kit-"));
  const kit = path.join(root, "kit");
  const work = path.join(root, "work");
  const log = path.join(root, "calls.jsonl");
  const stub = (mode) => `
import fs from "node:fs";
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }) + "\\n");
const mode = ${JSON.stringify(mode)};
const cmd = process.argv[2];
if (cmd === "check") {
  if (mode === "ok") console.log("OK: no issues");
  else if (mode === "issues") console.log("ISSUES 2\\n  - jump at 1.00 s: one area changes\\n  - flicker at 2.00 s\\n  info: audio mean -16 dB");
  else { console.error("ERROR no video stream in x"); process.exit(1); }
} else if (cmd === "verify") {
  if (mode === "ok") console.log("x.mp4: 1080x1920 yuv420p/? 30 frames 1.000 s, aac, 1 MB\\nOK");
  else if (mode === "issues") console.log("x.mp4: 1080x1920 yuv420p/? 30 frames 1.000 s, aac, 1 MB\\nFAIL 30 frames, want 60");
  else { console.error("ERROR boom"); process.exit(1); }
}
`;
  const setMode = (mode) => fs.writeFileSync(path.join(kit, "build.mjs"), stub(mode));
  const calls = () => fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));

  before(() => {
    fs.mkdirSync(kit, { recursive: true });
    fs.mkdirSync(work, { recursive: true });
    process.env.VIDEO_KIT_DIR = kit;
  });
  after(() => {
    delete process.env.VIDEO_KIT_DIR;
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("is configured only when VIDEO_KIT_DIR holds a build.mjs", () => {
    fs.rmSync(path.join(kit, "build.mjs"), { force: true });
    assert.equal(videoKitConfigured(), false);
    setMode("ok");
    assert.equal(videoKitConfigured(), true);
    assert.equal(videoKitScript(), path.join(kit, "build.mjs"));
    const saved = process.env.VIDEO_KIT_DIR;
    delete process.env.VIDEO_KIT_DIR;
    assert.equal(videoKitConfigured(), false);
    process.env.VIDEO_KIT_DIR = saved;
  });

  it("runs check with --video, --root and --cuts, in the temp folder, and never --out", async () => {
    setMode("ok");
    const r = await videoKitCheck(path.join(work, "clip.mp4"), [2, 5.004, 2], { tmpDir: work });
    assert.deepEqual(r, { ok: true, issues: [], info: [] });
    const call = calls().pop();
    assert.deepEqual(call.args, ["check", "--video", path.resolve(work, "clip.mp4"), "--root", work, "--cuts", "2.00,5.00"]);
    assert.equal(fs.realpathSync(call.cwd), fs.realpathSync(work));
    assert.ok(!call.args.includes("--out"));
  });

  it("omits --cuts when there are none", async () => {
    setMode("ok");
    await videoKitCheck(path.join(work, "clip.mp4"), [], { tmpDir: work });
    assert.ok(!calls().pop().args.includes("--cuts"));
  });

  it("reports issues from a kit that finds some", async () => {
    setMode("issues");
    const r = await videoKitCheck(path.join(work, "clip.mp4"), [], { tmpDir: work });
    assert.equal(r.ok, false);
    assert.deepEqual(r.issues, ["jump at 1.00 s: one area changes", "flicker at 2.00 s"]);
    assert.deepEqual(r.info, ["audio mean -16 dB"]);
  });

  it("a kit that errors out is 'could not run', not a failure of the render", async () => {
    setMode("error");
    const r = await videoKitCheck(path.join(work, "clip.mp4"), [], { tmpDir: work });
    assert.equal(r.ok, null);
    assert.match(r.issues[0], /could not run: ERROR no video stream/);
  });

  it("runs verify with the exact size, fps, seconds, --audio and --root", async () => {
    setMode("ok");
    const r = await videoKitVerify(path.join(work, "clip.mp4"), { fps: 30, seconds: 10.2 }, { tmpDir: work });
    assert.equal(r.ok, true);
    const call = calls().pop();
    assert.deepEqual(call.args, ["verify", path.resolve(work, "clip.mp4"), "--size", "1080x1920", "--fps", "30", "--seconds", "10.2", "--audio", "--root", work]);
  });

  it("verify FAIL becomes an issue", async () => {
    setMode("issues");
    const r = await videoKitVerify(path.join(work, "clip.mp4"), { fps: 30, seconds: 2 }, { tmpDir: work });
    assert.equal(r.ok, false);
    assert.match(r.issues[0], /^FAIL 30 frames/);
  });

  it("only ever runs check and verify", () => {
    for (const call of calls()) assert.ok(["check", "verify"].includes(call.args[0]), call.args[0]);
  });
});

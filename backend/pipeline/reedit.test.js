import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-reedit-"));
process.env.DATA_DIR = dataDir;
for (const name of ["DATABASE_URL", "SKILLS_DIR", "SOUNDS_DIR", "RENDER_TMP_DIR", "VIDEO_KIT_DIR", "ANTHROPIC_API_KEY"]) delete process.env[name];

const { setClaudeClientForTests } = await import("./claude/client.js");
const { createFakeClaude } = await import("./claude/fake.js");
const { prepareReEdit, INSTRUCTIONS_NEED_CLAUDE } = await import("./reedit.js");
const { removeRevisionFiles, revisionFiles, edlCacheKey } = await import("./pack-edit.js");
const { ffmpegAvailable } = await import("./ffmpeg.js");
const { clipsDir } = await import("../lib/paths.js");

after(() => {
  setClaudeClientForTests(null);
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    // a leftover temp dir is harmless
  }
});

// A source video that exists on disk, so the checks that come after the request itself can pass.
const sourcePath = path.join(dataDir, "source.mp4");
fs.writeFileSync(sourcePath, "not really a video");

const clip = { id: "clip-1", jobId: "job-1", platform: "tiktok", skillId: "clean-default", renderStatus: "ready", renderRev: 1, edl: null };
const job = { id: "job-1", status: "ready", sandbox: false, sourceVideoPath: sourcePath };

describe("prepareReEdit", { skip: !ffmpegAvailable() && "ffmpeg not available" }, () => {
  it("accepts each field alone and resolves the skill and preset to use", async () => {
    for (const body of [{ skillId: "hype-reel" }, { hook: "A new title" }, { tweaks: { zoom: { enabled: false } } }, { replan: true }]) {
      const result = await prepareReEdit(clip, job, body);
      assert.equal(result.ok, true, JSON.stringify(body) + " " + JSON.stringify(result.body));
    }
    const result = await prepareReEdit(clip, job, { skillId: "hype-reel", tweaks: { zoom: { enabled: false } } });
    assert.equal(result.value.skill.id, "hype-reel");
    assert.equal(result.value.preset.zoom.enabled, false, "the tweak is applied");
    assert.equal(result.value.preset.zoom.scale, result.value.skill.preset.zoom.scale, "the rest of the preset stays");
    const kept = await prepareReEdit(clip, job, { hook: "x" });
    assert.equal(kept.value.skill.id, "clean-default", "the clip's own skill is used when none is named");
  });

  it("refuses an empty or malformed body with 400", async () => {
    for (const body of [null, [], {}, { skillId: 3 }, { tweaks: "x" }, { hook: "" }, { hook: "x".repeat(121) }, { instructions: "x".repeat(501) }, { replan: "yes" }]) {
      const result = await prepareReEdit(clip, job, body);
      assert.equal(result.ok, false, JSON.stringify(body));
      assert.equal(result.status, 400, JSON.stringify(body));
    }
  });

  it("needs Claude for free-text instructions", async () => {
    setClaudeClientForTests(null);
    const without = await prepareReEdit(clip, job, { instructions: "punchier" });
    assert.equal(without.status, 400);
    assert.equal(without.body.error, INSTRUCTIONS_NEED_CLAUDE);
    setClaudeClientForTests(createFakeClaude({}));
    assert.equal((await prepareReEdit(clip, job, { instructions: "punchier" })).ok, true);
    setClaudeClientForTests(null);
  });

  it("answers 409 for a pack that is still processing, a clip that is rendering, or a source that is gone", async () => {
    assert.equal((await prepareReEdit(clip, { ...job, status: "editing" }, { hook: "x" })).status, 409);
    assert.equal((await prepareReEdit({ ...clip, renderStatus: "rendering" }, job, { hook: "x" })).status, 409);
    assert.equal((await prepareReEdit(clip, { ...job, sourceVideoPath: path.join(dataDir, "gone.mp4") }, { hook: "x" })).status, 409);
    assert.equal((await prepareReEdit(clip, { ...job, status: "storyboard_review" }, { hook: "x" })).ok, true, "storyboard review may be re-edited");
  });

  it("answers 422 for an unknown skill and for tweaks that do not validate", async () => {
    const unknown = await prepareReEdit(clip, job, { skillId: "no-such-skill" });
    assert.equal(unknown.status, 422);
    assert.equal(unknown.body.error, "Unknown skill");
    const bad = await prepareReEdit(clip, job, { tweaks: { subtitles: { effect: "wobble" } } });
    assert.equal(bad.status, 422);
    assert.ok(bad.body.errors.length > 0);
    assert.match(bad.body.error, /^Tweaks are not valid/);
  });
});

describe("revision files", () => {
  it("lists the six deliverables of a revision, and the legacy file for revision 0", () => {
    assert.deepEqual(revisionFiles("c", 2), ["c.v2.mp4", "c.v2.srt", "c.v2.ass", "c.v2.storyboard.jpg", "c.v2.checks.json", "c.v2.credits.md"]);
    assert.ok(revisionFiles("c", 0).includes("c.mp4"));
  });

  it("deletes one revision and leaves the others (v1 never matches v10)", () => {
    fs.mkdirSync(clipsDir(), { recursive: true });
    const names = ["c.v1.mp4", "c.v1.srt", "c.v10.mp4", "c.v2.mp4", "other.v1.mp4"];
    for (const name of names) fs.writeFileSync(path.join(clipsDir(), name), "x");
    removeRevisionFiles("c", 1);
    assert.deepEqual(fs.readdirSync(clipsDir()).sort(), ["c.v10.mp4", "c.v2.mp4", "other.v1.mp4"]);
  });
});

describe("edlCacheKey", () => {
  it("ignores the clip id and who planned the edit, and nothing else", () => {
    const edl = { clipId: "a", planner: "claude", platform: "tiktok", durationSec: 10, zooms: [] };
    assert.equal(edlCacheKey(edl), edlCacheKey({ ...edl, clipId: "b", planner: "claude_saved" }));
    assert.notEqual(edlCacheKey(edl), edlCacheKey({ ...edl, durationSec: 11 }));
  });
});

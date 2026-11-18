import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-reeditflow-"));
process.env.DATA_DIR = dataDir;
for (const name of ["DATABASE_URL", "SKILLS_DIR", "SOUNDS_DIR", "RENDER_TMP_DIR", "VIDEO_KIT_DIR", "ANTHROPIC_API_KEY", "STORYBOARD_APPROVAL"]) delete process.env[name];

const { setClaudeClientForTests } = await import("../pipeline/claude/client.js");
const { createFakeClaude } = await import("../pipeline/claude/fake.js");
const { getClip, getDb, getJob, listClipEdits, listClipsForJob, updateClipRender, updateClipReview, updateJob } = await import("../db/client.js");
const { enqueueJob, processJob } = await import("../pipeline/process.js");
const { reEditRunning } = await import("../pipeline/reedit.js");
const { writeFixtureVideo, ffmpegAvailable } = await import("../pipeline/ffmpeg.js");
const { clipsDir } = await import("../lib/paths.js");
const { POST } = await import("./clip-reedit.js");

const skip = !ffmpegAvailable() && "ffmpeg not available";

after(async () => {
  setClaudeClientForTests(null);
  (await getDb()).close();
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    // Windows can keep the SQLite file locked briefly; a leftover temp dir is harmless.
  }
});

function post(id, body, raw = null) {
  const request = new Request(`http://localhost/api/clips/${id}/re-edit`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: raw ?? JSON.stringify(body),
  });
  return POST(request, { id });
}

async function idle(clipId) {
  const until = Date.now() + 240_000; // generous: other test files render at the same time
  while (reEditRunning(clipId) && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(reEditRunning(clipId), false, "the re-edit finished");
}

const files = (clipId) => fs.readdirSync(clipsDir()).filter((name) => name.startsWith(`${clipId}.`)).sort();

let jobId;
let tiktok;

describe("POST /api/clips/:id/re-edit", { skip }, () => {
  it("setup: a small pack made without Claude", async () => {
    const source = path.join(dataDir, "talk.mp4");
    await writeFixtureVideo(source, 12);
    const job = await enqueueJob({
      title: "A short talk",
      transcript: "[00:00:00] Hello there, this is a talk about editing videos quickly.\n[00:00:05] The second point is about cutting the dead air out.\n[00:00:10] The third point is about writing a hook that lands.\n[00:00:15] And the last point is about checking the result twice.",
      file: { buffer: fs.readFileSync(source), filename: "talk.mp4" },
    });
    jobId = job.id;
    await processJob(jobId);
    const done = await getJob(jobId);
    assert.equal(done.status, "ready", done.error ?? "");
    // no key: every moment is picked by rule and every clip edited by the default skill, and it says so
    assert.equal(done.analyzer, "fallback");
    assert.match(done.analyzerNote, /No Claude API key/);
    const clips = await listClipsForJob(jobId);
    assert.ok(clips.length >= 1);
    for (const clip of clips) {
      assert.equal(clip.planner, "fallback");
      assert.equal(clip.skillId, "clean-default");
      assert.equal(clip.renderStatus, "ready", clip.renderError ?? "");
      assert.equal(clip.edl.planner, "fallback");
      assert.notEqual(clip.checks.status, "fail");
      for (const suffix of [".mp4", ".srt", ".ass", ".storyboard.jpg", ".checks.json"]) {
        assert.ok(fs.existsSync(path.join(clipsDir(), `${clip.id}.v1${suffix}`)), `${clip.platform} has ${suffix}`);
      }
    }
    tiktok = clips.find((clip) => clip.platform === "tiktok") ?? clips[0];
    assert.equal(tiktok.renderStatus, "ready", tiktok.renderError ?? "");
    assert.equal(tiktok.renderRev, 1);
  });

  it("answers 404, 400 and 409 before doing any work", async () => {
    assert.equal((await post("missing", { hook: "x" })).status, 404);
    assert.equal((await post(tiktok.id, null, "{not json")).status, 400);
    const empty = await post(tiktok.id, {});
    assert.equal(empty.status, 400);
    assert.match((await empty.json()).error, /at least one/);
    const needsClaude = await post(tiktok.id, { instructions: "punchier" });
    assert.equal(needsClaude.status, 400);
    assert.equal((await needsClaude.json()).error, "Instructions need Claude. Set ANTHROPIC_API_KEY or use the controls.");
    assert.equal((await post(tiktok.id, { skillId: "nope" })).status, 422);

    await updateJob(jobId, { status: "editing" });
    assert.equal((await post(tiktok.id, { hook: "x" })).status, 409);
    await updateJob(jobId, { status: "ready" });
    assert.deepEqual(await listClipEdits({ limit: 10 }), [], "refused requests leave no edit row");
  });

  it("re-renders with a new skill and title card as the next revision, replaces the old files and resets the review", async () => {
    const before = files(tiktok.id);
    assert.ok(before.includes(`${tiktok.id}.v1.mp4`));
    await updateClipReview(tiktok.id, { status: "approved", editedCaption: "My own caption", editedHook: "My own hook" });

    const started = Date.now();
    const response = await post(tiktok.id, { skillId: "hype-reel", hook: "Fresh title" });
    assert.equal(response.status, 202);
    const body = await response.json();
    assert.equal(body.clip.renderStatus, "rendering");
    assert.equal(body.clip.renderRev, 1, "the revision only grows when the new render exists");

    // A second request while it renders is refused.
    assert.equal((await post(tiktok.id, { hook: "Again" })).status, 409);

    await idle(tiktok.id);
    const ms = Date.now() - started;
    const after = await getClip(tiktok.id);
    assert.equal(after.renderStatus, "ready", after.renderError ?? "");
    assert.equal(after.renderRev, 2);
    assert.equal(after.skillId, "hype-reel");
    assert.equal(after.titleCard, "Fresh title");
    assert.equal(after.edl.hook.text, "FRESH TITLE", "the hype-reel look uppercases the title card");
    assert.equal(path.basename(after.videoPath), `${tiktok.id}.v2.mp4`);
    // The acceptance is 40 s for a re-edit on an idle machine; the suite runs files in parallel, so the test allows 100 s.
    assert.ok(ms <= 100_000, `re-edit took ${ms} ms`);

    const now = files(tiktok.id);
    assert.ok(now.includes(`${tiktok.id}.v2.mp4`) && now.includes(`${tiktok.id}.v2.storyboard.jpg`) && now.includes(`${tiktok.id}.v2.checks.json`));
    assert.equal(now.some((name) => name.includes(".v1.")), false, "the previous revision is deleted after the new one exists");
    assert.notEqual(after.checks.status, "fail");

    assert.equal(after.status, "needs_review", "a re-edit sends the clip back to review");
    assert.equal(after.reviewedAt, null);
    assert.equal(after.editedCaption, "My own caption");
    assert.equal(after.editedHook, "My own hook", "what the creator edited is kept");

    const edits = await listClipEdits({ limit: 10 });
    assert.equal(edits.length, 1);
    assert.equal(edits[0].clipId, tiktok.id);
    assert.equal(edits[0].rev, 2);
    assert.equal(edits[0].platform, "tiktok");
    assert.deepEqual(edits[0].request, { skillId: "hype-reel", hook: "Fresh title" });
  });

  it("with Claude, sends the instructions and the previous plan along and keeps the plan it gets back", async () => {
    const fake = createFakeClaude({
      planEdits: () => ({
        clips: [
          {
            platform: "tiktok",
            removeWords: [],
            reframe: [{ segment: "s1", cx: 0.5, cy: 0.4, zoom: 1, panTo: null, subject: "the speaker" }],
            zooms: [{ fromWord: 1, toWord: 3, scale: 1.2, style: "punch" }],
            emphasis: [{ word: 2, level: "strong" }],
            transitions: [],
            sfx: [],
            titleCard: "Cut the dead air",
            gradePreset: null,
            notes: "Punchier as asked.",
          },
        ],
      }),
    });
    setClaudeClientForTests(fake);
    try {
      const response = await post(tiktok.id, { instructions: "punchier, switch to hype-reel" });
      assert.equal(response.status, 202);
      await idle(tiktok.id);
    } finally {
      setClaudeClientForTests(null);
    }
    assert.equal(fake.calls.length, 1);
    const text = JSON.stringify(fake.calls[0].messages);
    assert.match(text, /punchier, switch to hype-reel/);
    assert.match(text, /Previous plan|previous/i, "the previous plan rides along");
    const after = await getClip(tiktok.id);
    assert.equal(after.renderStatus, "ready", after.renderError ?? "");
    assert.equal(after.renderRev, 3);
    assert.equal(after.planner, "claude");
    assert.equal(after.edl.plan.notes, "Punchier as asked.");
    assert.ok(after.edl.zooms.length >= 1);
    assert.equal(files(tiktok.id).some((name) => name.includes(".v2.")), false);
  });

  it("keeps the previous revision playable when the new render cannot be made", async () => {
    const clip = await getClip(tiktok.id);
    // A window past the end of the source: the edit is empty, so nothing can be rendered.
    await updateClipRender(clip.id, { edl: { ...clip.edl, window: { startSec: 500, endSec: 510 } } });
    const response = await post(clip.id, { hook: "Never rendered" });
    assert.equal(response.status, 202);
    await idle(clip.id);
    const failed = await getClip(clip.id);
    assert.equal(failed.renderStatus, "failed");
    assert.ok(failed.renderError.length > 0);
    assert.equal(failed.renderRev, 3);
    assert.ok(fs.existsSync(failed.videoPath), "the revision that was playing is still there");
    assert.equal(path.basename(failed.videoPath), `${clip.id}.v3.mp4`);
  });

  it("in a pack waiting for storyboard approval, only the storyboard is made again", async () => {
    const clips = await listClipsForJob(jobId);
    const other = clips.find((clip) => clip.id !== tiktok.id) ?? tiktok;
    if (other.id === tiktok.id) await updateClipRender(other.id, { edl: { ...other.edl, window: { startSec: 2, endSec: 12 } }, renderStatus: "ready" });
    await updateJob(jobId, { status: "storyboard_review" });
    await updateClipRender(other.id, { renderStatus: "storyboard", renderRev: 0 });
    const response = await post(other.id, { skillId: "clean-default" });
    assert.equal(response.status, 202);
    assert.equal((await response.json()).clip.renderStatus, "storyboard", "approval mode shows storyboard, not rendering");
    await idle(other.id);
    const after = await getClip(other.id);
    assert.equal(after.renderStatus, "storyboard", after.renderError ?? "");
    assert.equal(after.renderRev, 0);
    assert.ok(fs.existsSync(path.join(clipsDir(), `${other.id}.v0.storyboard.jpg`)));
    assert.equal(after.skillId, "clean-default");
  });
});

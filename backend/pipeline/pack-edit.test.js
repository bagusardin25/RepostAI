import { after, afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-packedit-"));
process.env.DATA_DIR = dataDir;
for (const name of ["DATABASE_URL", "SKILLS_DIR", "SOUNDS_DIR", "RENDER_TMP_DIR", "VIDEO_KIT_DIR", "ANTHROPIC_API_KEY", "STORYBOARD_APPROVAL"]) {
  delete process.env[name];
}

const { setClaudeClientForTests } = await import("./claude/client.js");
const { createFakeClaude } = await import("./claude/fake.js");
const { DRAFTS, PACK_PLAN } = await import("./claude/test-fixtures.js");
const { getDb, getJob, listClipsForJob, updateClipRender } = await import("../db/client.js");
const { continueAfterStoryboard, enqueueJob, processJob } = await import("./process.js");
const { ffmpegCapabilities } = await import("./edit/probe.js");
const { validate } = await import("../lib/json-schema.js");
const { clipsDir, dataRoot } = await import("../lib/paths.js");
const { getProgress } = await import("./progress.js");

const caps = await ffmpegCapabilities();
const noFfmpeg = !caps.path && "ffmpeg not available";
const edlSchema = JSON.parse(fs.readFileSync(new URL("../schemas/edl.schema.json", import.meta.url), "utf8"));

after(async () => {
  setClaudeClientForTests(null);
  (await getDb()).close();
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    // Windows can keep the SQLite file locked briefly; a leftover temp dir is harmless.
  }
});

afterEach(() => setClaudeClientForTests(null));

/** The pack plan with short windows, so the render tests stay quick. */
const SHORT_PLAN = {
  ...PACK_PLAN,
  clips: PACK_PLAN.clips.map((clip, index) => ({ ...clip, startSec: [8, 24, 40][index], endSec: [17, 33, 49][index] })),
};

/** An edit plan for every platform that only names word 2-5 and the first segment, which every demo clip has. */
function editPlanReply() {
  return {
    clips: ["tiktok", "instagram", "x"].map((platform) => ({
      platform,
      removeWords: [],
      reframe: [{ segment: "s1", cx: 0.5, cy: 0.42, zoom: 1, panTo: null, subject: "the speaker" }],
      zooms: [{ fromWord: 2, toWord: 5, scale: 1.12, style: "punch" }],
      emphasis: [{ word: 3, level: "keyword" }],
      transitions: [],
      sfx: [],
      titleCard: "One source, three jobs",
      gradePreset: null,
      notes: "Punched in on the first line.",
    })),
  };
}

function fakeClaude(extra = {}) {
  let draftsStarted;
  const draftsSeen = new Promise((resolve) => {
    draftsStarted = resolve;
  });
  const fake = createFakeClaude({
    // planPack only answers once writeDrafts has started: a sequential pipeline would wait here and fail.
    planPack: async () => {
      await Promise.race([draftsSeen, new Promise((_, reject) => setTimeout(() => reject(new Error("writeDrafts never started")), 8000))]);
      return SHORT_PLAN;
    },
    writeDrafts: () => {
      draftsStarted();
      return DRAFTS;
    },
    planEdits: () => editPlanReply(),
    writeFollowUp: () => ({ reminder: "This pack used the style you taught.", nextMove: "Review the three clips." }),
    ...extra,
  });
  return fake;
}

function tasksOf(fake) {
  return fake.calls.map((params) => params.output_config?.format?.schema?.title ?? "chat").sort();
}

function leftoverTempDirs() {
  const root = path.join(dataRoot(), "tmp");
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root).filter((name) => /^(render|plan)-/.test(name));
}

async function assertThreeRenderedClips(jobId) {
  const clips = await listClipsForJob(jobId);
  assert.equal(clips.length, 3);
  assert.deepEqual(clips.map((clip) => clip.platform).sort(), ["instagram", "tiktok", "x"]);
  for (const clip of clips) {
    assert.equal(clip.renderStatus, "ready", `${clip.platform}: ${clip.renderError}`);
    assert.equal(clip.renderRev, 1);
    assert.ok(clip.skillId);
    for (const suffix of [".mp4", ".srt", ".ass", ".storyboard.jpg", ".checks.json"]) {
      const file = path.join(clipsDir(), `${clip.id}.v1${suffix}`);
      assert.ok(fs.existsSync(file), `${clip.platform} has ${suffix}`);
    }
    assert.equal(path.basename(clip.videoPath), `${clip.id}.v1.mp4`);
    assert.notEqual(clip.checks.status, "fail", JSON.stringify(clip.checks.checks.filter((item) => item.status === "fail")));
    assert.equal(clip.checks.clipId, clip.id);
    assert.equal(JSON.parse(fs.readFileSync(path.join(clipsDir(), clip.assets.checks), "utf8")).clipId, clip.id);
    const valid = validate(edlSchema, clip.edl);
    assert.ok(valid.ok, valid.errors.slice(0, 3).join("; "));
    assert.equal(clip.edl.clipId, clip.id);
  }
  return clips;
}

let approvalJobId;

describe("a demo pack with the fake Claude", { skip: noFfmpeg }, () => {
  it("plans, edits and renders three clips, then reuses saved answers and renders for the next pack", async () => {
    const fake = fakeClaude();
    setClaudeClientForTests(fake);

    const job = await enqueueJob({ fixture: true });
    const started = Date.now();
    await processJob(job.id);
    const coldMs = Date.now() - started;

    const done = await getJob(job.id);
    assert.equal(done.status, "ready", done.error ?? "");
    assert.equal(done.analyzer, "claude");
    assert.equal(done.sourceKind, "talking_head");
    assert.equal(done.plan.clips.length, 3);
    assert.ok(done.sourceMeta.width > 0 && done.sourceMeta.hasAudio);
    assert.equal(done.followup.reminder, "This pack used the style you taught.");
    assert.deepEqual(tasksOf(fake), ["Drafts", "EditPlan", "FollowUp", "PackPlan"]);
    assert.equal(getProgress(job.id), null, "progress is dropped once the pack is ready");

    const clips = await assertThreeRenderedClips(job.id);
    const tiktok = clips.find((clip) => clip.platform === "tiktok");
    assert.equal(tiktok.skillId, "punchy-talking-head");
    assert.equal(tiktok.planner, "claude");
    assert.equal(tiktok.edl.hook.text.toLowerCase().includes("one source, three jobs"), true, "the plan's title card is burned in");
    assert.equal(tiktok.titleCard, "One source, three jobs", "the clip keeps the title burned into its video, not the pack plan's");
    assert.ok(tiktok.edl.zooms.length >= 1, "the planned zoom reached the EDL");
    assert.ok(coldMs <= 120_000, `cold demo pack took ${coldMs} ms`);
    assert.deepEqual(leftoverTempDirs(), [], "no render or planning folders are left");

    // The next demo pack costs no Claude call and no render.
    const callsBefore = fake.calls.length;
    const second = await enqueueJob({ fixture: true });
    const again = Date.now();
    await processJob(second.id);
    const warmMs = Date.now() - again;
    assert.equal((await getJob(second.id)).status, "ready");
    assert.equal((await getJob(second.id)).analyzer, "claude_saved");
    assert.equal(fake.calls.length, callsBefore, "saved answers: 0 new calls");
    await assertThreeRenderedClips(second.id);
    assert.ok(warmMs <= 15_000, `second demo pack took ${warmMs} ms`);
  });

  it("with approval on, waits with a storyboard per clip, then renders them", async () => {
    // The third pack of the same answers: saved plans, and the renders come from the demo cache.
    const fake = fakeClaude();
    setClaudeClientForTests(fake);
    process.env.STORYBOARD_APPROVAL = "true";
    let job;
    try {
      job = await enqueueJob({ fixture: true });
    } finally {
      delete process.env.STORYBOARD_APPROVAL;
    }
    assert.equal(job.storyboardApproval, true, "read when the pack starts");
    approvalJobId = job.id;
    await processJob(job.id);

    // Waiting for the creator: an EDL and a storyboard per clip, nothing rendered.
    const waiting = await getJob(job.id);
    assert.equal(waiting.status, "storyboard_review", waiting.error ?? "");
    const boards = await listClipsForJob(job.id);
    assert.equal(boards.length, 3);
    for (const clip of boards) {
      assert.equal(clip.renderStatus, "storyboard");
      assert.equal(clip.renderRev, 0);
      assert.ok(clip.edl, "the EDL is stored");
      assert.ok(fs.existsSync(path.join(clipsDir(), `${clip.id}.v0.storyboard.jpg`)));
      assert.equal(clip.videoPath, null);
      assert.equal(fs.existsSync(path.join(clipsDir(), `${clip.id}.v1.mp4`)), false, "nothing is rendered yet");
    }

    await continueAfterStoryboard(job.id);
    assert.equal((await getJob(job.id)).status, "ready");
    const clips = await assertThreeRenderedClips(job.id);
    for (const clip of clips) {
      assert.equal(fs.existsSync(path.join(clipsDir(), `${clip.id}.v0.storyboard.jpg`)), false, "the revision 0 storyboard is replaced");
    }
    assert.deepEqual(leftoverTempDirs(), []);
  });
});

describe("retrying a pack", { skip: noFfmpeg }, () => {
  it("redoes only the clip whose render failed and keeps the others as they were", async () => {
    const before = await listClipsForJob(approvalJobId);
    const [broken, ...fine] = before;
    for (const suffix of [".mp4", ".srt", ".ass", ".storyboard.jpg", ".checks.json"]) fs.rmSync(path.join(clipsDir(), `${broken.id}.v1${suffix}`), { force: true });
    await updateClipRender(broken.id, { renderStatus: "failed", renderError: "ffmpeg failed: out of memory", videoPath: null });

    await processJob(approvalJobId);
    const done = await getJob(approvalJobId);
    assert.equal(done.status, "ready", done.error ?? "");
    const after = await listClipsForJob(approvalJobId);
    const again = after.find((clip) => clip.id === broken.id);
    assert.equal(again.renderStatus, "ready", again.renderError ?? "");
    assert.equal(again.renderRev, 2, "the next revision, so a half-written first attempt is never reused");
    assert.ok(fs.existsSync(path.join(clipsDir(), `${broken.id}.v2.mp4`)));
    assert.equal(again.renderError, null);
    for (const clip of fine) {
      const same = after.find((item) => item.id === clip.id);
      assert.equal(same.renderRev, 1, "a clip that was ready is not rendered again");
      assert.ok(fs.existsSync(path.join(clipsDir(), `${clip.id}.v1.mp4`)));
    }
    assert.deepEqual(leftoverTempDirs(), []);
  });
});

describe("a pack that cannot be rendered", () => {
  it("still reaches ready with its copy when there is no source video", async () => {
    setClaudeClientForTests(fakeClaude({ planPack: () => PACK_PLAN }));
    const job = await enqueueJob({
      title: "A transcript only",
      transcript: "[00:00:00] Hello there, this is a talk about editing.\n[00:00:10] The second point is about cutting dead air.\n[00:00:20] And the last one is about hooks.\n[00:00:30] Thank you for listening to all of it.",
    });
    await processJob(job.id);
    const done = await getJob(job.id);
    assert.equal(done.status, "ready", done.error ?? "");
    const clips = await listClipsForJob(job.id);
    assert.ok(clips.length >= 1);
    for (const clip of clips) {
      assert.equal(clip.renderStatus, "skipped");
      assert.equal(clip.videoPath, null);
      assert.equal(clip.edl, null);
      assert.ok(clip.caption.length > 0);
    }
  });
});

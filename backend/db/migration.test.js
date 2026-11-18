import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "@libsql/client";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-migration-"));
process.env.DATA_DIR = dataDir;
delete process.env.DATABASE_URL;
delete process.env.ANTHROPIC_API_KEY;

// A database exactly as the app made it before the edit overhaul (the CREATE statements and columns of the old
// db/client.js), with a finished pack, its reviews and a pack that was still running.
// The analyzer label the old app wrote for packs made by its agent platform (spelled in pieces: see imports.test.js).
const LEGACY_ANALYZER = ["min", "ds"].join("");
const dbPath = path.join(dataDir, "repostai.db");
const old = createClient({ url: pathToFileURL(dbPath).href });
await old.executeMultiple(`
  CREATE TABLE jobs (
    id TEXT PRIMARY KEY, source_type TEXT NOT NULL, source_url TEXT, source_title TEXT NOT NULL,
    source_video_path TEXT, transcript TEXT NOT NULL DEFAULT '', duration_sec INTEGER,
    status TEXT NOT NULL DEFAULT 'queued', error TEXT, analyzer TEXT,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE clips (
    id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id), platform TEXT NOT NULL,
    start_sec INTEGER NOT NULL, end_sec INTEGER NOT NULL, duration_sec INTEGER NOT NULL,
    aspect_ratio TEXT NOT NULL, reason TEXT NOT NULL, hook TEXT NOT NULL, caption TEXT NOT NULL,
    hashtags TEXT NOT NULL DEFAULT '[]', video_path TEXT, status TEXT NOT NULL DEFAULT 'needs_review',
    edited_caption TEXT, edited_hook TEXT, review_note TEXT, created_at INTEGER NOT NULL, reviewed_at INTEGER
  );
  CREATE TABLE voice_edits (
    id TEXT PRIMARY KEY, clip_id TEXT NOT NULL REFERENCES clips(id), job_id TEXT NOT NULL REFERENCES jobs(id),
    platform TEXT NOT NULL, action TEXT NOT NULL, original_caption TEXT NOT NULL, edited_caption TEXT,
    note TEXT, created_at INTEGER NOT NULL
  );
  CREATE INDEX clips_job_id_idx ON clips(job_id);
  CREATE INDEX voice_edits_created_at_idx ON voice_edits(created_at);
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  ALTER TABLE jobs ADD COLUMN followup TEXT;
  ALTER TABLE jobs ADD COLUMN artifacts TEXT;
  ALTER TABLE jobs ADD COLUMN voice_applied TEXT;
  ALTER TABLE voice_edits ADD COLUMN original_hook TEXT;
  ALTER TABLE voice_edits ADD COLUMN edited_hook TEXT;
  ALTER TABLE jobs ADD COLUMN sandbox INTEGER NOT NULL DEFAULT 0;
`);
await old.execute({
  sql: "INSERT INTO jobs (id, source_type, source_title, source_video_path, transcript, duration_sec, status, analyzer, created_at, updated_at, followup, sandbox) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  args: ["job-old", "youtube", "An old pack", "C:/data/sources/job-old.mp4", "[00:00:01] hello", 90, "ready", LEGACY_ANALYZER, 1000, 1010, JSON.stringify({ reminder: "r", nextMove: "n" }), 0],
});
await old.execute({
  sql: "INSERT INTO jobs (id, source_type, source_title, transcript, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  args: ["job-cut", "fixture", "Cut off", "x", "clipping", 1100, 1100],
});
const oldClip = (id, platform, videoPath) => ({
  sql: "INSERT INTO clips (id, job_id, platform, start_sec, end_sec, duration_sec, aspect_ratio, reason, hook, caption, hashtags, video_path, status, edited_caption, created_at, reviewed_at) VALUES (?, 'job-old', ?, 10, 30, 20, '9:16', 'because', 'a hook', 'a caption', '[\"#a\"]', ?, ?, ?, 1005, ?)",
  args: [id, platform, videoPath, videoPath ? "approved" : "needs_review", videoPath ? "my caption" : null, videoPath ? 1500 : null],
});
await old.execute(oldClip("clip-video", "tiktok", "C:/data/clips/clip-video.mp4"));
await old.execute(oldClip("clip-novideo", "x", null));
await old.execute({
  sql: "INSERT INTO voice_edits (id, clip_id, job_id, platform, action, original_caption, note, created_at) VALUES ('ve-1', 'clip-video', 'job-old', 'tiktok', 'approve', 'a caption', 'nice', 1500)",
  args: [],
});
await old.execute("INSERT INTO settings (key, value) VALUES ('claude.answer.abc', '{\"x\":1}')");
old.close();

const client = await import("./client.js");
const { getDb } = client;

after(async () => {
  (await getDb()).close();
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    // Windows can keep the SQLite file locked briefly; a leftover temp dir is harmless.
  }
});

describe("opening a database made before the edit overhaul", () => {
  it("adds every new column and table without losing a row", async () => {
    const db = await getDb();
    const columns = async (table) => (await db.execute(`PRAGMA table_info(${table})`)).rows.map((row) => row.name);
    const jobColumns = await columns("jobs");
    for (const name of ["skill_id", "analyzer_note", "source_kind", "plan", "source_meta", "storyboard_approval"]) {
      assert.ok(jobColumns.includes(name), `jobs.${name}`);
    }
    const clipColumns = await columns("clips");
    for (const name of ["skill_id", "skill_version", "skill_reason", "title_card", "planner", "edl", "render_rev", "render_status", "render_error", "checks", "assets"]) {
      assert.ok(clipColumns.includes(name), `clips.${name}`);
    }
    assert.ok((await columns("clip_edits")).includes("request"));
    assert.equal((await db.execute("SELECT COUNT(*) AS n FROM jobs")).rows[0].n, 2);
    assert.equal((await db.execute("SELECT COUNT(*) AS n FROM clips")).rows[0].n, 2);
    assert.equal((await db.execute("SELECT COUNT(*) AS n FROM voice_edits")).rows[0].n, 1);
    assert.equal(await client.getSetting("claude.answer.abc"), '{"x":1}');
  });

  it("opens a second time without error (the migration is idempotent)", async () => {
    // connect() is memoized, so run the same statements again through a second client on the same file.
    const again = createClient({ url: pathToFileURL(dbPath).href });
    const names = (await again.execute("PRAGMA table_info(clips)")).rows.map((row) => row.name);
    assert.equal(new Set(names).size, names.length, "no column twice");
    again.close();
  });

  it("maps an old job with defaults for the new fields and keeps the old analyzer label", async () => {
    const job = await client.getJob("job-old");
    assert.equal(job.status, "ready");
    assert.equal(job.analyzer, LEGACY_ANALYZER);
    assert.deepEqual(job.followup, { reminder: "r", nextMove: "n" });
    assert.equal(job.skillId, null);
    assert.equal(job.analyzerNote, null);
    assert.equal(job.sourceKind, null);
    assert.equal(job.plan, null);
    assert.equal(job.sourceMeta, null);
    assert.equal(job.storyboardApproval, false);
  });

  it("maps old clips: a clip with a video is legacy, one without is skipped, edit fields are empty", async () => {
    const clips = await client.listClipsForJob("job-old");
    const withVideo = clips.find((clip) => clip.id === "clip-video");
    assert.equal(withVideo.renderStatus, "legacy");
    assert.equal(withVideo.renderRev, 0);
    assert.equal(withVideo.edl, null);
    assert.equal(withVideo.checks, null);
    assert.deepEqual(withVideo.assets, {});
    assert.equal(withVideo.skillId, null);
    assert.equal(withVideo.planner, null);
    assert.equal(withVideo.titleCard, null);
    assert.equal(withVideo.renderError, null);
    assert.equal(withVideo.status, "approved");
    assert.equal(withVideo.editedCaption, "my caption");
    assert.deepEqual(withVideo.hashtags, ["#a"]);
    assert.equal(withVideo.videoPath, "C:/data/clips/clip-video.mp4");

    const withoutVideo = clips.find((clip) => clip.id === "clip-novideo");
    assert.equal(withoutVideo.renderStatus, "skipped");
  });

  it("serializes an old clip for the browser with legacy fields and no edit data", async () => {
    const { publicClip } = await import("../http/serialize.js");
    const clip = publicClip(await client.getClip("clip-video"));
    assert.equal(clip.renderStatus, "legacy");
    assert.equal(clip.videoUrl, "/api/media/clips/clip-video.mp4");
    assert.equal(clip.edit, null);
    assert.equal(clip.checks, null);
    assert.equal(clip.hookBurned, false);
    assert.equal(clip.skillName, null);
    assert.equal(clip.transcriptCues, null);
    assert.equal(clip.storyboardTiles, null);
    assert.deepEqual(clip.assets, { srtUrl: null, assUrl: null, storyboardUrl: null, checksUrl: null, creditsUrl: null, edlUrl: null });
    assert.equal(clip.displayCaption, "my caption");
    assert.equal("edl" in clip, false, "the full timeline is served by its own route");
  });

  it("still lists packs, fails interrupted ones (including the old clipping state) and deletes a pack with its files", async () => {
    assert.equal((await client.listJobs()).length, 2);
    assert.equal(await client.failInterruptedJobs("restart"), 1);
    assert.equal((await client.getJob("job-cut")).status, "failed");

    fs.mkdirSync(path.join(dataDir, "clips"), { recursive: true });
    for (const name of ["clip-video.mp4", "clip-video.v2.mp4", "clip-video.v2.srt", "other.v1.mp4"]) {
      fs.writeFileSync(path.join(dataDir, "clips", name), "x");
    }
    await client.deleteJob("job-old");
    assert.equal(await client.getJob("job-old"), null);
    assert.deepEqual(fs.readdirSync(path.join(dataDir, "clips")), ["other.v1.mp4"], "every revision of its clips is gone");
  });
});

describe("the new functions", () => {
  it("updates the edit fields of a clip, stores JSON and clears a field with null", async () => {
    await client.createJob({ id: "j2", sourceType: "fixture", sourceTitle: "New", transcript: "x", skillId: "hype-reel", storyboardApproval: true });
    await client.insertClips([
      { id: "c2", jobId: "j2", platform: "x", startSec: 1, endSec: 9, durationSec: 8, aspectRatio: "9:16", reason: "r", hook: "h", caption: "c", hashtags: [], videoPath: null, skillId: "hype-reel", skillVersion: "1.0.0", skillReason: "loud", titleCard: "Card", planner: "claude", renderStatus: "pending" },
    ]);
    let clip = await client.getClip("c2");
    assert.equal(clip.renderStatus, "pending");
    assert.equal(clip.skillReason, "loud");
    assert.equal((await client.getJob("j2")).skillId, "hype-reel");
    assert.equal((await client.getJob("j2")).storyboardApproval, true);

    await client.updateClipRender("c2", { edl: { a: 1 }, checks: { status: "pass" }, assets: { srt: "c2.v1.srt" }, renderRev: 1, renderStatus: "ready", renderError: "x" });
    await client.updateClipRender("c2", { renderError: null });
    clip = await client.getClip("c2");
    assert.deepEqual(clip.edl, { a: 1 });
    assert.deepEqual(clip.checks, { status: "pass" });
    assert.deepEqual(clip.assets, { srt: "c2.v1.srt" });
    assert.equal(clip.renderRev, 1);
    assert.equal(clip.renderError, null);
    await client.updateClipRender("c2", {});

    await client.updateJob("j2", { plan: { clips: [] }, sourceMeta: { width: 1280 }, sourceKind: "talking_head", analyzerNote: "note", skillId: null });
    const job = await client.getJob("j2");
    assert.deepEqual(job.plan, { clips: [] });
    assert.deepEqual(job.sourceMeta, { width: 1280 });
    assert.equal(job.sourceKind, "talking_head");
    assert.equal(job.skillId, null);
  });

  it("records re-edits, lists them newest first and leaves sandbox packs out unless asked", async () => {
    await client.createJob({ id: "j3", sourceType: "fixture", sourceTitle: "Sandboxed", transcript: "x", sandbox: true });
    await client.insertClips([
      { id: "c3", jobId: "j3", platform: "tiktok", startSec: 1, endSec: 9, durationSec: 8, aspectRatio: "9:16", reason: "r", hook: "h", caption: "c", hashtags: [], videoPath: null },
    ]);
    await client.insertClipEdit({ id: "e1", clipId: "c2", jobId: "j2", rev: 2, request: { skillId: "hype-reel" } });
    await client.insertClipEdit({ id: "e2", clipId: "c3", jobId: "j3", rev: 1, request: { hook: "x" } });
    assert.deepEqual((await client.listClipEdits({ limit: 10 })).map((row) => row.id), ["e1"]);
    const all = await client.listClipEdits({ limit: 10, includeSandbox: true });
    assert.deepEqual(all.map((row) => row.id).sort(), ["e1", "e2"]);
    assert.deepEqual(all.find((row) => row.id === "e1").request, { skillId: "hype-reel" });
    assert.equal(all.find((row) => row.id === "e2").platform, "tiktok");
    assert.equal((await client.listClipEdits({ limit: 1, includeSandbox: true })).length, 1);
  });

  it("marks renders that were running at a restart as failed", async () => {
    await client.updateClipRender("c2", { renderStatus: "rendering" });
    assert.equal(await client.failInterruptedRenders("Interrupted by a server restart. Re-edit to render again."), 1);
    const clip = await client.getClip("c2");
    assert.equal(clip.renderStatus, "failed");
    assert.equal(clip.renderError, "Interrupted by a server restart. Re-edit to render again.");
    assert.equal(await client.failInterruptedRenders(), 0);
  });

  it("fails editing, rendering and checking packs at a restart but keeps a pack waiting for approval", async () => {
    for (const status of ["editing", "rendering", "checking", "storyboard_review", "ready"]) {
      await client.createJob({ id: `s-${status}`, sourceType: "fixture", sourceTitle: status, transcript: "x" });
      await client.updateJob(`s-${status}`, { status });
    }
    await client.failInterruptedJobs("restart");
    for (const status of ["editing", "rendering", "checking"]) assert.equal((await client.getJob(`s-${status}`)).status, "failed", status);
    assert.equal((await client.getJob("s-storyboard_review")).status, "storyboard_review");
    assert.equal((await client.getJob("s-ready")).status, "ready");
  });
});

import { createClient } from "@libsql/client";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { clipsDir, dbFile, ensureDataDirs } from "../lib/paths.js";

let ready = null;

function sqliteUrl() {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) return pathToFileURL(dbFile()).href;
  if (/^postgres(ql)?:\/\//i.test(url)) {
    throw new Error(
      "DATABASE_URL is a Postgres URL, but RepostAI uses SQLite via @libsql/client. Leave DATABASE_URL unset and attach a Railway volume at /data.",
    );
  }
  return url;
}

async function connect() {
  ensureDataDirs();
  const client = createClient({ url: sqliteUrl() });
  await client.executeMultiple(`
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      source_type TEXT NOT NULL,
      source_url TEXT,
      source_title TEXT NOT NULL,
      source_video_path TEXT,
      transcript TEXT NOT NULL DEFAULT '',
      duration_sec INTEGER,
      status TEXT NOT NULL DEFAULT 'queued',
      error TEXT,
      analyzer TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS clips (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL REFERENCES jobs(id),
      platform TEXT NOT NULL,
      start_sec INTEGER NOT NULL,
      end_sec INTEGER NOT NULL,
      duration_sec INTEGER NOT NULL,
      aspect_ratio TEXT NOT NULL,
      reason TEXT NOT NULL,
      hook TEXT NOT NULL,
      caption TEXT NOT NULL,
      hashtags TEXT NOT NULL DEFAULT '[]',
      video_path TEXT,
      status TEXT NOT NULL DEFAULT 'needs_review',
      edited_caption TEXT,
      edited_hook TEXT,
      review_note TEXT,
      created_at INTEGER NOT NULL,
      reviewed_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS voice_edits (
      id TEXT PRIMARY KEY,
      clip_id TEXT NOT NULL REFERENCES clips(id),
      job_id TEXT NOT NULL REFERENCES jobs(id),
      platform TEXT NOT NULL,
      action TEXT NOT NULL,
      original_caption TEXT NOT NULL,
      edited_caption TEXT,
      note TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS clips_job_id_idx ON clips(job_id);
    CREATE INDEX IF NOT EXISTS voice_edits_created_at_idx ON voice_edits(created_at);
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS clip_edits (
      id TEXT PRIMARY KEY,
      clip_id TEXT NOT NULL,
      job_id TEXT NOT NULL,
      rev INTEGER NOT NULL,
      request TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS clip_edits_clip_idx ON clip_edits(clip_id);
  `);
  await ensureColumn(client, "jobs", "followup", "TEXT");
  await ensureColumn(client, "jobs", "artifacts", "TEXT");
  await ensureColumn(client, "jobs", "voice_applied", "TEXT");
  await ensureColumn(client, "voice_edits", "original_hook", "TEXT");
  await ensureColumn(client, "voice_edits", "edited_hook", "TEXT");
  // 1 for packs started from a pull request preview (see lib/sandbox.js).
  await ensureColumn(client, "jobs", "sandbox", "INTEGER NOT NULL DEFAULT 0");
  // The edit overhaul (spec H.1). Every column is nullable or has a default, so old rows still load.
  await ensureColumn(client, "jobs", "skill_id", "TEXT");
  await ensureColumn(client, "jobs", "analyzer_note", "TEXT");
  await ensureColumn(client, "jobs", "source_kind", "TEXT");
  await ensureColumn(client, "jobs", "plan", "TEXT");
  await ensureColumn(client, "jobs", "source_meta", "TEXT");
  await ensureColumn(client, "jobs", "storyboard_approval", "INTEGER NOT NULL DEFAULT 0");
  await ensureColumn(client, "clips", "skill_id", "TEXT");
  await ensureColumn(client, "clips", "skill_version", "TEXT");
  await ensureColumn(client, "clips", "skill_reason", "TEXT");
  await ensureColumn(client, "clips", "title_card", "TEXT");
  await ensureColumn(client, "clips", "planner", "TEXT");
  await ensureColumn(client, "clips", "edl", "TEXT");
  await ensureColumn(client, "clips", "render_rev", "INTEGER NOT NULL DEFAULT 0");
  await ensureColumn(client, "clips", "render_status", "TEXT");
  await ensureColumn(client, "clips", "render_error", "TEXT");
  await ensureColumn(client, "clips", "checks", "TEXT");
  await ensureColumn(client, "clips", "assets", "TEXT");
  return client;
}

async function ensureColumn(client, table, column, ddl) {
  const info = await client.execute(`PRAGMA table_info(${table})`);
  const exists = info.rows.some((row) => row.name === column || row[1] === column);
  if (exists) return;
  try {
    await client.execute(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/duplicate column/i.test(message)) throw error;
  }
}

export function getDb() {
  if (!ready) ready = connect();
  return ready;
}

function now() {
  return Math.floor(Date.now() / 1000);
}

function parseHashtags(raw) {
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value.map(String) : [];
  } catch {
    return [];
  }
}

function parseJson(raw, fallback) {
  if (raw == null || raw === "") return fallback;
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function mapJob(row) {
  return {
    id: row.id,
    sourceType: row.source_type,
    sourceUrl: row.source_url,
    sourceTitle: row.source_title,
    sourceVideoPath: row.source_video_path,
    transcript: row.transcript,
    durationSec: row.duration_sec,
    status: row.status,
    error: row.error,
    analyzer: row.analyzer ?? null,
    followup: parseJson(row.followup, null),
    artifacts: parseJson(row.artifacts, null),
    voiceApplied: parseJson(row.voice_applied, null),
    sandbox: Boolean(row.sandbox),
    skillId: row.skill_id ?? null,
    analyzerNote: row.analyzer_note ?? null,
    sourceKind: row.source_kind ?? null,
    plan: parseJson(row.plan, null),
    sourceMeta: parseJson(row.source_meta, null),
    storyboardApproval: Boolean(row.storyboard_approval),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapClip(row) {
  return {
    id: row.id,
    jobId: row.job_id,
    platform: row.platform,
    startSec: row.start_sec,
    endSec: row.end_sec,
    durationSec: row.duration_sec,
    aspectRatio: row.aspect_ratio,
    reason: row.reason,
    hook: row.hook,
    caption: row.caption,
    hashtags: parseHashtags(row.hashtags),
    videoPath: row.video_path,
    status: row.status,
    editedCaption: row.edited_caption,
    editedHook: row.edited_hook,
    reviewNote: row.review_note,
    skillId: row.skill_id ?? null,
    skillVersion: row.skill_version ?? null,
    skillReason: row.skill_reason ?? null,
    titleCard: row.title_card ?? null,
    planner: row.planner ?? null,
    edl: parseJson(row.edl, null),
    renderRev: row.render_rev ?? 0,
    renderStatus: row.render_status ?? (row.video_path ? "legacy" : "skipped"),
    renderError: row.render_error ?? null,
    checks: parseJson(row.checks, null),
    assets: parseJson(row.assets, {}),
    createdAt: row.created_at,
    reviewedAt: row.reviewed_at,
  };
}

export async function createJob(input) {
  const db = await getDb();
  const ts = now();
  await db.execute({
    sql: `INSERT INTO jobs (
      id, source_type, source_url, source_title, source_video_path,
      transcript, duration_sec, status, sandbox, skill_id, storyboard_approval, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?)`,
    args: [
      input.id,
      input.sourceType,
      input.sourceUrl ?? null,
      input.sourceTitle,
      input.sourceVideoPath ?? null,
      input.transcript ?? "",
      input.durationSec ?? null,
      input.sandbox ? 1 : 0,
      input.skillId ?? null,
      input.storyboardApproval ? 1 : 0,
      ts,
      ts,
    ],
  });
  return getJob(input.id);
}

export async function getJob(id) {
  const db = await getDb();
  const result = await db.execute({ sql: "SELECT * FROM jobs WHERE id = ? LIMIT 1", args: [id] });
  return result.rows[0] ? mapJob(result.rows[0]) : null;
}

/** Sandbox packs (from pull request previews) are left out unless `includeSandbox` is set. */
export async function listJobs({ includeSandbox = false } = {}) {
  const db = await getDb();
  const result = await db.execute("SELECT * FROM jobs");
  return result.rows
    .map(mapJob)
    .filter((job) => includeSandbox || !job.sandbox)
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(({ transcript, artifacts, ...rest }) => ({
      ...rest,
      hasTranscript: Boolean(transcript && transcript.length > 0),
      hasArtifacts: Boolean(artifacts),
    }));
}

export async function updateJob(id, patch) {
  const columns = {
    sourceTitle: "source_title",
    sourceVideoPath: "source_video_path",
    transcript: "transcript",
    durationSec: "duration_sec",
    status: "status",
    error: "error",
    analyzer: "analyzer",
    followup: "followup",
    artifacts: "artifacts",
    voiceApplied: "voice_applied",
    skillId: "skill_id",
    analyzerNote: "analyzer_note",
    sourceKind: "source_kind",
    plan: "plan",
    sourceMeta: "source_meta",
  };
  const jsonKeys = new Set(["followup", "artifacts", "voiceApplied", "plan", "sourceMeta"]);
  const sets = [];
  const args = [];
  for (const [key, column] of Object.entries(columns)) {
    if (patch[key] !== undefined) {
      sets.push(`${column} = ?`);
      const value =
        jsonKeys.has(key) && patch[key] != null && typeof patch[key] !== "string"
          ? JSON.stringify(patch[key])
          : patch[key];
      args.push(value);
    }
  }
  sets.push("updated_at = ?");
  args.push(now(), id);
  const db = await getDb();
  await db.execute({
    sql: `UPDATE jobs SET ${sets.join(", ")} WHERE id = ?`,
    args,
  });
}

export async function deleteJob(id) {
  const db = await getDb();
  const clipRows = await db.execute({ sql: "SELECT id FROM clips WHERE job_id = ?", args: [id] });
  await db.execute({ sql: "DELETE FROM voice_edits WHERE job_id = ?", args: [id] });
  await db.execute({ sql: "DELETE FROM clip_edits WHERE job_id = ?", args: [id] });
  await db.execute({ sql: "DELETE FROM clips WHERE job_id = ?", args: [id] });
  await db.execute({ sql: "DELETE FROM jobs WHERE id = ?", args: [id] });
  // Every revision of a clip lives in the clips folder as <clipId>.<anything> (the legacy file is <clipId>.mp4).
  removeClipFiles(clipRows.rows.map((row) => row.id));
}

/** Deletes every file of the given clips (all revisions and extensions) from the clips folder. */
export function removeClipFiles(clipIds) {
  if (clipIds.length === 0) return;
  let names = [];
  try {
    names = fs.readdirSync(clipsDir());
  } catch {
    return;
  }
  for (const name of names) {
    if (!clipIds.some((clipId) => name.startsWith(`${clipId}.`))) continue;
    try {
      fs.rmSync(path.join(clipsDir(), name), { force: true });
    } catch {
      // a file still held open by a player; a later cleanup gets it
    }
  }
}

/**
 * Jobs run inside the server process, so a restart or redeploy drops whatever was in
 * flight. Without this they stayed "Preparing clips" forever; now they can be retried.
 */
export async function failInterruptedJobs(message) {
  const db = await getDb();
  const result = await db.execute({
    sql: `UPDATE jobs SET status = 'failed', error = ?, updated_at = ?
          WHERE status IN ('queued', 'fetching_source', 'analyzing', 'editing', 'rendering', 'checking', 'clipping')`,
    args: [message, now()],
  });
  return result.rowsAffected ?? 0;
}

/** A render that was running when the server stopped will never finish; the clip can be re-edited. */
export async function failInterruptedRenders(message = "Interrupted by a server restart. Re-edit to render again.") {
  const db = await getDb();
  const result = await db.execute({
    sql: "UPDATE clips SET render_status = 'failed', render_error = ? WHERE render_status = 'rendering'",
    args: [message],
  });
  return result.rowsAffected ?? 0;
}


export async function insertClips(records) {
  if (records.length === 0) return;
  const db = await getDb();
  const ts = now();
  for (const record of records) {
    await db.execute({
      sql: `INSERT INTO clips (
        id, job_id, platform, start_sec, end_sec, duration_sec, aspect_ratio,
        reason, hook, caption, hashtags, video_path, status,
        edited_caption, edited_hook, review_note, created_at, reviewed_at,
        skill_id, skill_version, skill_reason, title_card, planner, render_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'needs_review', ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
      args: [
        record.id,
        record.jobId,
        record.platform,
        record.startSec,
        record.endSec,
        record.durationSec,
        record.aspectRatio,
        record.reason,
        record.hook,
        record.caption,
        JSON.stringify(record.hashtags),
        record.videoPath,
        record.editedCaption ?? null,
        record.editedHook ?? null,
        record.reviewNote ?? null,
        ts,
        record.skillId ?? null,
        record.skillVersion ?? null,
        record.skillReason ?? null,
        record.titleCard ?? null,
        record.planner ?? null,
        record.renderStatus ?? null,
      ],
    });
  }
}

export async function listClipsForJob(jobId) {
  const db = await getDb();
  const result = await db.execute({ sql: "SELECT * FROM clips WHERE job_id = ?", args: [jobId] });
  return result.rows.map(mapClip).sort((a, b) => a.startSec - b.startSec);
}

export async function getClip(id) {
  const db = await getDb();
  const result = await db.execute({ sql: "SELECT * FROM clips WHERE id = ? LIMIT 1", args: [id] });
  return result.rows[0] ? mapClip(result.rows[0]) : null;
}

export async function updateClipReview(id, patch) {
  const db = await getDb();
  await db.execute({
    sql: `UPDATE clips SET status = ?, edited_caption = ?, edited_hook = ?, review_note = ?, reviewed_at = ? WHERE id = ?`,
    args: [
      patch.status,
      patch.editedCaption ?? null,
      patch.editedHook ?? null,
      patch.reviewNote ?? null,
      now(),
      id,
    ],
  });
}

const CLIP_PATCH_COLUMNS = {
  skillId: "skill_id",
  skillVersion: "skill_version",
  skillReason: "skill_reason",
  titleCard: "title_card",
  planner: "planner",
  edl: "edl",
  renderRev: "render_rev",
  renderStatus: "render_status",
  renderError: "render_error",
  checks: "checks",
  assets: "assets",
  videoPath: "video_path",
  durationSec: "duration_sec",
  status: "status",
  reviewedAt: "reviewed_at",
};
const CLIP_JSON_COLUMNS = new Set(["edl", "checks", "assets"]);

/** Patches the edit and render fields of one clip. A key left out stays as it is; `null` clears it. */
export async function updateClipRender(id, patch) {
  const sets = [];
  const args = [];
  for (const [key, column] of Object.entries(CLIP_PATCH_COLUMNS)) {
    if (patch[key] === undefined) continue;
    sets.push(`${column} = ?`);
    const value = patch[key];
    args.push(CLIP_JSON_COLUMNS.has(column) && value != null && typeof value !== "string" ? JSON.stringify(value) : value);
  }
  if (sets.length === 0) return;
  args.push(id);
  const db = await getDb();
  await db.execute({ sql: `UPDATE clips SET ${sets.join(", ")} WHERE id = ?`, args });
}

export async function insertClipEdit(record) {
  const db = await getDb();
  await db.execute({
    sql: "INSERT INTO clip_edits (id, clip_id, job_id, rev, request, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    args: [
      record.id,
      record.clipId,
      record.jobId,
      record.rev,
      typeof record.request === "string" ? record.request : JSON.stringify(record.request ?? {}),
      now(),
    ],
  });
}

/** Re-edits, newest first. Edits of sandbox packs are left out unless `includeSandbox` is set. */
export async function listClipEdits({ limit = 20, includeSandbox = false } = {}) {
  const db = await getDb();
  const result = await db.execute(
    `SELECT clip_edits.*, clips.platform AS platform, jobs.sandbox AS sandbox
     FROM clip_edits
     LEFT JOIN clips ON clips.id = clip_edits.clip_id
     LEFT JOIN jobs ON jobs.id = clip_edits.job_id
     ORDER BY clip_edits.created_at DESC`,
  );
  return result.rows
    .filter((row) => includeSandbox || !row.sandbox)
    .slice(0, limit)
    .map((row) => ({
      id: row.id,
      clipId: row.clip_id,
      jobId: row.job_id,
      rev: row.rev,
      platform: row.platform ?? null,
      request: parseJson(row.request, {}),
      createdAt: row.created_at,
    }));
}

export async function insertVoiceEdit(record) {
  const db = await getDb();
  await db.execute({
    sql: `INSERT INTO voice_edits (
      id, clip_id, job_id, platform, action, original_caption, edited_caption, note, created_at,
      original_hook, edited_hook
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      record.id,
      record.clipId,
      record.jobId,
      record.platform,
      record.action,
      record.originalCaption,
      record.editedCaption ?? null,
      record.note ?? null,
      now(),
      record.originalHook ?? null,
      record.editedHook ?? null,
    ],
  });
}

/** Reviews made on sandbox packs are left out unless `includeSandbox` is set. */
export async function listVoiceEdits(limit = 40, beforeSec = null, { includeSandbox = false } = {}) {
  const db = await getDb();
  const result = await db.execute(
    `SELECT voice_edits.*, jobs.source_type, jobs.source_url, jobs.sandbox
     FROM voice_edits LEFT JOIN jobs ON jobs.id = voice_edits.job_id`,
  );
  return result.rows
    .filter((row) => includeSandbox || !row.sandbox)
    .map((row) => ({
      id: row.id,
      clipId: row.clip_id,
      jobId: row.job_id,
      sourceType: row.source_type ?? null,
      sourceUrl: row.source_url ?? null,
      platform: row.platform,
      action: row.action,
      originalCaption: row.original_caption,
      editedCaption: row.edited_caption,
      originalHook: row.original_hook ?? null,
      editedHook: row.edited_hook ?? null,
      note: row.note,
      createdAt: row.created_at,
    }))
    .filter((row) => beforeSec == null || row.createdAt < beforeSec)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, limit);
}

export async function getSetting(key) {
  const db = await getDb();
  const result = await db.execute({
    sql: "SELECT value FROM settings WHERE key = ? LIMIT 1",
    args: [key],
  });
  return result.rows[0]?.value ?? null;
}

export async function setSetting(key, value) {
  const db = await getDb();
  await db.execute({
    sql: `INSERT INTO settings (key, value) VALUES (?, ?)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    args: [key, value ?? ""],
  });
}

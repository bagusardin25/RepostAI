import { randomUUID } from "node:crypto";
import { getDb } from "./client.js";

// Director tables (spec B.7). They are created lazily on first use, so db/client.js (runner 3) stays untouched
// and an old database gains them without a migration step.

const prepared = new WeakSet();

export async function ensureDirectorSchema() {
  const db = await getDb();
  if (prepared.has(db)) return db;
  await db.executeMultiple(`
    CREATE TABLE IF NOT EXISTS director_messages (
      id TEXT PRIMARY KEY,
      role TEXT NOT NULL,
      kind TEXT NOT NULL,
      text TEXT NOT NULL,
      job_id TEXT,
      meta TEXT,
      sandbox INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS director_messages_created_idx ON director_messages(created_at);
    CREATE TABLE IF NOT EXISTS director_memory (
      id TEXT PRIMARY KEY,
      version INTEGER NOT NULL,
      rules TEXT NOT NULL,
      skill_prefs TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      changes TEXT NOT NULL DEFAULT '[]',
      source TEXT NOT NULL,
      sandbox INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS director_calls (
      id TEXT PRIMARY KEY,
      task TEXT NOT NULL,
      model TEXT,
      effort TEXT,
      ok INTEGER NOT NULL,
      stop_reason TEXT,
      error_kind TEXT,
      input_tokens INTEGER,
      output_tokens INTEGER,
      cache_read_tokens INTEGER,
      cache_creation_tokens INTEGER,
      ms INTEGER,
      job_id TEXT,
      created_at INTEGER NOT NULL
    );
  `);
  prepared.add(db);
  return db;
}

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

function parseJson(raw, fallback) {
  if (raw == null || raw === "") return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

/* ---------- messages ---------- */

function mapMessage(row) {
  const meta = parseJson(row.meta, null);
  return {
    id: row.id,
    role: row.role,
    kind: row.kind,
    text: row.text,
    jobId: row.job_id ?? null,
    meta,
    error: meta?.error ?? null,
    sandbox: Boolean(row.sandbox),
    createdAt: Number(row.created_at),
  };
}

export async function insertDirectorMessage(input) {
  const db = await ensureDirectorSchema();
  const id = input.id ?? randomUUID();
  await db.execute({
    sql: `INSERT INTO director_messages (id, role, kind, text, job_id, meta, sandbox, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      id,
      input.role,
      input.kind,
      String(input.text ?? ""),
      input.jobId ?? null,
      input.meta ? JSON.stringify(input.meta) : null,
      input.sandbox ? 1 : 0,
      input.createdAt ?? nowSec(),
    ],
  });
  return getDirectorMessage(id);
}

export async function getDirectorMessage(id) {
  const db = await ensureDirectorSchema();
  const result = await db.execute({ sql: "SELECT * FROM director_messages WHERE id = ? LIMIT 1", args: [id] });
  return result.rows[0] ? mapMessage(result.rows[0]) : null;
}

/** The newest `limit` messages, oldest first. Production lists hide sandbox rows unless `includeSandbox`. */
export async function listDirectorMessages({ limit = 40, includeSandbox = false, kinds = null } = {}) {
  const db = await ensureDirectorSchema();
  const result = await db.execute("SELECT *, rowid AS rid FROM director_messages ORDER BY created_at DESC, rowid DESC");
  return result.rows
    .map(mapMessage)
    .filter((message) => includeSandbox || !message.sandbox)
    .filter((message) => !kinds || kinds.includes(message.kind))
    .slice(0, limit)
    .reverse();
}

/* ---------- memory ---------- */

function mapMemory(row) {
  return {
    id: row.id,
    version: Number(row.version),
    rules: parseJson(row.rules, []),
    skillPreferences: parseJson(row.skill_prefs, []),
    summary: row.summary ?? "",
    changes: parseJson(row.changes, []),
    source: row.source,
    sandbox: Boolean(row.sandbox),
    createdAt: Number(row.created_at),
  };
}

async function memoryRows() {
  const db = await ensureDirectorSchema();
  const result = await db.execute("SELECT * FROM director_memory ORDER BY version DESC, created_at DESC");
  return result.rows.map(mapMemory);
}

/** Current memory row: production reads sandbox = 0 only; with `includeSandbox` the newest of either. */
export async function getCurrentMemoryRow({ includeSandbox = false } = {}) {
  const rows = await memoryRows();
  return rows.find((row) => includeSandbox || !row.sandbox) ?? null;
}

export async function listMemoryVersions({ includeSandbox = false, limit = 20 } = {}) {
  return (await memoryRows()).filter((row) => includeSandbox || !row.sandbox).slice(0, limit);
}

/** Saves a new version (highest version so far + 1, one numbering for both sandbox and production rows). */
export async function insertMemoryRow(input) {
  const db = await ensureDirectorSchema();
  const rows = await memoryRows();
  const version = (rows[0]?.version ?? 0) + 1;
  const id = input.id ?? randomUUID();
  await db.execute({
    sql: `INSERT INTO director_memory (id, version, rules, skill_prefs, summary, changes, source, sandbox, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      id,
      version,
      JSON.stringify(input.rules ?? []),
      JSON.stringify(input.skillPreferences ?? []),
      String(input.summary ?? ""),
      JSON.stringify(input.changes ?? []),
      input.source === "manual" ? "manual" : "claude",
      input.sandbox ? 1 : 0,
      input.createdAt ?? nowSec(),
    ],
  });
  return { id, version, createdAt: input.createdAt ?? nowSec() };
}

/* ---------- calls ---------- */

function mapCall(row) {
  return {
    id: row.id,
    task: row.task,
    model: row.model ?? null,
    effort: row.effort ?? null,
    ok: Boolean(row.ok),
    stopReason: row.stop_reason ?? null,
    errorKind: row.error_kind ?? null,
    inputTokens: Number(row.input_tokens ?? 0),
    outputTokens: Number(row.output_tokens ?? 0),
    cacheReadTokens: Number(row.cache_read_tokens ?? 0),
    cacheCreationTokens: Number(row.cache_creation_tokens ?? 0),
    ms: Number(row.ms ?? 0),
    jobId: row.job_id ?? null,
    createdAt: Number(row.created_at),
  };
}

export async function insertDirectorCall(row) {
  const db = await ensureDirectorSchema();
  const id = row.id ?? randomUUID();
  await db.execute({
    sql: `INSERT INTO director_calls (
            id, task, model, effort, ok, stop_reason, error_kind, input_tokens, output_tokens,
            cache_read_tokens, cache_creation_tokens, ms, job_id, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      id,
      row.task,
      row.model ?? null,
      row.effort ?? null,
      row.ok ? 1 : 0,
      row.stopReason ?? null,
      row.errorKind ?? null,
      row.inputTokens ?? 0,
      row.outputTokens ?? 0,
      row.cacheReadTokens ?? 0,
      row.cacheCreationTokens ?? 0,
      row.ms ?? 0,
      row.jobId ?? null,
      row.createdAt ?? nowSec(),
    ],
  });
  return id;
}

/** Newest first. */
export async function listDirectorCalls({ limit = 20 } = {}) {
  const db = await ensureDirectorSchema();
  const result = await db.execute({
    sql: "SELECT * FROM director_calls ORDER BY created_at DESC, rowid DESC LIMIT ?",
    args: [limit],
  });
  return result.rows.map(mapCall);
}

/** Totals over the last 24 hours; cacheHitRatio = cacheRead / (cacheRead + cacheCreation + input). */
export async function directorUsage24h(atSec = nowSec()) {
  const db = await ensureDirectorSchema();
  const result = await db.execute({
    sql: `SELECT COUNT(*) AS calls,
                 COALESCE(SUM(input_tokens), 0) AS input_tokens,
                 COALESCE(SUM(output_tokens), 0) AS output_tokens,
                 COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
                 COALESCE(SUM(cache_creation_tokens), 0) AS cache_creation_tokens
          FROM director_calls WHERE created_at >= ?`,
    args: [atSec - 24 * 3600],
  });
  const row = result.rows[0] ?? {};
  const inputTokens = Number(row.input_tokens ?? 0);
  const cacheReadTokens = Number(row.cache_read_tokens ?? 0);
  const cacheCreationTokens = Number(row.cache_creation_tokens ?? 0);
  const denominator = cacheReadTokens + cacheCreationTokens + inputTokens;
  return {
    calls: Number(row.calls ?? 0),
    inputTokens,
    outputTokens: Number(row.output_tokens ?? 0),
    cacheReadTokens,
    cacheHitRatio: denominator > 0 ? cacheReadTokens / denominator : 0,
  };
}

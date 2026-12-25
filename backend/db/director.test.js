import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-director-db-"));
process.env.DATA_DIR = dataDir;
for (const name of ["DATABASE_URL", "SKILLS_DIR", "SOUNDS_DIR", "RENDER_TMP_DIR", "VIDEO_KIT_DIR"]) delete process.env[name];

const { getDb } = await import("./client.js");
const director = await import("./director.js");

after(async () => {
  (await getDb()).close();
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    // Windows can keep the SQLite file locked briefly; a leftover temp dir is harmless.
  }
});

async function tableNames() {
  const db = await getDb();
  const result = await db.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'director_%' ORDER BY name");
  return result.rows.map((row) => row.name);
}

describe("schema", () => {
  it("is created lazily on first use, not by connecting", async () => {
    await getDb();
    assert.deepEqual(await tableNames(), []);
    await director.ensureDirectorSchema();
    assert.deepEqual(await tableNames(), ["director_calls", "director_memory", "director_messages"]);
  });

  it("can run again without error and keeps its rows", async () => {
    await director.insertDirectorMessage({ id: "keep-me", role: "user", kind: "chat", text: "hi", createdAt: 1 });
    await director.ensureDirectorSchema();
    await director.ensureDirectorSchema();
    assert.equal((await director.getDirectorMessage("keep-me")).text, "hi");
  });
});

describe("messages", () => {
  it("stores and reads a message with its meta and error", async () => {
    const saved = await director.insertDirectorMessage({
      id: "m-error",
      role: "director",
      kind: "chat",
      text: "Claude failed",
      jobId: "job-1",
      meta: { error: "rate_limit", task: "chatReply" },
      createdAt: 1000,
    });
    assert.deepEqual(saved, {
      id: "m-error", role: "director", kind: "chat", text: "Claude failed", jobId: "job-1",
      meta: { error: "rate_limit", task: "chatReply" }, error: "rate_limit", sandbox: false, createdAt: 1000,
    });
    assert.equal(await director.getDirectorMessage("missing"), null);
  });

  it("lists the newest messages oldest first and respects the limit", async () => {
    for (let n = 1; n <= 5; n += 1) {
      await director.insertDirectorMessage({ id: `ord-${n}`, role: "user", kind: "chat", text: `message ${n}`, createdAt: 2000 + n });
    }
    const list = await director.listDirectorMessages({ limit: 3 });
    assert.deepEqual(list.map((message) => message.id), ["ord-3", "ord-4", "ord-5"]);
  });

  it("keeps insertion order for messages written in the same second", async () => {
    for (const id of ["same-a", "same-b", "same-c"]) {
      await director.insertDirectorMessage({ id, role: "event", kind: "pack_event", text: id, createdAt: 5000 });
    }
    const ids = (await director.listDirectorMessages({ limit: 3 })).map((message) => message.id);
    assert.deepEqual(ids, ["same-a", "same-b", "same-c"]);
  });

  it("hides sandbox rows from production lists and shows them to previews", async () => {
    await director.insertDirectorMessage({ id: "sb-1", role: "user", kind: "chat", text: "from a preview", sandbox: true, createdAt: 9000 });
    const production = await director.listDirectorMessages({ limit: 100 });
    assert.equal(production.some((message) => message.id === "sb-1"), false);
    const preview = await director.listDirectorMessages({ limit: 100, includeSandbox: true });
    assert.equal(preview.some((message) => message.id === "sb-1" && message.sandbox), true);
  });

  it("filters by kind", async () => {
    await director.insertDirectorMessage({ id: "k-1", role: "director", kind: "follow_up", text: "ready", createdAt: 9100 });
    const list = await director.listDirectorMessages({ limit: 100, kinds: ["follow_up"] });
    assert.ok(list.length >= 1);
    assert.ok(list.every((message) => message.kind === "follow_up"));
  });
});

describe("memory", () => {
  it("is empty before the first version", async () => {
    assert.equal(await director.getCurrentMemoryRow(), null);
    assert.deepEqual(await director.listMemoryVersions(), []);
  });

  it("numbers versions upwards and returns the highest as current", async () => {
    const first = await director.insertMemoryRow({ rules: [{ text: "a" }], skillPreferences: [], summary: "one", changes: ["x"], source: "claude" });
    const second = await director.insertMemoryRow({ rules: [{ text: "b" }], skillPreferences: [{ skillId: "s" }], summary: "two", changes: [], source: "manual" });
    assert.deepEqual([first.version, second.version], [1, 2]);
    const current = await director.getCurrentMemoryRow();
    assert.equal(current.version, 2);
    assert.equal(current.source, "manual");
    assert.deepEqual(current.rules, [{ text: "b" }]);
    assert.deepEqual(current.skillPreferences, [{ skillId: "s" }]);
  });

  it("keeps sandbox versions out of production reads and shows the newest of either to previews", async () => {
    const sandbox = await director.insertMemoryRow({ rules: [{ text: "sandbox only" }], summary: "sb", source: "claude", sandbox: true });
    assert.equal(sandbox.version, 3, "one numbering for both row sets");
    assert.equal((await director.getCurrentMemoryRow()).version, 2);
    assert.equal((await director.getCurrentMemoryRow({ includeSandbox: true })).version, 3);
    assert.deepEqual((await director.listMemoryVersions()).map((row) => row.version), [2, 1]);
    assert.deepEqual((await director.listMemoryVersions({ includeSandbox: true })).map((row) => row.version), [3, 2, 1]);
  });

  it("falls back to manual or claude for an unknown source", async () => {
    await director.insertMemoryRow({ rules: [], source: "whatever" });
    assert.equal((await director.getCurrentMemoryRow()).source, "claude");
  });
});

describe("calls", () => {
  it("stores a call row and lists the newest first", async () => {
    await director.insertDirectorCall({ id: "c1", task: "planPack", model: "claude-opus-5-5", effort: "high", ok: true, stopReason: "end_turn", inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheCreationTokens: 900, ms: 4000, jobId: "j", createdAt: 100_000 });
    await director.insertDirectorCall({ id: "c2", task: "writeDrafts", model: "claude-opus-5-5", effort: "high", ok: true, stopReason: "end_turn", inputTokens: 40, outputTokens: 60, cacheReadTokens: 900, cacheCreationTokens: 0, ms: 2000, createdAt: 100_010 });
    await director.insertDirectorCall({ id: "c3", task: "planEdits", ok: false, errorKind: "refusal", createdAt: 100_020 });
    const list = await director.listDirectorCalls({ limit: 2 });
    assert.deepEqual(list.map((call) => call.id), ["c3", "c2"]);
    assert.deepEqual(list[0], {
      id: "c3", task: "planEdits", model: null, effort: null, ok: false, stopReason: null, errorKind: "refusal",
      inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, ms: 0, jobId: null, createdAt: 100_020,
    });
  });

  it("totals the last 24 hours and ignores older calls", async () => {
    const usage = await director.directorUsage24h(100_100);
    assert.deepEqual(usage, {
      calls: 3,
      inputTokens: 140,
      outputTokens: 110,
      cacheReadTokens: 900,
      cacheHitRatio: 900 / (900 + 900 + 140),
    });
    const later = await director.directorUsage24h(100_020 + 24 * 3600 + 1);
    assert.equal(later.calls, 0);
    assert.equal(later.cacheHitRatio, 0);
  });
});

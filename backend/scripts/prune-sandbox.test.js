import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-prune-"));
process.env.DATA_DIR = dataDir;
delete process.env.DATABASE_URL;

const { createJob, getDb, getJob, insertClips, insertVoiceEdit, listVoiceEdits, updateJob } = await import(
  "../db/client.js"
);
const { clipsDir, ensureDataDirs, sourcesDir } = await import("../lib/paths.js");
const { findPrunable, prune } = await import("./prune-sandbox.mjs");

after(async () => {
  (await getDb()).close();
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    // Windows can keep the SQLite file locked briefly; a leftover temp dir is harmless.
  }
});

ensureDataDirs();

function file(dir, name, bytes) {
  const filePath = path.join(dir, name);
  fs.writeFileSync(filePath, Buffer.alloc(bytes));
  return filePath;
}

async function pack(id, { sandbox, status = "ready", ageDays = 0 }) {
  const source = file(sourcesDir(), `${id}.mp4`, 1000);
  await createJob({ id, sourceType: "fixture", sourceTitle: id, transcript: "x", sandbox, sourceVideoPath: source });
  await updateJob(id, { status });
  const db = await getDb();
  const createdAt = Math.floor(Date.now() / 1000) - ageDays * 86400;
  await db.execute({ sql: "UPDATE jobs SET created_at = ? WHERE id = ?", args: [createdAt, id] });
  await insertClips([
    {
      id: `${id}-clip`,
      jobId: id,
      platform: "tiktok",
      startSec: 0,
      endSec: 10,
      durationSec: 10,
      aspectRatio: "9:16",
      reason: "r",
      hook: "h",
      caption: "c",
      hashtags: [],
      videoPath: file(clipsDir(), `${id}-clip.mp4`, 500),
    },
  ]);
  await insertVoiceEdit({
    id: `${id}-edit`,
    clipId: `${id}-clip`,
    jobId: id,
    platform: "tiktok",
    action: "approve",
    originalCaption: "c",
  });
  return { source, clip: path.join(clipsDir(), `${id}-clip.mp4`) };
}

const oldTest = await pack("old-test", { sandbox: true, ageDays: 30 });
const newTest = await pack("new-test", { sandbox: true, ageDays: 1 });
await pack("running-test", { sandbox: true, status: "clipping" });
const real = await pack("real", { sandbox: false, ageDays: 30 });
// A cached render shared by demo packs is not any pack's file.
const cache = file(sourcesDir(), "fixture-96s.mp4", 2000);

describe("prune-sandbox", () => {
  it("finds finished test packs only, with their files and sizes", async () => {
    const packs = await findPrunable();
    assert.deepEqual(packs.map((item) => item.id).sort(), ["new-test", "old-test"]);
    assert.equal(packs.find((item) => item.id === "old-test").bytes, 1500);
    assert.deepEqual((await findPrunable({ olderThanDays: 7 })).map((item) => item.id), ["old-test"]);
  });

  it("deletes nothing when the count differs from the dry run", async () => {
    await assert.rejects(prune({ expect: 5 }), /Found 2 test packs, expected 5/);
    assert.ok(fs.existsSync(oldTest.source));
    assert.ok(await getJob("old-test"));
  });

  it("deletes the test packs, their files and reviews, and nothing else", async () => {
    assert.deepEqual(await prune({ expect: 2 }), { packs: 2, files: 4, bytes: 3000 });
    for (const gone of [oldTest.source, oldTest.clip, newTest.source, newTest.clip]) assert.equal(fs.existsSync(gone), false);
    assert.equal(await getJob("old-test"), null);
    assert.equal(await getJob("new-test"), null);

    assert.ok(await getJob("running-test"), "a pack still processing stays");
    assert.ok(await getJob("real"), "production packs stay");
    assert.ok(fs.existsSync(real.source) && fs.existsSync(real.clip));
    assert.ok(fs.existsSync(cache), "the shared demo render stays");
    const edits = (await listVoiceEdits(40, null, { includeSandbox: true })).map((edit) => edit.jobId).sort();
    assert.deepEqual(edits, ["real", "running-test"]);
  });
});

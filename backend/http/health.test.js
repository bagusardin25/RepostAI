import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-health-"));
process.env.DATA_DIR = dataDir;
for (const name of ["DATABASE_URL", "SKILLS_DIR", "SOUNDS_DIR", "RENDER_TMP_DIR", "VIDEO_KIT_DIR", "ANTHROPIC_API_KEY"]) delete process.env[name];

const { setClaudeClientForTests } = await import("../pipeline/claude/client.js");
const { createFakeClaude } = await import("../pipeline/claude/fake.js");
const { getDb } = await import("../db/client.js");
const { GET } = await import("./health.js");

after(async () => {
  setClaudeClientForTests(null);
  (await getDb()).close();
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    // Windows can keep the SQLite file locked briefly; a leftover temp dir is harmless.
  }
});

describe("GET /api/health", () => {
  it("reports the database, ffmpeg, the Director provider, Claude, Minds, video-kit and skills", async () => {
    const response = await GET();
    assert.equal(response.status, 200);
    const health = await response.json();
    assert.equal(health.ok, true);
    assert.equal(health.db, true);
    assert.deepEqual(Object.keys(health).sort(), ["claude", "db", "director", "ffmpeg", "minds", "ok", "ports", "skills", "videoKit"]);
    assert.deepEqual(health.director, { provider: "rules" });
    assert.deepEqual(health.minds, { configured: false, ok: false });
    assert.deepEqual(
      Object.keys(health.ffmpeg).filter((key) => key !== "note").sort(),
      ["available", "filters", "missing", "path", "version"],
    );
    assert.equal(typeof health.ffmpeg.available, "boolean");
    assert.ok(Array.isArray(health.ffmpeg.missing));
    assert.deepEqual(health.claude, { configured: false, ok: false, model: "claude-opus-5-5", fallbacks: true, error: null });
    assert.deepEqual(health.videoKit, { configured: false, ok: false, dir: null });
    assert.equal(health.skills.count, 6);
    assert.equal(health.skills.builtin, 6);
    assert.deepEqual(health.skills.errors, []);
  });

  it("never calls the Claude API, even when Claude is configured", async () => {
    const fake = createFakeClaude({});
    setClaudeClientForTests(fake);
    const health = await (await GET()).json();
    assert.equal(health.claude.configured, true);
    assert.equal(health.claude.ok, true);
    assert.equal(fake.calls.length, 0);
  });

  it("names the VIDEO_KIT_DIR it was given and whether it holds a build script", async () => {
    const kit = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-kitdir-"));
    process.env.VIDEO_KIT_DIR = kit;
    try {
      assert.deepEqual((await (await GET()).json()).videoKit, { configured: false, ok: false, dir: kit });
      fs.writeFileSync(path.join(kit, "build.mjs"), "// stub");
      assert.deepEqual((await (await GET()).json()).videoKit, { configured: true, ok: true, dir: kit });
    } finally {
      delete process.env.VIDEO_KIT_DIR;
      fs.rmSync(kit, { recursive: true, force: true });
    }
  });
});

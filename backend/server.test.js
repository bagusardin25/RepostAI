import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Starts the real server (no Claude, a throw-away data folder) and calls its routes over HTTP.
const serverFile = fileURLToPath(new URL("./server.js", import.meta.url));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-server-"));
let child;
let base;
let output = "";

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

before(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const env = { ...process.env, DATA_DIR: dataDir, BACKEND_PORT: String(port), FRONTEND_PORT: "3999", HOST: "127.0.0.1" };
  for (const name of ["PORT", "DATABASE_URL", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_ENABLED", "VIDEO_KIT_DIR", "SKILLS_DIR", "SOUNDS_DIR", "RAILWAY_ENVIRONMENT", "STORYBOARD_APPROVAL"]) {
    delete env[name];
  }
  child = spawn(process.execPath, [serverFile], { cwd: dataDir, env, windowsHide: true });
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  const until = Date.now() + 20_000;
  while (!output.includes("backend  http://") && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(output.includes("backend  http://"), `the server did not start: ${output}`);
});

after(async () => {
  if (child) {
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill();
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 3000))]);
  }
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    // Windows can keep the SQLite file locked briefly; a leftover temp dir is harmless.
  }
});

const call = (route, init) => fetch(base + route, init);
const json = (route, init) => call(route, init).then(async (response) => ({ status: response.status, body: await response.json() }));
const post = (route, body) =>
  json(route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("the server routes", () => {
  it("answers /api/health with the Director provider and Minds", async () => {
    const { status, body } = await json("/api/health");
    assert.equal(status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.skills.count, 6);
    assert.equal(body.claude.configured, false);
    assert.equal(body.minds.configured, false);
    assert.equal(body.director.provider, "rules");
  });

  it("answers 404 for every pre-Director agent route (the Mind is reached through /api/director)", async () => {
    for (const route of ["/api/mind", "/api/mind/history", "/api/mind/messages", "/api/mind/skills", "/api/mind/tenets"]) {
      for (const method of ["GET", "POST"]) {
        assert.equal((await call(route, { method })).status, 404, `${method} ${route}`);
      }
    }
  });

  it("serves the skills, one skill, the sounds and the Director", async () => {
    const skills = await json("/api/skills");
    assert.equal(skills.status, 200);
    assert.equal(skills.body.skills.length, 6);
    assert.equal(skills.body.defaultSkillId, "clean-default");

    const one = await json("/api/skills/hype-reel");
    assert.equal(one.status, 200);
    assert.equal(one.body.skill.id, "hype-reel");
    assert.equal("dir" in one.body.skill, false, "the folder on the server stays private");
    assert.equal((await json("/api/skills/no-such-skill")).status, 404);
    assert.equal((await call("/api/skills/clean-default", { method: "DELETE" })).status, 403, "a built-in skill cannot be deleted");

    const sounds = await json("/api/sounds");
    assert.equal(sounds.status, 200);
    assert.ok(sounds.body.sounds.some((sound) => sound.id === "sfx:whoosh" && sound.origin === "code"));

    const director = await json("/api/director");
    assert.equal(director.status, 200);
    assert.equal(director.body.configured, false);
    assert.equal((await json("/api/director/history")).body.messages.length, 0);
    assert.equal((await json("/api/director/memory")).body.memory.version, 0);
    assert.deepEqual((await json("/api/director/calls")).body.calls, []);
    const chat = await post("/api/director/messages", { text: "hi" });
    assert.equal(chat.status, 400);
    assert.equal(chat.body.error, "Claude is not configured. Set ANTHROPIC_API_KEY to chat with the Director.");
  });

  it("walks the rule routes: add, then delete by id", async () => {
    const added = await post("/api/director/rules", { text: "Keep hooks short", kind: "keep", platform: "all", scope: "hook" });
    assert.equal(added.status, 200);
    const id = added.body.memory.rules[0].id;
    const removed = await json(`/api/director/rules/${id}`, { method: "DELETE" });
    assert.equal(removed.status, 200);
    assert.deepEqual(removed.body.memory.rules, []);
  });

  it("answers 404 for unknown clips and packs on the new routes", async () => {
    assert.equal((await post("/api/clips/nope/re-edit", { hook: "x" })).status, 404);
    assert.equal((await json("/api/clips/nope/edl")).status, 404);
    assert.equal((await post("/api/jobs/nope/render", {})).status, 404);
  });

  it("refuses an unknown skill when a pack is started, and keeps the chosen one on the pack", async () => {
    const refused = await post("/api/jobs", { fixture: true, skillId: "no-such-skill" });
    assert.equal(refused.status, 400);
    assert.equal(refused.body.error, "Unknown skill");

    // a transcript with no video: it is processed in a moment and renders nothing
    const lines = ["[00:00:01] Hello there.", "[00:00:09] This is the second line of the talk."];
    const started = await post("/api/jobs", { transcript: lines.join("\n"), skillId: "hype-reel" });
    assert.equal(started.status, 202);
    assert.equal(started.body.job.skillId, "hype-reel");
    assert.equal(started.body.job.storyboardApproval, false);
    const read = await json(`/api/jobs/${started.body.job.id}`);
    assert.equal(read.status, 200);
    assert.equal(read.body.job.skillId, "hype-reel");
    assert.ok(!("plan" in read.body.job) && !("sourceMeta" in read.body.job));
    // render is only for packs waiting on storyboards
    assert.equal((await post(`/api/jobs/${started.body.job.id}/render`, {})).status, 409);
  });
});

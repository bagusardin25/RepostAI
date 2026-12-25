import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-directorhttp-"));
process.env.DATA_DIR = dataDir;
for (const name of ["DATABASE_URL", "SKILLS_DIR", "SOUNDS_DIR", "RENDER_TMP_DIR", "VIDEO_KIT_DIR", "ANTHROPIC_API_KEY", "CLAUDE_SANDBOX"]) delete process.env[name];

const { setClaudeClientForTests } = await import("../pipeline/claude/client.js");
const { createFakeClaude } = await import("../pipeline/claude/fake.js");
const { directorIdle } = await import("../pipeline/claude/director.js");
const { getDb } = await import("../db/client.js");
const { DELETE, GET, POST } = await import("./director.js");

after(async () => {
  setClaudeClientForTests(null);
  (await getDb()).close();
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    // Windows can keep the SQLite file locked briefly; a leftover temp dir is harmless.
  }
});

const PREVIEW = "https://repostai-git-ts-pack-export-someone.vercel.app";
const base = "http://localhost/api/director";
const get = (suffix = "", origin = "") => GET(new Request(base + suffix, { headers: origin ? { origin } : {} }));
const post = (suffix, body, origin = "") =>
  POST(
    new Request(base + suffix, {
      method: "POST",
      headers: { "content-type": "application/json", ...(origin ? { origin } : {}) },
      body: JSON.stringify(body),
    }),
  );

describe("Director routes without Claude", () => {
  it("reports the status with the tenets, the memory and the usage", async () => {
    const status = await (await get()).json();
    assert.equal(status.configured, false);
    assert.equal(status.model, "claude-opus-5-5");
    assert.ok(status.tenets.length >= 4);
    assert.equal(status.memory.version, 0);
    assert.deepEqual(status.usage24h, { calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheHitRatio: 0 });
    assert.deepEqual(Object.keys(status.efforts).sort(), ["chat", "distill", "drafts", "edit", "followUp", "plan"]);
  });

  it("refuses a chat message with 400 and the plain reason", async () => {
    const response = await post("/messages", { text: "hello" });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, "Claude is not configured. Set ANTHROPIC_API_KEY to chat with the Director.");
    assert.deepEqual((await (await get("/history")).json()).messages, []);
  });

  it("rejects a body that is not JSON", async () => {
    const response = await POST(new Request(`${base}/rules`, { method: "POST", body: "{nope" }));
    assert.equal(response.status, 400);
  });

  it("keeps rules: add, list, a repeated add changes nothing, delete", async () => {
    const rule = { text: "Open on the claim, never on a greeting", kind: "keep", platform: "tiktok", scope: "hook" };
    const added = await post("/rules", rule);
    assert.equal(added.status, 200);
    const { memory } = await added.json();
    assert.equal(memory.rules.length, 1);
    assert.equal(memory.rules[0].source, "manual");
    assert.equal(memory.version, 1);

    await post("/rules", rule);
    const view = await (await get("/memory")).json();
    assert.equal(view.memory.rules.length, 1);
    assert.equal(view.versions.length, 1);

    assert.equal((await post("/rules", { text: "   ", kind: "keep", platform: "all", scope: "x" })).status, 400);

    const id = memory.rules[0].id;
    const removed = await DELETE(new Request(`${base}/rules/${id}`, { method: "DELETE" }), { id });
    assert.equal(removed.status, 200);
    assert.deepEqual((await removed.json()).memory.rules, []);
    const unknown = await DELETE(new Request(`${base}/rules/none`, { method: "DELETE" }), { id: "none" });
    assert.equal(unknown.status, 200, "an unknown id changes nothing");
  });

  it("hides what a preview writes from the production desk", async () => {
    await post("/rules", { text: "Preview only rule", kind: "avoid", platform: "x", scope: "caption" }, PREVIEW);
    const production = await (await get("/memory")).json();
    assert.equal(production.memory.rules.some((rule) => rule.text === "Preview only rule"), false);
    const preview = await (await get("/memory", PREVIEW)).json();
    assert.equal(preview.memory.rules.some((rule) => rule.text === "Preview only rule"), true);
  });
});

describe("Director chat with Claude", () => {
  it("queues the message with 202, answers in the background and records the call", async () => {
    const fake = createFakeClaude({ chatReply: () => "Open on the claim, then show the proof." });
    setClaudeClientForTests(fake);
    try {
      const response = await post("/messages", { text: "How should I open?" });
      assert.equal(response.status, 202);
      const body = await response.json();
      assert.equal(body.ok, true);
      assert.equal(body.queued, true);
      assert.ok(body.messageId);
      await directorIdle();
    } finally {
      setClaudeClientForTests(null);
    }
    const { messages } = await (await get("/history?limit=10")).json();
    assert.deepEqual(messages.map((message) => message.role), ["user", "director"]);
    assert.equal(messages[1].text, "Open on the claim, then show the proof.");
    assert.deepEqual(Object.keys(messages[0]).sort(), ["createdAt", "id", "jobId", "kind", "role", "text"]);

    const { calls } = await (await get("/calls")).json();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].task, "chatReply");
    assert.equal(calls[0].ok, true);
    assert.ok(calls[0].inputTokens > 0);
    const status = await (await get()).json();
    assert.equal(status.usage24h.calls, 1);
  });

  it("rejects an empty message", async () => {
    setClaudeClientForTests(createFakeClaude({}));
    try {
      assert.equal((await post("/messages", { text: "  " })).status, 400);
    } finally {
      setClaudeClientForTests(null);
    }
  });
});

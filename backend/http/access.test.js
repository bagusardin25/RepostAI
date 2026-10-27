import { after, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-access-"));
process.env.DATA_DIR = dataDir;
delete process.env.DATABASE_URL;
delete process.env.MINDS_BUILDER_API_KEY;

const { createJob, getDb, getJob, updateJob } = await import("../db/client.js");
const { newOwnerKey } = await import("../lib/access.js");
const { POST: createJobRoute } = await import("./jobs.js");
const { DELETE: deleteJobRoute, POST: retryJobRoute } = await import("./job.js");
const { GET: mindRoute, POST: mindPostRoute, publicMindDesk } = await import("./mind.js");
const { POST: watchPostRoute } = await import("./watch.js");
const { GET: accessRoute } = await import("./access.js");
const { GET: healthRoute } = await import("./health.js");

const API = "http://127.0.0.1:4000";
const PREVIEW = "https://repostai-git-ts-pack-export-bagusardinp-3679s-projects.vercel.app";
const OPERATOR = "test-operator-key";

after(async () => {
  (await getDb()).close();
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    // Windows can keep the SQLite file locked briefly; a leftover temp dir is harmless.
  }
});

function request(method, urlPath, { headers = {}, body } = {}) {
  return new Request(`${API}${urlPath}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function production() {
  process.env.NODE_ENV = "production";
  process.env.OPERATOR_KEY = OPERATOR;
}

beforeEach(production);

async function seedJob(id, { sandbox = false, ownerKeyHash = null, status = "ready" } = {}) {
  await createJob({ id, sourceType: "fixture", sourceTitle: id, transcript: "x", sandbox, ownerKeyHash });
  await updateJob(id, { status });
}

describe("operator key", () => {
  it("reports whether this request holds it", async () => {
    assert.deepEqual(await (await accessRoute(request("GET", "/api/access"))).json(), {
      operator: false,
      operatorKeyRequired: true,
    });
    const withKey = request("GET", "/api/access", { headers: { "x-operator-key": OPERATOR } });
    assert.equal((await (await accessRoute(withKey)).json()).operator, true);
    const wrongKey = request("GET", "/api/access", { headers: { "x-operator-key": "guess" } });
    assert.equal((await (await accessRoute(wrongKey)).json()).operator, false);
  });

  it("closes operator actions in production when no key is set, and opens them locally", async () => {
    delete process.env.OPERATOR_KEY;
    assert.equal((await (await accessRoute(request("GET", "/api/access"))).json()).operator, false);
    process.env.NODE_ENV = "development";
    assert.equal((await (await accessRoute(request("GET", "/api/access"))).json()).operator, true);
  });

  it("guards every Mind change and channel watch", async () => {
    for (const urlPath of ["/api/mind/messages", "/api/mind/skills", "/api/mind/tenets"]) {
      const response = await mindPostRoute(request("POST", urlPath, { body: { text: "hi", skillId: "s" } }));
      assert.equal(response.status, 403, urlPath);
    }
    for (const urlPath of ["/api/watch", "/api/watch/poll"]) {
      const response = await watchPostRoute(request("POST", urlPath, { body: { channelUrl: "@nasa", enabled: true } }));
      assert.equal(response.status, 403, urlPath);
    }
    // With the key, the request gets past the guard (and fails later: no Minds key in tests).
    const allowed = await mindPostRoute(
      request("POST", "/api/mind/messages", { headers: { "x-operator-key": OPERATOR }, body: { text: "hi" } }),
    );
    assert.equal(allowed.status, 400);
  });
});

describe("Mind details", () => {
  const desk = {
    configured: true,
    ok: true,
    mind: { mindId: "m1", name: "RepostAI", email: "mind@example.test", walletAddress: "0xabc", telegramBotId: "42" },
    circle: [{ email: "person@example.test", name: "Person" }],
  };

  it("leaves out the email, wallet, Telegram bot and circle for visitors", () => {
    const shown = publicMindDesk(desk);
    assert.equal(shown.mind.email, null);
    assert.equal(shown.mind.walletAddress, null);
    assert.equal(shown.mind.telegramBotId, null);
    assert.deepEqual(shown.circle, []);
    assert.equal(shown.circleCount, 1);
    assert.equal(shown.mind.name, "RepostAI");
  });

  it("answers the Mind desk without a Minds key and without private fields", async () => {
    const body = await (await mindRoute(request("GET", "/api/mind"))).json();
    assert.equal(body.configured, false);
    assert.deepEqual(body.circle, []);
  });

  it("keeps the Mind's email and wallet out of the health check", async () => {
    const body = await (await healthRoute()).json();
    assert.equal("mindEmail" in body.minds, false);
    assert.equal("walletAddress" in body.minds, false);
    assert.ok("freeMB" in body.disk);
  });
});

describe("deleting a pack", () => {
  it("hands the owner key only to the browser that starts the pack, and stores its hash", async () => {
    // A transcript-only pack has no video, so it runs without ffmpeg.
    const transcript = Array.from({ length: 30 }, (_, i) => `[00:00:${String(i * 2).padStart(2, "0")}] line ${i} about the idea`).join("\n");
    const response = await createJobRoute(request("POST", "/api/jobs", { body: { transcript, title: "Talk" } }));
    const body = await response.json();
    assert.equal(response.status, 202);
    assert.match(body.ownerKey, /^[\w-]{32}$/);
    assert.equal("ownerKeyHash" in body.job, false, "the hash never leaves the server");
    assert.match((await getJob(body.job.id)).ownerKeyHash, /^[0-9a-f]{64}$/);

    // The pack runs in the background; let it finish before the database closes.
    let job = null;
    for (let waited = 0; waited < 120_000; waited += 250) {
      job = await getJob(body.job.id);
      if (job.status === "ready" || job.status === "failed") break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.equal(job.status, "ready");
    assert.equal(job.analyzer, "fallback");
    assert.equal(job.analyzerNote, "No Minds API key is set on the server.", "a fallback says why");
  });

  it("lets the owner delete, and refuses anyone else", async () => {
    const owner = newOwnerKey();
    await seedJob("owned", { ownerKeyHash: owner.hash });
    const stranger = await deleteJobRoute(request("DELETE", "/api/jobs/owned"), { id: "owned" });
    assert.equal(stranger.status, 403);
    const wrong = await deleteJobRoute(request("DELETE", "/api/jobs/owned", { headers: { "x-owner-key": "nope" } }), {
      id: "owned",
    });
    assert.equal(wrong.status, 403);
    assert.ok(await getJob("owned"));

    const ok = await deleteJobRoute(request("DELETE", "/api/jobs/owned", { headers: { "x-owner-key": owner.key } }), {
      id: "owned",
    });
    assert.equal(ok.status, 200);
    assert.equal(await getJob("owned"), null);
  });

  it("lets only the operator delete a pack with no owner", async () => {
    await seedJob("ownerless");
    assert.equal((await deleteJobRoute(request("DELETE", "/api/jobs/ownerless"), { id: "ownerless" })).status, 403);
    const ok = await deleteJobRoute(
      request("DELETE", "/api/jobs/ownerless", { headers: { "x-operator-key": OPERATOR } }),
      { id: "ownerless" },
    );
    assert.equal(ok.status, 200);
  });

  it("lets a pull request preview delete its own test packs, never production ones", async () => {
    await seedJob("test-pack", { sandbox: true });
    await seedJob("real-pack");
    const preview = { origin: PREVIEW };
    assert.equal(
      (await deleteJobRoute(request("DELETE", "/api/jobs/real-pack", { headers: preview }), { id: "real-pack" })).status,
      403,
    );
    assert.equal(
      (await deleteJobRoute(request("DELETE", "/api/jobs/test-pack", { headers: preview }), { id: "test-pack" })).status,
      200,
    );
  });
});

describe("retrying a pack", () => {
  it("only retries a failed pack", async () => {
    await seedJob("done-pack", { status: "ready" });
    const response = await retryJobRoute(request("POST", "/api/jobs/done-pack"), { id: "done-pack" });
    assert.equal(response.status, 409);
  });
});

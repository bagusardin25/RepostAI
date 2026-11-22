import { after, afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-minds-"));
process.env.DATA_DIR = dataDir;
for (const name of ["DATABASE_URL", "SKILLS_DIR", "DIRECTOR_PROVIDER", "MINDS_MIND_ID", "DEFAULT_SKILL_ID"]) delete process.env[name];

const { getDb } = await import("../../db/client.js");
const { listDirectorMessages } = await import("../../db/director.js");
const { mindsConfigured, mindsHealth, setMindsClientForTests } = await import("./client.js");
const { buildPackPrompt, buildReviewMemoryMessage, parseFollowUp } = await import("./tasks.js");
const director = await import("../claude/director.js");
const { setClaudeClientForTests } = await import("../claude/client.js");
const { createFakeClaude } = await import("../claude/fake.js");
const { FIXTURE_DURATION_SEC, FIXTURE_TITLE, FIXTURE_TRANSCRIPT } = await import("../fixture.js");
const { CATALOGUE, PACK_PLAN, DRAFTS } = await import("../claude/test-fixtures.js");

after(async () => {
  setMindsClientForTests(null);
  (await getDb()).close();
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    // Windows can keep the SQLite file locked briefly.
  }
});

afterEach(() => {
  setMindsClientForTests(null);
  setClaudeClientForTests(null);
  delete process.env.DIRECTOR_PROVIDER;
});

/** A stand-in for the minds-client-lib client: `replyFor(messageText, n)` returns the Mind's text, or null (no reply). */
function fakeMinds(replyFor) {
  const sent = [];
  let fingerprint = 0;
  return {
    sent,
    listMinds: async () => [{ mindId: "mind-1", name: "Test Mind", isEnabled: true }],
    ensureConversation: async () => ({ alias: "main" }),
    getLatestHistoryFingerprint: async () => `f${fingerprint}`,
    sendMessage: async ({ messageText }) => {
      sent.push(messageText);
    },
    waitForReply: async ({ sentMessageText }) => {
      const text = await replyFor(sentMessageText, sent.length);
      if (text == null) return { timedOut: true };
      fingerprint += 1;
      return { timedOut: false, reply: { messageText: text, fingerprint: `f${fingerprint}` } };
    },
    getCognitionBalance: async () => ({ cognition: 42 }),
    getHistory: async () => [],
  };
}

const PACK = (jobId) => ({ jobId, title: FIXTURE_TITLE, durationSec: FIXTURE_DURATION_SEC, transcript: FIXTURE_TRANSCRIPT, catalogue: CATALOGUE, skillId: null, frames: [], reuseSaved: false, sandbox: false });
const MIND_PACK_REPLY = `<p>${JSON.stringify({ ...PACK_PLAN, artifacts: DRAFTS })}</p>`;

describe("Director provider", () => {
  it("is rules with no key, Claude when Claude is set, Minds when only a Mind is set; DIRECTOR_PROVIDER wins", () => {
    assert.equal(director.directorProvider({}), "rules");
    assert.equal(mindsConfigured(), false, "never configured inside node --test without a fake");
    setMindsClientForTests(fakeMinds(() => "ok"));
    assert.equal(director.directorProvider({}), "minds");
    setClaudeClientForTests(createFakeClaude({}));
    assert.equal(director.directorProvider({}), "claude");
    assert.equal(director.directorProvider({ DIRECTOR_PROVIDER: "minds" }), "minds");
    assert.equal(director.directorProvider({ DIRECTOR_PROVIDER: "rules" }), "rules");
  });
});

describe("Director on Minds", () => {
  it("plans the pack and writes the drafts in one Mind turn, with skills from the catalogue", async () => {
    const fake = fakeMinds((text) => (text.includes("Return ONLY JSON") ? MIND_PACK_REPLY : null));
    setMindsClientForTests(fake);
    assert.equal(director.directorPlans({}), true);
    const [pack, drafts] = await Promise.all([director.directorPlanPack(PACK("minds-pack-1")), director.directorWriteDrafts(PACK("minds-pack-1"))]);
    assert.equal(fake.sent.length, 1, "one turn shared by the plan and the drafts");
    assert.equal(pack.planner, "minds");
    assert.deepEqual(pack.plan.clips.map((clip) => clip.platform).sort(), ["instagram", "tiktok", "x"]);
    const ids = new Set(CATALOGUE.map((skill) => skill.id));
    assert.ok(pack.plan.clips.every((clip) => ids.has(clip.skillId)));
    assert.equal(drafts.planner, "minds");
    assert.ok(drafts.artifacts.xThread.tweets.length > 0);
    assert.match(fake.sent[0], /Choose the edit style of each clip/);
    assert.match(fake.sent[0], /NEVER publish/);
  });

  it("falls back to the rules with a plain note when the Mind does not answer", async () => {
    setMindsClientForTests(fakeMinds(() => null));
    const pack = await director.directorPlanPack(PACK("minds-pack-2"));
    assert.equal(pack.planner, "fallback");
    assert.match(pack.note, /^The Mind could not plan this pack \(the Mind did not reply with clip packages/);
    assert.equal(pack.plan.clips.length, 3);
    const drafts = await director.directorWriteDrafts(PACK("minds-pack-2"));
    assert.equal(drafts.planner, "fallback");
  });

  it("writes the follow-up as a Mind turn and keeps preview packs out of the conversation", async () => {
    const fake = fakeMinds(() => '{"reminder":"Kept your short hooks.","nextMove":"Review the X clip first."}');
    setMindsClientForTests(fake);
    const done = await director.directorFollowUp({ jobId: "minds-job-3", title: "T", platforms: ["tiktok"], sandbox: false });
    assert.deepEqual(done, { reminder: "Kept your short hooks.", nextMove: "Review the X clip first." });
    await director.directorFollowUp({ jobId: "minds-job-4", title: "T", platforms: ["tiktok"], sandbox: true });
    assert.equal(fake.sent.length, 1);
  });

  it("answers the Director chat through the Mind", async () => {
    setMindsClientForTests(fakeMinds((text) => (text === "What should I post next?" ? "<p>Post the X clip first.</p>" : null)));
    await director.sendDirectorMessage("What should I post next?");
    await director.directorIdle();
    const rows = await listDirectorMessages({ limit: 10 });
    assert.equal(rows.at(-1).role, "director");
    assert.equal(rows.at(-1).text, "Post the X clip first.");
  });

  it("reports the Mind on the status and health", async () => {
    setMindsClientForTests(fakeMinds(() => "ok"));
    const health = await mindsHealth();
    assert.deepEqual({ ok: health.ok, name: health.name, cognition: health.cognition, mindCount: health.mindCount }, { ok: true, name: "Test Mind", cognition: 42, mindCount: 1 });
    const status = await director.directorStatus();
    assert.equal(status.provider, "minds");
    assert.equal(status.configured, true);
    assert.equal(status.model, "Minds · Test Mind");
  });
});

describe("Minds prompts", () => {
  it("fixes the skill when the creator chose one, and never quotes reviewed words", () => {
    assert.match(buildPackPrompt({ ...PACK("p"), skillId: "hype-reel" }), /use "skillId": "hype-reel" for every clip/);
    const message = buildReviewMemoryMessage({ title: "V", platform: "x", action: "edit", originalHook: "A very specific hook line", editedHook: "Shorter hook", note: "less hype" });
    assert.doesNotMatch(message, /A very specific hook line|Shorter hook/);
    assert.match(message, /Creator note: less hype/);
    assert.deepEqual(parseFollowUp("not json", { reminder: "r", nextMove: "n" }), { reminder: "not json", nextMove: "n" });
  });
});

import { after, afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-director-"));
process.env.DATA_DIR = dataDir;
for (const name of ["DATABASE_URL", "SKILLS_DIR", "SOUNDS_DIR", "RENDER_TMP_DIR", "VIDEO_KIT_DIR", "DEFAULT_SKILL_ID", "CLAUDE_SANDBOX"]) delete process.env[name];

const { createJob, getDb, insertClips, insertVoiceEdit, updateClipReview } = await import("../../db/client.js");
const { listDirectorCalls, listDirectorMessages } = await import("../../db/director.js");
const { setClaudeClientForTests, getLastAuthError } = await import("./client.js");
const { createFakeClaude, AnthropicErrors: Anthropic } = await import("./fake.js");
const { getStyleMemory, saveStyleMemory } = await import("./memory.js");
const { resetClaudeQueue } = await import("./tasks.js");
const director = await import("./director.js");
const { FIXTURE_DURATION_SEC, FIXTURE_TITLE, FIXTURE_TRANSCRIPT } = await import("../fixture.js");
const { CATALOGUE, PACK_PLAN, DRAFTS, EDIT_PLAN, sampleClipInput } = await import("./test-fixtures.js");

after(async () => {
  setClaudeClientForTests(null);
  (await getDb()).close();
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    // Windows can keep the SQLite file locked briefly; a leftover temp dir is harmless.
  }
});

beforeEach(() => resetClaudeQueue());
afterEach(() => {
  setClaudeClientForTests(null);
  delete process.env.CLAUDE_SANDBOX;
  director.setDirectorSources({ listClipEdits: async () => [] });
});

const PACK = { jobId: "pack-1", title: FIXTURE_TITLE, durationSec: FIXTURE_DURATION_SEC, transcript: FIXTURE_TRANSCRIPT, catalogue: CATALOGUE, skillId: null, frames: [], reuseSaved: false, sandbox: false };

describe("directorConfigured", () => {
  it("is false inside node --test without a fake, true with one", () => {
    assert.equal(director.directorConfigured({ sandbox: false }), false);
    setClaudeClientForTests(createFakeClaude({}));
    assert.equal(director.directorConfigured({ sandbox: false }), true);
    assert.equal(director.directorConfigured({ sandbox: true }), true);
  });

  it("turns preview packs off with CLAUDE_SANDBOX=off but keeps production on", () => {
    setClaudeClientForTests(createFakeClaude({}));
    const env = { CLAUDE_SANDBOX: "off" };
    assert.equal(director.directorConfigured({ sandbox: true }, env), false);
    assert.equal(director.directorConfigured({ sandbox: false }, env), true);
    assert.equal(director.directorConfigured({ sandbox: true }, { CLAUDE_SANDBOX: "on" }), true);
  });

  it("is false for an environment with no credentials, whatever the sandbox", () => {
    assert.equal(director.directorConfigured({ sandbox: false }, { ANTHROPIC_API_KEY: "" }), false);
  });
});

describe("directorStatus", () => {
  it("reports the model, efforts, tenets, memory and 24-hour usage", async () => {
    setClaudeClientForTests(createFakeClaude({}));
    const status = await director.directorStatus();
    assert.equal(status.configured, true);
    assert.equal(status.ok, true);
    assert.equal(status.error, null);
    assert.equal(status.model, "claude-opus-5-5");
    assert.equal(status.fallbacks, true);
    assert.deepEqual(status.efforts, { plan: "high", edit: "high", drafts: "high", distill: "medium", followUp: "low", chat: "medium" });
    assert.equal(status.tenets.length, 4);
    assert.equal(status.memory.version >= 0, true);
    assert.deepEqual(Object.keys(status.usage24h), ["calls", "inputTokens", "outputTokens", "cacheReadTokens", "cacheHitRatio"]);
  });

  it("is not configured without a client and never constructs one", async () => {
    const status = await director.directorStatus();
    assert.equal(status.configured, false);
    assert.equal(status.ok, false);
  });

  it("shows an authentication failure until a call works again", async () => {
    setClaudeClientForTests(createFakeClaude({ planPack: () => new Anthropic.AuthenticationError(401, {}, "bad key", new Headers()) }));
    await director.directorPlanPack(PACK);
    assert.notEqual(getLastAuthError(), null);
    const failed = await director.directorStatus();
    assert.equal(failed.ok, false);
    assert.match(failed.error, /rejected the API credentials/);
    resetClaudeQueue();
    setClaudeClientForTests(createFakeClaude({ planPack: () => PACK_PLAN }));
    await director.directorPlanPack({ ...PACK, jobId: "pack-auth-2" });
    assert.equal((await director.directorStatus()).error, null);
  });
});

describe("directorPlanPack", () => {
  it("uses Claude when configured and records the call with its token counts", async () => {
    const fake = createFakeClaude({ planPack: () => PACK_PLAN }, { usage: { input_tokens: 2000, output_tokens: 700, cache_creation_input_tokens: 1500, cache_read_input_tokens: 0 } });
    setClaudeClientForTests(fake);
    const result = await director.directorPlanPack({ ...PACK, jobId: "pack-claude" });
    assert.equal(result.planner, "claude");
    assert.equal(result.plan.clips.length, 3);
    const [row] = await listDirectorCalls({ limit: 1 });
    assert.deepEqual(
      [row.task, row.model, row.effort, row.ok, row.stopReason, row.inputTokens, row.outputTokens, row.cacheCreationTokens, row.cacheReadTokens, row.jobId],
      ["planPack", "claude-opus-5-5", "high", true, "end_turn", 2000, 700, 1500, 0, "pack-claude"],
    );
  });

  it("records a failed call with its error kind and still returns a full plan", async () => {
    setClaudeClientForTests(createFakeClaude({ planPack: () => ({ stop_reason: "refusal", stop_details: { type: "refusal", category: "cyber", explanation: "" }, content: [] }) }));
    const result = await director.directorPlanPack({ ...PACK, jobId: "pack-refused" });
    assert.equal(result.planner, "fallback");
    assert.match(result.note, /declined this request \(cyber\)/);
    assert.equal(result.plan.clips.length, 3);
    const [row] = await listDirectorCalls({ limit: 1 });
    assert.deepEqual([row.ok, row.errorKind, row.stopReason], [false, "refusal", "refusal"]);
  });

  it("labels the no-key path and makes no call", async () => {
    const result = await director.directorPlanPack({ ...PACK, jobId: "pack-nokey" });
    assert.equal(result.planner, "fallback");
    assert.equal(result.note, "No Claude API key: moments picked by rule and edited by the clean-default skill.");
    assert.equal(result.plan.clips.length, 3);
  });

  it("treats a preview pack as not configured when CLAUDE_SANDBOX=off, and a production pack as configured", async () => {
    const fake = createFakeClaude({ planPack: () => PACK_PLAN });
    setClaudeClientForTests(fake);
    process.env.CLAUDE_SANDBOX = "off";
    const preview = await director.directorPlanPack({ ...PACK, jobId: "pack-preview", sandbox: true });
    assert.equal(preview.planner, "fallback");
    assert.equal(preview.note, "Claude is off for preview packs.");
    assert.equal(fake.calls.length, 0);
    const production = await director.directorPlanPack({ ...PACK, jobId: "pack-prod" });
    assert.equal(production.planner, "claude");
    assert.equal(fake.calls.length, 1);
  });

  it("gives preview packs Claude when CLAUDE_SANDBOX is not off", async () => {
    const fake = createFakeClaude({ planPack: () => PACK_PLAN });
    setClaudeClientForTests(fake);
    assert.equal((await director.directorPlanPack({ ...PACK, jobId: "pack-sb", sandbox: true })).planner, "claude");
  });

  it("clamps windows to the chosen skill's length range read from the registry", async () => {
    const plan = { ...PACK_PLAN, clips: PACK_PLAN.clips.map((clip) => ({ ...clip, startSec: 0, endSec: 60, skillId: "punchy-talking-head" })) };
    setClaudeClientForTests(createFakeClaude({ planPack: () => plan }));
    const result = await director.directorPlanPack({ ...PACK, jobId: "pack-range", catalogue: CATALOGUE });
    const tiktok = result.plan.clips.find((clip) => clip.platform === "tiktok");
    assert.ok(tiktok.endSec - tiktok.startSec <= 35, `tiktok window ${tiktok.endSec - tiktok.startSec}s`);
  });

  it("falls back to the skill of the creator's latest re-edit on that platform", async () => {
    director.setDirectorSources({
      listClipEdits: async () => [
        { clipId: "c-new", platform: "tiktok", request: JSON.stringify({ skillId: "hype-reel" }) },
        { clipId: "c-old", platform: "tiktok", request: JSON.stringify({ skillId: "cinematic-story" }) },
        { clipId: "c-x", platform: "x", request: { hook: "only a title change" } },
      ],
    });
    const result = await director.directorPlanPack({ ...PACK, jobId: "pack-recent", catalogue: [...CATALOGUE, { id: "cinematic-story", name: "Cinematic", description: "d", bestFor: ["vlog"] }] });
    const bySkill = Object.fromEntries(result.plan.clips.map((clip) => [clip.platform, clip.skillId]));
    assert.deepEqual(bySkill, { tiktok: "hype-reel", instagram: "clean-default", x: "clean-default" });
  });
});

describe("directorWriteDrafts", () => {
  it("sends the same cached blocks as planPack even when the style memory changed in between", async () => {
    const fake = createFakeClaude({ planPack: () => PACK_PLAN, writeDrafts: () => DRAFTS });
    setClaudeClientForTests(fake);
    await director.directorPlanPack({ ...PACK, jobId: "pack-cache" });
    await saveStyleMemory({ rules: [{ text: "A rule saved mid-pack.", kind: "keep", platform: "all", scope: "other", evidence: 1 }] }, { source: "claude" });
    const drafts = await director.directorWriteDrafts({ ...PACK, jobId: "pack-cache" });
    assert.equal(drafts.planner, "claude");
    const [pack, second] = fake.calls;
    assert.equal(JSON.stringify(pack.system), JSON.stringify(second.system));
    assert.equal(JSON.stringify(pack.messages[0].content[0]), JSON.stringify(second.messages[0].content[0]));
  });

  it("falls back to transcript drafts without a client", async () => {
    const result = await director.directorWriteDrafts({ ...PACK, jobId: "pack-drafts-nokey" });
    assert.equal(result.planner, "fallback");
    assert.ok(result.artifacts.tiktokScript.lines.length > 0);
  });
});

describe("directorPlanEdits", () => {
  it("passes the clips to Claude and returns one plan each", async () => {
    setClaudeClientForTests(createFakeClaude({ planEdits: () => EDIT_PLAN }));
    const result = await director.directorPlanEdits({ jobId: "pack-edit", title: "V", sourceSize: { width: 1280, height: 720 }, clips: [sampleClipInput("tiktok")], instructions: null, previousPlans: null });
    assert.deepEqual(result.planners, ["claude"]);
    assert.equal(result.plans[0].platform, "tiktok");
  });

  it("uses the rule-based plan without a client", async () => {
    const result = await director.directorPlanEdits({ jobId: "pack-edit2", title: "V", clips: [sampleClipInput("x")] });
    assert.deepEqual(result.planners, ["fallback"]);
    assert.match(result.plans[0].notes, /without Claude/);
  });
});

describe("directorFollowUp", () => {
  it("returns reminder and nextMove, and adds the note to the conversation", async () => {
    setClaudeClientForTests(createFakeClaude({ writeFollowUp: () => ({ reminder: "Used your short hooks.", nextMove: "Review the three clips." }) }));
    const result = await director.directorFollowUp({ jobId: "pack-fu", title: "My video", platforms: ["tiktok"], skills: ["clean-default"], reuseSaved: false, sandbox: false });
    assert.deepEqual(result, { reminder: "Used your short hooks.", nextMove: "Review the three clips." });
    const [message] = (await listDirectorMessages({ limit: 5, kinds: ["follow_up"] })).slice(-1);
    assert.equal(message.jobId, "pack-fu");
    assert.equal(message.text, "Used your short hooks. Review the three clips.");
    assert.equal(message.role, "director");
  });

  it("sends nothing to Claude for a sandbox pack and files the note under the sandbox", async () => {
    const fake = createFakeClaude({ writeFollowUp: () => ({ reminder: "r", nextMove: "n" }) });
    setClaudeClientForTests(fake);
    const result = await director.directorFollowUp({ jobId: "pack-fu-sb", title: "Preview", platforms: [], skills: [], sandbox: true });
    assert.match(result.reminder, /ready/);
    assert.equal(fake.calls.length, 0);
    const production = await director.directorHistory({ limit: 100 });
    assert.equal(production.some((message) => message.jobId === "pack-fu-sb"), false);
    const preview = await director.directorHistory({ limit: 100, includeSandbox: true });
    assert.equal(preview.some((message) => message.jobId === "pack-fu-sb"), true);
  });
});

describe("recordReview and maybeDistill", () => {
  const HOOK = "Stop posting the same video everywhere you possibly can";

  async function seedPack(id, { sandbox = false } = {}) {
    await createJob({ id, sourceType: "fixture", sourceTitle: `Pack ${id}`, transcript: "x", sandbox });
    const clips = ["tiktok", "instagram"].map((platform) => ({ id: `${id}-${platform}`, jobId: id, platform, startSec: 0, endSec: 10, durationSec: 10, aspectRatio: "9:16", reason: "r", hook: HOOK, caption: "A caption of several words", hashtags: [], videoPath: null }));
    await insertClips(clips);
    return clips;
  }

  it("adds an event line that describes the style and never quotes the reviewed words", async () => {
    const message = await director.recordReview({
      job: { id: "j", sourceTitle: "My video", sandbox: false },
      clip: { platform: "tiktok", hook: HOOK, caption: "A caption of several words" },
      action: "edit",
      before: { hook: HOOK, caption: "A caption of several words" },
      after: { hook: "Stop posting everywhere", caption: "Short" },
      notes: "tighter",
    });
    assert.equal(message.role, "event");
    assert.equal(message.kind, "pack_event");
    assert.match(message.text, /^You edited the tiktok clip of "My video": cut the hook from 9 to 3 words and cut the caption from 5 to 1 words\. Your note: tighter$/);
    assert.equal(message.text.includes("possibly can"), false);
    assert.equal(message.sandbox, false);
  });

  it("marks reviews of sandbox packs as sandbox rows", async () => {
    const message = await director.recordReview({ job: { id: "j2", sourceTitle: "Preview", sandbox: true }, clip: { platform: "x", hook: "h", caption: "c" }, action: "approve" });
    assert.equal(message.sandbox, true);
    assert.match(message.text, /^You approved the x clip of "Preview"/);
  });

  it("waits until every clip of the pack is reviewed, then distills", async () => {
    const clips = await seedPack("distill-pack");
    for (const clip of clips) {
      await insertVoiceEdit({ id: `ve-${clip.id}`, clipId: clip.id, jobId: "distill-pack", platform: clip.platform, action: "approve", originalCaption: clip.caption, originalHook: HOOK, note: null });
    }
    const style = { rules: [{ text: "Keep hooks under ten words.", kind: "keep", platform: "all", scope: "hook", evidence: 2 }], skillPreferences: [], summary: "Short.", changes: ["Shorter hooks.", "Fewer intros.", "Plain captions."] };
    const fake = createFakeClaude({ distillStyle: () => style });
    setClaudeClientForTests(fake);

    const waiting = await director.maybeDistill({ jobId: "distill-pack", sandbox: false });
    assert.deepEqual(waiting, { distilled: false, reason: "clips still waiting for review" });
    assert.equal(fake.calls.length, 0);

    for (const clip of clips) await updateClipReview(clip.id, { status: "approved" });
    const before = await getStyleMemory();
    const done = await director.maybeDistill({ jobId: "distill-pack", sandbox: false });
    assert.equal(done.distilled, true);
    assert.equal(done.memory.version, before.version + 1);
    assert.equal((await getStyleMemory()).rules.some((rule) => rule.text === "Keep hooks under ten words."), true);
  });

  it("never writes production memory for a sandbox pack", async () => {
    const clips = await seedPack("distill-sandbox", { sandbox: true });
    for (const clip of clips) {
      await insertVoiceEdit({ id: `ve-${clip.id}`, clipId: clip.id, jobId: "distill-sandbox", platform: clip.platform, action: "reject", originalCaption: clip.caption, originalHook: HOOK, note: "too long" });
      await updateClipReview(clip.id, { status: "rejected" });
    }
    setClaudeClientForTests(createFakeClaude({ distillStyle: () => ({ rules: [{ text: "Sandbox lesson only.", kind: "avoid", platform: "all", scope: "pacing", evidence: 1 }], skillPreferences: [], summary: "", changes: ["a", "b", "c"] }) }));
    const production = await getStyleMemory({ sandbox: false });
    const result = await director.maybeDistill({ jobId: "distill-sandbox", sandbox: true });
    assert.equal(result.distilled, true);
    assert.deepEqual(await getStyleMemory({ sandbox: false }), production);
    assert.equal((await getStyleMemory({ sandbox: true })).rules.some((rule) => rule.text === "Sandbox lesson only."), true);
  });

  it("skips distilling when Claude is off for preview packs, and never throws", async () => {
    setClaudeClientForTests(createFakeClaude({ distillStyle: () => new Error("x") }));
    process.env.CLAUDE_SANDBOX = "off";
    assert.deepEqual(await director.maybeDistill({ jobId: "distill-sandbox", sandbox: true }), { distilled: false, reason: "Claude is off" });
    delete process.env.CLAUDE_SANDBOX;
    assert.equal((await director.maybeDistill({ jobId: "no-such-pack", sandbox: false })).distilled, false);
  });
});

describe("Director chat", () => {
  it("answers 400 without Claude, and for an empty message", async () => {
    await assert.rejects(director.sendDirectorMessage("hello"), (error) => error.status === 400 && /Claude is not configured\. Set ANTHROPIC_API_KEY to chat with the Director\./.test(error.message));
    setClaudeClientForTests(createFakeClaude({}));
    await assert.rejects(director.sendDirectorMessage("   "), (error) => error.status === 400 && error.code === "empty");
  });

  it("stores the message, replies in the background and lists both in history", async () => {
    setClaudeClientForTests(createFakeClaude({ chatReply: () => "Shorter hooks win on TikTok." }));
    const { messageId } = await director.sendDirectorMessage("What hook length is best?");
    assert.equal(typeof messageId, "string");
    await director.directorIdle();
    const history = await director.directorHistory({ limit: 10 });
    const [question, answer] = history.slice(-2);
    assert.deepEqual([question.id, question.role, question.text], [messageId, "user", "What hook length is best?"]);
    assert.deepEqual([answer.role, answer.kind, answer.text], ["director", "chat", "Shorter hooks win on TikTok."]);
    assert.equal("error" in answer, false);
  });

  it("stores an error row when the reply fails", async () => {
    setClaudeClientForTests(createFakeClaude({ chatReply: () => new Anthropic.RateLimitError(429, {}, "slow", new Headers()) }));
    await director.sendDirectorMessage("Are you there?");
    await director.directorIdle();
    const [last] = (await director.directorHistory({ limit: 10 })).slice(-1);
    assert.equal(last.role, "director");
    assert.equal(last.error, "rate_limit");
    assert.match(last.text, /rate limited/);
  });

  it("hides preview conversations from production and shows both to previews", async () => {
    setClaudeClientForTests(createFakeClaude({ chatReply: () => "sandbox answer" }));
    await director.sendDirectorMessage("from a preview", { sandbox: true });
    await director.directorIdle();
    assert.equal((await director.directorHistory({ limit: 100 })).some((message) => message.text === "from a preview"), false);
    const preview = await director.directorHistory({ limit: 100, includeSandbox: true });
    assert.equal(preview.some((message) => message.text === "sandbox answer"), true);
  });
});

describe("Director page data", () => {
  it("adds and deletes a rule and lists versions", async () => {
    const added = await director.addDirectorRule({ text: "Never open on a greeting.", kind: "avoid", platform: "all", scope: "moment" });
    const rule = added.rules.find((item) => item.text === "Never open on a greeting.");
    assert.equal(rule.source, "manual");
    const view = await director.directorMemoryView();
    assert.equal(view.memory.version, added.version);
    assert.equal(view.versions[0].version, added.version);
    const after = await director.deleteDirectorRule(rule.id);
    assert.equal(after.rules.some((item) => item.id === rule.id), false);
  });

  it("lists calls newest first", async () => {
    const calls = await director.directorCalls({ limit: 3 });
    assert.ok(calls.length >= 1);
    assert.ok(calls.every((call, index) => index === 0 || calls[index - 1].createdAt >= call.createdAt));
  });
});

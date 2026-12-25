import { after, afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-tasks-"));
process.env.DATA_DIR = dataDir;
for (const name of ["DATABASE_URL", "SKILLS_DIR", "SOUNDS_DIR", "RENDER_TMP_DIR", "VIDEO_KIT_DIR", "DEFAULT_SKILL_ID"]) delete process.env[name];

const { createJob, getDb, insertClips, insertVoiceEdit } = await import("../../db/client.js");
const { listDirectorMessages, insertDirectorMessage } = await import("../../db/director.js");
const { setClaudeClientForTests } = await import("./client.js");
const { createFakeClaude, AnthropicErrors: Anthropic } = await import("./fake.js");
const { getStyleMemory, saveStyleMemory, addRule } = await import("./memory.js");
const { FIXTURE_DURATION_SEC, FIXTURE_TITLE, FIXTURE_TRANSCRIPT } = await import("../fixture.js");
const { buildVoiceMemory } = await import("../voice.js");
const { fallbackArtifacts } = await import("../artifacts.js");
const tasks = await import("./tasks.js");
const fixtures = await import("./test-fixtures.js");
const { CATALOGUE, PACK_PLAN, DRAFTS, EDIT_PLAN, PUNCHY_PRESET, CLEAN_PRESET } = fixtures;

const framesDir = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-tasks-frames-"));

after(async () => {
  setClaudeClientForTests(null);
  (await getDb()).close();
  for (const dir of [dataDir, framesDir]) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows can keep the SQLite file locked briefly; a leftover temp dir is harmless.
    }
  }
});

beforeEach(() => tasks.resetClaudeQueue());
afterEach(() => {
  setClaudeClientForTests(null);
  for (const name of ["CLAUDE_TRANSCRIPT_MAX_CHARS", "CLAUDE_EFFORT_PLAN", "CLAUDE_FALLBACKS"]) delete process.env[name];
});

function frame(name, t) {
  const file = path.join(framesDir, `${name}.jpg`);
  fs.writeFileSync(file, Buffer.from(`jpeg-bytes-${name}`));
  return { path: file, t, label: name, width: 512, height: 288 };
}

const PACK_INPUT = {
  title: FIXTURE_TITLE,
  durationSec: FIXTURE_DURATION_SEC,
  transcript: FIXTURE_TRANSCRIPT,
  voice: buildVoiceMemory([]),
  styleMemory: null,
  catalogue: CATALOGUE,
  skillId: null,
  frames: [],
  reuseSaved: false,
  sandbox: false,
  jobId: "job-1",
};

const cacheMarks = (params) => {
  const marks = [];
  params.system.forEach((block, i) => block.cache_control && marks.push(`system[${i}]`));
  params.messages.forEach((message, m) => {
    if (Array.isArray(message.content)) message.content.forEach((block, i) => block.cache_control && marks.push(`messages[${m}][${i}]`));
  });
  return marks;
};

describe("planPack", () => {
  it("returns one normalized clip per platform from Claude's plan", async () => {
    const fake = createFakeClaude({ planPack: () => PACK_PLAN });
    setClaudeClientForTests(fake);
    const result = await tasks.planPack(PACK_INPUT);
    assert.equal(result.planner, "claude");
    assert.equal(result.note, null);
    assert.equal(result.plan.sourceKind, "talking_head");
    assert.deepEqual(result.plan.clips.map((clip) => clip.platform), ["tiktok", "instagram", "x"]);
    assert.deepEqual(result.plan.clips.map((clip) => clip.skillId), ["punchy-talking-head", "clean-default", "clean-default"]);
    assert.ok(result.plan.clips.every((clip) => clip.titleCard.split(" ").length <= 7));
    assert.equal(fake.calls.length, 1);
  });

  it("sends the request of spec B.3.1: adaptive thinking, structured format, two cache breakpoints, labelled frames", async () => {
    const fake = createFakeClaude({ planPack: () => PACK_PLAN });
    setClaudeClientForTests(fake);
    await tasks.planPack({ ...PACK_INPUT, frames: [frame("a", 12), frame("b", 48)] });
    const params = fake.calls[0];
    assert.deepEqual(params.thinking, { type: "adaptive" });
    assert.equal(params.output_config.format.schema.title, "PackPlan");
    assert.equal(params.output_config.effort, "high");
    assert.deepEqual(cacheMarks(params), ["system[0]", "messages[0][0]"]);
    const content = params.messages[0].content;
    assert.equal(content[1].text.startsWith("Produce exactly one clip per platform"), true);
    assert.deepEqual(content.slice(2).map((block) => block.type), ["text", "image", "text", "image"]);
    assert.equal(content[2].text, "Frame 1 of 2 — 0:12");
    assert.equal(content[4].text, "Frame 2 of 2 — 0:48");
    assert.deepEqual(content[3].source, { type: "base64", media_type: "image/jpeg", data: Buffer.from("jpeg-bytes-a").toString("base64") });
  });

  it("skips an unreadable frame instead of failing", async () => {
    const fake = createFakeClaude({ planPack: () => PACK_PLAN });
    setClaudeClientForTests(fake);
    await tasks.planPack({ ...PACK_INPUT, frames: [{ path: path.join(framesDir, "nope.jpg"), t: 1 }, frame("ok", 2)] });
    assert.equal(fake.calls[0].messages[0].content.filter((block) => block.type === "image").length, 1);
  });

  it("replaces an unknown skill with the default and forces a fixed skill on every clip", async () => {
    const plan = { ...PACK_PLAN, clips: PACK_PLAN.clips.map((clip, i) => ({ ...clip, skillId: i === 0 ? "made-up" : clip.skillId })) };
    setClaudeClientForTests(createFakeClaude({ planPack: () => plan }));
    const auto = await tasks.planPack(PACK_INPUT);
    assert.equal(auto.plan.clips[0].skillId, "clean-default");
    const fixed = await tasks.planPack({ ...PACK_INPUT, skillId: "hype-reel" });
    assert.deepEqual(fixed.plan.clips.map((clip) => clip.skillId), ["hype-reel", "hype-reel", "hype-reel"]);
  });

  it("tells Claude about a fixed skill", async () => {
    const fake = createFakeClaude({ planPack: () => PACK_PLAN });
    setClaudeClientForTests(fake);
    await tasks.planPack({ ...PACK_INPUT, skillId: "hype-reel" });
    assert.match(fake.calls[0].messages[0].content[1].text, /The creator fixed the skill: hype-reel/);
  });

  it("clamps windows to the video, the platform maximum and the skill's length range", async () => {
    const plan = {
      sourceKind: "other",
      clips: [
        { ...PACK_PLAN.clips[0], startSec: 0, endSec: 400, skillId: "punchy-talking-head" },
        { ...PACK_PLAN.clips[1], startSec: 40, endSec: 44, skillId: "clean-default" },
        { ...PACK_PLAN.clips[2], startSec: 70, endSec: 500, skillId: "clean-default" },
      ],
    };
    setClaudeClientForTests(createFakeClaude({ planPack: () => plan }));
    const ranges = { "punchy-talking-head": PUNCHY_PRESET.pacing.targetDurationSec, "clean-default": CLEAN_PRESET.pacing.targetDurationSec };
    const { plan: result } = await tasks.planPack({ ...PACK_INPUT, skillRanges: ranges });
    const [tiktok, instagram, x] = result.clips;
    assert.equal(tiktok.endSec - tiktok.startSec, 35, "punchy tiktok maximum");
    assert.equal(instagram.endSec - instagram.startSec, 20, "clean instagram minimum");
    assert.ok(x.endSec <= FIXTURE_DURATION_SEC);
    assert.ok(x.endSec - x.startSec <= 45);
  });

  it("grounds a hook Claude invented in the spoken words of the window", async () => {
    const plan = { sourceKind: "other", clips: [{ ...PACK_PLAN.clips[0], hook: "Quantum zebras negotiate treaties underwater tomorrow" }, PACK_PLAN.clips[1], PACK_PLAN.clips[2]] };
    setClaudeClientForTests(createFakeClaude({ planPack: () => plan }));
    const { plan: result } = await tasks.planPack(PACK_INPUT);
    assert.equal(result.clips[0].hook.includes("zebras"), false);
    assert.ok(result.clips[0].hook.length > 0);
  });

  it("fills a platform Claude left out by rule and says so", async () => {
    const plan = { ...PACK_PLAN, clips: PACK_PLAN.clips.slice(0, 2) };
    setClaudeClientForTests(createFakeClaude({ planPack: () => plan }));
    const result = await tasks.planPack(PACK_INPUT);
    assert.equal(result.planner, "claude");
    assert.deepEqual(result.plan.clips.map((clip) => clip.platform), ["tiktok", "instagram", "x"]);
    assert.match(result.note, /no clip for x/);
    assert.equal(result.plan.clips[2].skillId, "clean-default");
  });

  it("keeps the first clip when Claude repeats a platform", async () => {
    const plan = { ...PACK_PLAN, clips: [PACK_PLAN.clips[0], { ...PACK_PLAN.clips[0], startSec: 50, endSec: 70 }, PACK_PLAN.clips[1], PACK_PLAN.clips[2]] };
    setClaudeClientForTests(createFakeClaude({ planPack: () => plan }));
    const result = await tasks.planPack(PACK_INPUT);
    assert.equal(result.plan.clips.length, 3);
    assert.equal(result.plan.clips[0].startSec, 8);
  });

  it("turns an unknown sourceKind into other", async () => {
    setClaudeClientForTests(createFakeClaude({ planPack: () => ({ ...PACK_PLAN, sourceKind: "cooking show" }) }));
    assert.equal((await tasks.planPack(PACK_INPUT)).plan.sourceKind, "other");
  });

  it("falls back when no clip is usable", async () => {
    setClaudeClientForTests(createFakeClaude({ planPack: () => ({ sourceKind: "other", clips: [{ platform: "youtube", startSec: 1, endSec: 2 }] }) }));
    const result = await tasks.planPack(PACK_INPUT);
    assert.equal(result.planner, "fallback");
    assert.equal(result.plan.clips.length, 3);
    assert.match(result.note, /could not be read/);
  });

  it("falls back with a plain note for each kind of failure", async () => {
    const make = (Class, status) => new Class(status, {}, "x", new Headers());
    const cases = [
      [{ stop_reason: "refusal", stop_details: { type: "refusal", category: "cyber", explanation: "" }, content: [] }, /declined this request \(cyber\), so moments were picked by rule/],
      [make(Anthropic.RateLimitError, 429), /rate limited/],
      [make(Anthropic.AuthenticationError, 401), /rejected the API credentials/],
      [new Anthropic.APIConnectionTimeoutError(), /took too long/],
      [{ stop_reason: "max_tokens", content: [{ type: "text", text: "{" }] }, /cut off/],
      ["not json at all", /could not be read/],
    ];
    for (const [answer, pattern] of cases) {
      tasks.resetClaudeQueue();
      setClaudeClientForTests(createFakeClaude({ planPack: () => answer }));
      const result = await tasks.planPack({ ...PACK_INPUT, skillId: null });
      assert.equal(result.planner, "fallback");
      assert.match(result.note, pattern);
      assert.match(result.note, /default skill edited them without AI/);
      assert.deepEqual(result.plan.clips.map((clip) => clip.platform).sort(), ["instagram", "tiktok", "x"]);
    }
  });

  it("names the chosen skill in the fallback note when the creator fixed one", async () => {
    setClaudeClientForTests(createFakeClaude({ planPack: () => new Error("boom") }));
    const result = await tasks.planPack({ ...PACK_INPUT, skillId: "hype-reel" });
    assert.match(result.note, /chosen skill edited them/);
    assert.equal(result.plan.clips[0].skillId, "hype-reel");
  });

  it("is a fallback without a client, and never constructs one", async () => {
    const result = await tasks.planPack(PACK_INPUT);
    assert.equal(result.planner, "fallback");
    assert.equal(result.note, "No Claude API key: moments picked by rule and edited by the clean-default skill.");
  });

  it("says why when preview packs have Claude switched off, and makes no call", async () => {
    const fake = createFakeClaude({ planPack: () => PACK_PLAN });
    setClaudeClientForTests(fake);
    const result = await tasks.planPack({ ...PACK_INPUT, claudeOff: true, skillId: "hype-reel" });
    assert.equal(result.note, "Claude is off for preview packs.");
    assert.equal(result.plan.clips[0].skillId, "hype-reel");
    assert.equal(fake.calls.length, 0);
    assert.equal((await tasks.writeDrafts({ ...PACK_INPUT, claudeOff: true })).note, null);
    assert.equal((await tasks.planEdits({ title: "V", claudeOff: true, clips: [fixtures.sampleClipInput("tiktok")] })).note, null);
    assert.equal(fake.calls.length, 0);
  });

  it("reuses a saved answer for an identical sample request and says so", async () => {
    const fake = createFakeClaude({ planPack: () => PACK_PLAN });
    setClaudeClientForTests(fake);
    const first = await tasks.planPack({ ...PACK_INPUT, reuseSaved: true });
    const second = await tasks.planPack({ ...PACK_INPUT, reuseSaved: true });
    assert.equal(first.planner, "claude");
    assert.equal(second.planner, "claude_saved");
    assert.equal(fake.calls.length, 1);
    await tasks.planPack({ ...PACK_INPUT, reuseSaved: true, title: "Another video" });
    assert.equal(fake.calls.length, 2, "a different key calls Claude again");
  });

  it("does not save answers when reuse was not asked for", async () => {
    const fake = createFakeClaude({ planPack: () => PACK_PLAN });
    setClaudeClientForTests(fake);
    await tasks.planPack({ ...PACK_INPUT, title: "Unsaved" });
    await tasks.planPack({ ...PACK_INPUT, title: "Unsaved" });
    assert.equal(fake.calls.length, 2);
  });

  it("notes a transcript that was cut to fit", async () => {
    process.env.CLAUDE_TRANSCRIPT_MAX_CHARS = "300";
    setClaudeClientForTests(createFakeClaude({ planPack: () => PACK_PLAN }));
    const result = await tasks.planPack(PACK_INPUT);
    assert.match(result.note, /transcript was cut after 0:/);
  });
});

describe("writeDrafts", () => {
  it("keeps each task's cacheable prefix byte-stable across calls", async () => {
    // The output schema is part of the cached prefix, so planPack and writeDrafts never share a cache entry
    // (measured, see the baton log). What matters is that the same task sends the same bytes every time.
    const fake = createFakeClaude({ planPack: () => PACK_PLAN, writeDrafts: () => DRAFTS });
    setClaudeClientForTests(fake);
    await tasks.planPack({ ...PACK_INPUT, frames: [frame("f", 5)] });
    await tasks.planPack({ ...PACK_INPUT, frames: [frame("f", 5)], title: PACK_INPUT.title });
    await tasks.writeDrafts(PACK_INPUT);
    await tasks.writeDrafts(PACK_INPUT);
    const [pack1, pack2, drafts1, drafts2] = fake.calls;
    assert.equal(JSON.stringify(pack1.system), JSON.stringify(pack2.system));
    assert.equal(JSON.stringify(pack1.messages[0].content[0]), JSON.stringify(pack2.messages[0].content[0]));
    assert.equal(JSON.stringify(drafts1.system), JSON.stringify(drafts2.system));
    assert.equal(JSON.stringify(drafts1.messages[0].content[0]), JSON.stringify(drafts2.messages[0].content[0]));
    assert.deepEqual(cacheMarks(drafts1), ["system[0]", "messages[0][0]"]);
    assert.equal(pack1.output_config.effort, drafts1.output_config.effort);
    assert.equal(drafts1.output_config.format.schema.title, "Drafts");
  });

  it("can run together with planPack: neither task needs the other's answer", async () => {
    const fake = createFakeClaude({ planPack: () => PACK_PLAN, writeDrafts: () => DRAFTS });
    setClaudeClientForTests(fake);
    const [pack, drafts] = await Promise.all([tasks.planPack(PACK_INPUT), tasks.writeDrafts(PACK_INPUT)]);
    assert.equal(pack.planner, "claude");
    assert.equal(drafts.planner, "claude");
    assert.equal(fake.calls.length, 2);
  });

  it("keeps the effort equal to planPack's when the env changes it", async () => {
    process.env.CLAUDE_EFFORT_PLAN = "xhigh";
    const fake = createFakeClaude({ planPack: () => PACK_PLAN, writeDrafts: () => DRAFTS });
    setClaudeClientForTests(fake);
    await tasks.planPack(PACK_INPUT);
    await tasks.writeDrafts(PACK_INPUT);
    assert.deepEqual(fake.calls.map((call) => call.output_config.effort), ["xhigh", "xhigh"]);
  });

  it("trims drafts to their limits and fills what Claude left empty from the transcript", async () => {
    const drafts = { ...DRAFTS, xThread: { tweets: ["x".repeat(400)] }, linkedinPost: { text: "" } };
    setClaudeClientForTests(createFakeClaude({ writeDrafts: () => drafts }));
    const result = await tasks.writeDrafts(PACK_INPUT);
    assert.equal(result.planner, "claude");
    assert.equal(result.artifacts.xThread.tweets[0].length, 280);
    assert.ok(result.artifacts.linkedinPost.text.length > 20);
  });

  it("uses the transcript fallback when Claude fails", async () => {
    setClaudeClientForTests(createFakeClaude({ writeDrafts: () => new Anthropic.InternalServerError(500, {}, "down", new Headers()) }));
    const result = await tasks.writeDrafts(PACK_INPUT);
    assert.equal(result.planner, "fallback");
    assert.deepEqual(result.artifacts, fallbackArtifacts(FIXTURE_TRANSCRIPT));
    assert.match(result.note, /server problem/);
  });
});

describe("normalizeEditPlan", () => {
  const clip = (preset = PUNCHY_PRESET) => ({
    platform: "tiktok",
    hook: "Stop copying the same video",
    skill: fixtures.skillInput("punchy-talking-head", preset),
    words: fixtures.sampleWords(),
    segments: fixtures.sampleSegments(),
  });
  const entry = (patch = {}) => ({ ...EDIT_PLAN.clips[0], ...patch });

  it("keeps a valid plan unchanged", () => {
    assert.deepEqual(tasks.normalizeEditPlan(entry(), clip()), {
      platform: "tiktok",
      removeWords: [{ fromWord: 2, toWord: 2, reason: "filler" }],
      reframe: EDIT_PLAN.clips[0].reframe,
      zooms: EDIT_PLAN.clips[0].zooms,
      emphasis: EDIT_PLAN.clips[0].emphasis,
      transitions: EDIT_PLAN.clips[0].transitions,
      sfx: EDIT_PLAN.clips[0].sfx,
      titleCard: "One hook per platform",
      gradePreset: "punchy",
      notes: "Cut the filler and punched in on the number.",
    });
  });

  it("drops word ranges whose indices do not exist and swaps a backwards range", () => {
    const plan = tasks.normalizeEditPlan(
      entry({
        removeWords: [
          { fromWord: 4, toWord: 2, reason: "repetition" },
          { fromWord: 3, toWord: 99, reason: "filler" },
          { fromWord: -1, toWord: 2, reason: "filler" },
          { fromWord: 1.5, toWord: 2, reason: "filler" },
          { fromWord: "1", toWord: 2, reason: "filler" },
          { fromWord: 4, toWord: 2, reason: "repetition" },
        ],
        zooms: [{ fromWord: 9, toWord: 6, scale: 1.2, style: "punch" }, { fromWord: 0, toWord: 50, scale: 1.2, style: "punch" }],
      }),
      clip(),
    );
    assert.deepEqual(plan.removeWords, [{ fromWord: 2, toWord: 4, reason: "repetition" }]);
    assert.deepEqual(plan.zooms, [{ fromWord: 6, toWord: 9, scale: 1.2, style: "punch" }]);
  });

  it("clamps reframe values, keeps one entry per segment and fills the missing ones from the preset", () => {
    const plan = tasks.normalizeEditPlan(
      entry({
        reframe: [
          { segment: "s1", cx: 1.8, cy: -2, zoom: 9, panTo: { cx: 2, cy: 0.3 }, subject: "  me  " },
          { segment: "s1", cx: 0.1, cy: 0.1, zoom: 1, panTo: null, subject: "dup" },
          { segment: "s9", cx: 0.5, cy: 0.5, zoom: 1, panTo: null, subject: "ghost" },
        ],
      }),
      clip(),
    );
    assert.deepEqual(plan.reframe, [
      { segment: "s1", cx: 1, cy: 0, zoom: 1.5, panTo: { cx: 1, cy: 0.3 }, subject: "me" },
      { segment: "s2", cx: 0.5, cy: 0.4, zoom: 1, panTo: null, subject: "the speaker" },
    ]);
  });

  it("clamps zoom scale into 1..1.5 and replaces an unknown style", () => {
    const plan = tasks.normalizeEditPlan(entry({ zooms: [{ fromWord: 0, toWord: 1, scale: 3, style: "wobble" }] }), clip());
    assert.deepEqual(plan.zooms, [{ fromWord: 0, toWord: 1, scale: 1.5, style: "punch" }]);
  });

  it("sets a grade the skill does not allow to null", () => {
    assert.equal(tasks.normalizeEditPlan(entry({ gradePreset: "vintage" }), clip()).gradePreset, null);
    assert.equal(tasks.normalizeEditPlan(entry({ gradePreset: "warm" }), clip()).gradePreset, "warm");
    assert.equal(tasks.normalizeEditPlan(entry({ gradePreset: null }), clip()).gradePreset, null);
  });

  it("drops sound effects the skill does not allow, and all of them when the skill has none", () => {
    const mixed = entry({ sfx: [{ atWord: 1, sound: "sfx:tick" }, { atWord: 2, sound: "sfx:boom" }, { atWord: 99, sound: "sfx:tick" }, { atWord: 1, sound: "sfx:tick" }] });
    assert.deepEqual(tasks.normalizeEditPlan(mixed, clip()).sfx, [{ atWord: 1, sound: "sfx:tick" }]);
    assert.deepEqual(tasks.normalizeEditPlan(mixed, clip(CLEAN_PRESET)).sfx, []);
  });

  it("keeps transitions only after a segment that exists and is not the last, once each", () => {
    const plan = tasks.normalizeEditPlan(
      entry({
        transitions: [
          { afterSegment: "s2", type: "fade" },
          { afterSegment: "s7", type: "fade" },
          { afterSegment: "s1", type: "wipe" },
          { afterSegment: "s1", type: "whip" },
          { afterSegment: "s1", type: "flash" },
        ],
      }),
      clip(),
    );
    assert.deepEqual(plan.transitions, [{ afterSegment: "s1", type: "whip" }]);
  });

  it("merges emphasis per word, strong winning, and drops words that do not exist", () => {
    const plan = tasks.normalizeEditPlan(
      entry({ emphasis: [{ word: 6, level: "keyword" }, { word: 6, level: "strong" }, { word: 6, level: "keyword" }, { word: 40, level: "strong" }, { word: 2, level: "loud" }] }),
      clip(),
    );
    assert.deepEqual(plan.emphasis, [{ word: 2, level: "keyword" }, { word: 6, level: "strong" }]);
  });

  it("limits the title card to 7 words and falls back to the hook, and tolerates missing arrays", () => {
    const bare = tasks.normalizeEditPlan({ titleCard: "", notes: undefined }, clip());
    assert.equal(bare.titleCard, "Stop copying the same video");
    assert.deepEqual([bare.removeWords, bare.zooms, bare.emphasis, bare.transitions, bare.sfx], [[], [], [], [], []]);
    assert.equal(bare.reframe.length, 2);
    assert.equal(bare.notes, "");
    assert.equal(tasks.normalizeEditPlan({ titleCard: "one two three four five six seven eight nine" }, clip()).titleCard, "one two three four five six seven");
  });
});

describe("planEdits", () => {
  const clipInput = (platform, skill = fixtures.skillInput("punchy-talking-head", PUNCHY_PRESET), extra = {}) => ({
    ...fixtures.sampleClipInput(platform, skill),
    hook: "Stop copying",
    ...extra,
  });

  it("builds the request of spec B.3.3 with one cache breakpoint on the frozen editor prompt", async () => {
    const fake = createFakeClaude({ planEdits: () => EDIT_PLAN });
    setClaudeClientForTests(fake);
    await tasks.planEdits({
      title: "Video",
      sourceSize: { width: 1280, height: 720 },
      styleMemory: null,
      clips: [clipInput("tiktok", undefined, { frames: [frame("e1", 9), frame("e2", 11)] })],
      instructions: null,
      previousPlans: null,
    });
    const params = fake.calls[0];
    assert.deepEqual(cacheMarks(params), ["system[0]"]);
    assert.equal(params.output_config.format.schema.title, "EditPlan");
    const content = params.messages[0].content;
    assert.equal(content[0].text, "Source: Video, 1280x720");
    assert.match(content[1].text, /^## Skill punchy-talking-head \(Punchy talking head\)/);
    assert.match(content[2].text, /^### Clip tiktok — window 0:08\.0–0:13\.0 — skill punchy-talking-head/);
    assert.deepEqual(content.slice(3, -1).map((block) => block.type), ["text", "image", "text", "image"]);
    assert.equal(content[3].text, "Clip tiktok · segment s1 · 0:09.0");
    assert.equal(content[5].text, "Clip tiktok · segment s2 · 0:11.0");
    assert.equal(content[content.length - 1].text, "Plan the edit of every clip above.");
  });

  it("returns plans in the order of the clips, matched by platform", async () => {
    const answer = {
      clips: [
        { ...EDIT_PLAN.clips[0], platform: "x", notes: "x plan" },
        { ...EDIT_PLAN.clips[0], platform: "tiktok", notes: "tiktok plan" },
      ],
    };
    setClaudeClientForTests(createFakeClaude({ planEdits: () => answer }));
    const result = await tasks.planEdits({ title: "V", clips: [clipInput("tiktok"), clipInput("x")] });
    assert.deepEqual(result.plans.map((plan) => plan.notes), ["tiktok plan", "x plan"]);
    assert.deepEqual(result.planners, ["claude", "claude"]);
    assert.equal(result.note, null);
  });

  it("gives a clip Claude skipped the rule-based plan and marks only that clip as fallback", async () => {
    setClaudeClientForTests(createFakeClaude({ planEdits: () => EDIT_PLAN }));
    const result = await tasks.planEdits({ title: "V", clips: [clipInput("tiktok"), clipInput("instagram")] });
    assert.deepEqual(result.planners, ["claude", "fallback"]);
    assert.match(result.plans[1].notes, /^Edited by the Punchy talking head skill without Claude\./);
    assert.match(result.note, /no edit plan for 1 clip/);
  });

  it("falls back for every clip when the call fails", async () => {
    setClaudeClientForTests(createFakeClaude({ planEdits: () => ({ stop_reason: "refusal", stop_details: { type: "refusal", category: "bio", explanation: "" }, content: [] }) }));
    const result = await tasks.planEdits({ title: "V", clips: [clipInput("tiktok"), clipInput("x")] });
    assert.deepEqual(result.planners, ["fallback", "fallback"]);
    assert.match(result.note, /declined this request \(bio\)/);
    assert.equal(result.plans.length, 2);
  });

  it("makes no call for no clips and a fallback without a client", async () => {
    const fake = createFakeClaude({ planEdits: () => EDIT_PLAN });
    setClaudeClientForTests(fake);
    assert.deepEqual(await tasks.planEdits({ title: "V", clips: [] }), { plans: [], planners: [], note: null });
    assert.equal(fake.calls.length, 0);
    setClaudeClientForTests(null);
    const result = await tasks.planEdits({ title: "V", clips: [clipInput("tiktok")] });
    assert.deepEqual(result.planners, ["fallback"]);
  });

  it("reuses a saved answer", async () => {
    const fake = createFakeClaude({ planEdits: () => EDIT_PLAN });
    setClaudeClientForTests(fake);
    const input = { title: "Saved", clips: [clipInput("tiktok", undefined, { frames: [frame("s1", 9)] })], reuseSaved: true };
    assert.deepEqual((await tasks.planEdits(input)).planners, ["claude"]);
    assert.deepEqual((await tasks.planEdits(input)).planners, ["claude_saved"]);
    assert.equal(fake.calls.length, 1);
  });

  it("puts a re-edit's instructions and the previous plans in the closing block", async () => {
    const fake = createFakeClaude({ planEdits: () => EDIT_PLAN });
    setClaudeClientForTests(fake);
    await tasks.planEdits({ title: "V", clips: [clipInput("tiktok")], instructions: "Zoom less", previousPlans: [{ platform: "tiktok", notes: "old" }] });
    const content = fake.calls[0].messages[0].content;
    const last = content[content.length - 1].text;
    assert.match(last, /Zoom less/);
    assert.match(last, /"notes":"old"/);
  });
});

describe("distillStyle", () => {
  const REVIEWED_HOOK = "Stop posting the same video everywhere you possibly can";
  const STYLE = (rules) => ({
    rules,
    skillPreferences: [{ skillId: "clean-default", platform: "tiktok", weight: 0.7, reason: "approved twice" }],
    summary: "Short and direct.",
    changes: ["Keep hooks short.", "Skip cold intros.", "Prefer clean cuts.", "A fourth bullet."],
  });
  const rule = (text, evidence = 2) => ({ text, kind: "keep", platform: "tiktok", scope: "hook", evidence });

  async function seedReviews() {
    await createJob({ id: "distill-job", sourceType: "fixture", sourceTitle: "Distill", transcript: "x" });
    await insertClips([{ id: "distill-clip", jobId: "distill-job", platform: "tiktok", startSec: 0, endSec: 10, durationSec: 10, aspectRatio: "9:16", reason: "r", hook: REVIEWED_HOOK, caption: "c", hashtags: [], videoPath: null }]);
    await insertVoiceEdit({ id: "ve-1", clipId: "distill-clip", jobId: "distill-job", platform: "tiktok", action: "edit", originalCaption: "a long caption with many many words in it", editedCaption: "short caption", originalHook: REVIEWED_HOOK, editedHook: "Stop posting everywhere", note: "shorter please" });
  }

  it("does nothing when there is nothing to learn from", async () => {
    const fake = createFakeClaude({ distillStyle: () => STYLE([]) });
    setClaudeClientForTests(fake);
    assert.equal(await tasks.distillStyle({ sandbox: false }), null);
    assert.equal(fake.calls.length, 0);
  });

  it("saves a new memory version, strips copied lines, caps at 20 rules and writes a memory_update message", async () => {
    await seedReviews();
    await addRule({ text: "My own manual rule.", kind: "keep", platform: "all", scope: "other" });
    const many = Array.from({ length: 24 }, (_, n) => rule(`Style rule number ${n}`, 2 + (n % 3)));
    const copied = rule("Open with: stop posting the same video everywhere you possibly can");
    const fake = createFakeClaude({ distillStyle: () => STYLE([copied, ...many]) });
    setClaudeClientForTests(fake);
    const before = await getStyleMemory();
    const memory = await tasks.distillStyle({ sandbox: false, jobId: "distill-job" });
    assert.equal(memory.version, before.version + 1);
    assert.equal(memory.source, "claude");
    assert.equal(memory.rules.length, 20);
    assert.equal(memory.rules.some((item) => item.text.includes("possibly can")), false, "anti-copy guard");
    assert.ok(memory.rules.some((item) => item.text === "My own manual rule." && item.source === "manual"));
    assert.deepEqual(memory.changes, ["Keep hooks short.", "Skip cold intros.", "Prefer clean cuts."]);
    assert.deepEqual(memory.skillPreferences, [{ skillId: "clean-default", platform: "tiktok", weight: 0.7, reason: "approved twice" }]);
    const messages = await listDirectorMessages({ limit: 5, kinds: ["memory_update"] });
    assert.equal(messages.at(-1).role, "director");
    assert.equal(messages.at(-1).text, "- Keep hooks short.\n- Skip cold intros.\n- Prefer clean cuts.");
    assert.equal(messages.at(-1).jobId, "distill-job");
  });

  it("sends the reviews as styles and the creator's notes verbatim, never the reviewed words", async () => {
    const fake = createFakeClaude({ distillStyle: () => STYLE([rule("Keep hooks short.")]) });
    setClaudeClientForTests(fake);
    tasks.resetClaudeQueue();
    await tasks.distillStyle({ sandbox: false });
    const text = fake.calls[0].messages[0].content[0].text;
    assert.match(text, /tiktok: edit — cut the hook from 9 to 3 words/);
    assert.match(text, /tiktok edit: shorter please/);
    assert.equal(text.includes("possibly can"), false);
    assert.equal(fake.calls[0].output_config.effort, "medium");
    assert.deepEqual(cacheMarks(fake.calls[0]), ["system[0]"]);
  });

  it("includes the re-edits it is given, without quoting the new hook", async () => {
    tasks.setDirectorSources({
      listClipEdits: async () => [{ clipId: "distill-clip", request: JSON.stringify({ skillId: "hype-reel", tweaks: { audio: { music: { enabled: false } } }, hook: "Secret new title text" }) }],
    });
    const fake = createFakeClaude({ distillStyle: () => STYLE([rule("Keep hooks short.")]) });
    setClaudeClientForTests(fake);
    await tasks.distillStyle({ sandbox: false });
    const text = fake.calls[0].messages[0].content[0].text;
    assert.match(text, /on tiktok switched skill to hype-reel; changed audio\.music\.enabled=false; rewrote the title card/);
    assert.equal(text.includes("Secret new title"), false);
    tasks.setDirectorSources({ listClipEdits: async () => [] });
  });

  it("writes sandbox distills into sandbox rows that production never reads", async () => {
    setClaudeClientForTests(createFakeClaude({ distillStyle: () => STYLE([rule("Sandbox only style rule.")]) }));
    const production = await getStyleMemory();
    const memory = await tasks.distillStyle({ sandbox: true });
    assert.ok(memory.version > production.version);
    assert.equal((await getStyleMemory({ sandbox: false })).version, production.version);
    const sandboxMessages = await listDirectorMessages({ limit: 50, includeSandbox: true, kinds: ["memory_update"] });
    assert.equal(sandboxMessages.at(-1).sandbox, true);
  });

  it("returns null and keeps the memory when Claude fails or is not configured", async () => {
    const before = await getStyleMemory();
    setClaudeClientForTests(createFakeClaude({ distillStyle: () => new Error("boom") }));
    assert.equal(await tasks.distillStyle({ sandbox: false }), null);
    assert.equal((await getStyleMemory()).version, before.version);
    setClaudeClientForTests(null);
    assert.equal(await tasks.distillStyle({ sandbox: false }), null);
  });
});

describe("distill helpers", () => {
  it("finds a copied run of 6 words and lets 5 words through", () => {
    const grams = tasks.wordGrams("Stop posting the same video everywhere you possibly can");
    assert.equal(tasks.copiesReviewedText("Never say: stop posting the same video everywhere", grams), true);
    assert.equal(tasks.copiesReviewedText("Stop posting the same video", grams), false);
    assert.equal(tasks.copiesReviewedText("Tone is blunt and short", grams), false);
  });

  it("ignores case and punctuation when comparing", () => {
    const grams = tasks.wordGrams("Why do we feel lonely when alone?");
    assert.equal(tasks.copiesReviewedText("avoid 'WHY do we feel lonely, when alone'", grams), true);
  });

  it("keeps the creator's manual rules ahead of Claude's, without duplicates", () => {
    const current = { rules: [{ text: "Be blunt.", kind: "keep", platform: "all", scope: "other", evidence: 1, source: "manual" }] };
    const next = tasks.normalizeDistill({ rules: [{ text: "Be blunt.", kind: "keep", platform: "all", scope: "other", evidence: 4 }, { text: "Cut intros.", kind: "avoid", platform: "all", scope: "moment", evidence: 2 }], skillPreferences: "bad", summary: " ok ", changes: [" a ", "", "b"] }, { current });
    assert.deepEqual(next.rules.map((item) => [item.text, item.source]), [["Be blunt.", "manual"], ["Cut intros.", "claude"]]);
    assert.deepEqual(next.skillPreferences, []);
    assert.equal(next.summary, "ok");
    assert.deepEqual(next.changes, ["a", "b"]);
  });
});

describe("writeFollowUp", () => {
  const INPUT = { title: "My video", platforms: ["tiktok", "instagram", "x"], skills: ["clean-default"], sandbox: false, reuseSaved: false, jobId: "j" };

  it("makes no call for a sandbox pack", async () => {
    const fake = createFakeClaude({ writeFollowUp: () => ({ reminder: "r", nextMove: "n" }) });
    setClaudeClientForTests(fake);
    const result = await tasks.writeFollowUp({ ...INPUT, sandbox: true });
    assert.equal(result.planner, "fallback");
    assert.equal(fake.calls.length, 0);
    assert.equal(result.followUp.reminder, 'Packages for "My video" are ready. Nothing ships until you review them.');
  });

  it("asks Claude with no cache breakpoint, at low effort, and trims the answer", async () => {
    const fake = createFakeClaude({ writeFollowUp: () => ({ reminder: "r".repeat(300), nextMove: "n".repeat(300) }) });
    setClaudeClientForTests(fake);
    const result = await tasks.writeFollowUp(INPUT);
    assert.equal(result.planner, "claude");
    assert.equal(result.followUp.reminder.length, 200);
    assert.equal(result.followUp.nextMove.length, 160);
    assert.deepEqual(cacheMarks(fake.calls[0]), []);
    assert.equal(fake.calls[0].output_config.effort, "low");
    assert.equal(fake.calls[0].max_tokens, 2000);
  });

  it("fills an empty field from the fallback text", async () => {
    setClaudeClientForTests(createFakeClaude({ writeFollowUp: () => ({ reminder: "Used your short-hook style.", nextMove: "  " }) }));
    const result = await tasks.writeFollowUp({ ...INPUT, title: "Another" });
    assert.equal(result.followUp.reminder, "Used your short-hook style.");
    assert.match(result.followUp.nextMove, /Approve, edit, or reject/);
  });

  it("falls back on any failure and without a client", async () => {
    setClaudeClientForTests(createFakeClaude({ writeFollowUp: () => new Error("down") }));
    assert.equal((await tasks.writeFollowUp({ ...INPUT, title: "Fail" })).planner, "fallback");
    setClaudeClientForTests(null);
    assert.equal((await tasks.writeFollowUp(INPUT)).planner, "fallback");
  });

  it("reuses a saved answer for the demo sample", async () => {
    const fake = createFakeClaude({ writeFollowUp: () => ({ reminder: "r", nextMove: "n" }) });
    setClaudeClientForTests(fake);
    const input = { ...INPUT, title: "Sample", reuseSaved: true };
    await tasks.writeFollowUp(input);
    assert.equal((await tasks.writeFollowUp(input)).planner, "claude_saved");
    assert.equal(fake.calls.length, 1);
  });
});

const LATER = Math.floor(Date.now() / 1000) + 1000;

describe("chatReply", () => {
  it("sends the last chat turns, caches the newest user message and adds the context as a system message", async () => {
    await insertDirectorMessage({ id: "c1", role: "user", kind: "chat", text: "How do I get shorter hooks?", createdAt: LATER + 10 });
    await insertDirectorMessage({ id: "c2", role: "director", kind: "chat", text: "Try cutting the first clause.", createdAt: LATER + 11 });
    await insertDirectorMessage({ id: "c3", role: "director", kind: "memory_update", text: "- Keep hooks short.", createdAt: LATER + 12 });
    await insertDirectorMessage({ id: "c4", role: "user", kind: "chat", text: "Thanks, anything else?", createdAt: LATER + 13 });
    await insertDirectorMessage({ id: "c5", role: "event", kind: "pack_event", text: "approved something", createdAt: LATER + 14 });
    await saveStyleMemory({ rules: [{ text: "Keep hooks short.", kind: "keep", platform: "all", scope: "hook", evidence: 2 }] }, { source: "claude" });
    const fake = createFakeClaude({ chatReply: () => "Here is one more idea." });
    setClaudeClientForTests(fake);
    const result = await tasks.chatReply({ sandbox: false, catalogue: CATALOGUE });
    assert.equal(result.text, "Here is one more idea.");
    const params = fake.calls[0];
    assert.equal("format" in params.output_config, false);
    assert.equal(params.output_config.effort, "medium");
    assert.deepEqual(params.messages.map((message) => message.role), ["user", "assistant", "user", "system"]);
    assert.equal(params.messages[1].content[0].text.includes("Keep hooks short."), true, "memory_update rows are director turns");
    assert.deepEqual(cacheMarks(params), ["system[0]", "messages[2][0]"]);
    assert.match(params.messages[3].content, /^Current context:/);
    assert.match(params.messages[3].content, /\[keep\]\[all\]\[hook\] Keep hooks short\./);
  });

  it("throws when the newest turn is not from the creator, and when the call fails", async () => {
    setClaudeClientForTests(createFakeClaude({ chatReply: () => "x" }));
    await insertDirectorMessage({ id: "c6", role: "director", kind: "chat", text: "I answered.", createdAt: LATER + 20 });
    await assert.rejects(tasks.chatReply({}), (error) => error.kind === "bad_request");
    await insertDirectorMessage({ id: "c7", role: "user", kind: "chat", text: "Another question", createdAt: LATER + 21 });
    setClaudeClientForTests(createFakeClaude({ chatReply: () => new Anthropic.RateLimitError(429, {}, "slow", new Headers()) }));
    await assert.rejects(tasks.chatReply({}), (error) => error.kind === "rate_limit");
  });

  it("builds alternating turns that start with the creator", () => {
    const turns = tasks.chatMessagesFrom([
      { role: "director", text: "stray" },
      { role: "user", text: "a" },
      { role: "user", text: "b" },
      { role: "director", text: "c" },
      { role: "director", text: " " },
    ]);
    assert.deepEqual(turns, [{ role: "user", text: "a\n\nb" }, { role: "assistant", text: "c" }]);
  });
});

describe("saved answer keys", () => {
  it("change with the model, the effort, the schema and the pixels, not with image paths", () => {
    const base = { system: [{ type: "text", text: "s" }], messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: "AAAA" } }] }], schema: { $id: "a" } };
    const key = tasks.answerKey("planPack", base, {});
    assert.equal(key, tasks.answerKey("planPack", structuredClone(base), {}));
    assert.notEqual(key, tasks.answerKey("planPack", base, { CLAUDE_MODEL: "claude-sonnet-5-5" }));
    assert.notEqual(key, tasks.answerKey("planPack", base, { CLAUDE_EFFORT_PLAN: "low" }));
    assert.notEqual(key, tasks.answerKey("planPack", { ...base, schema: { $id: "b" } }, {}));
    const other = structuredClone(base);
    other.messages[0].content[0].source.data = "BBBB";
    assert.notEqual(key, tasks.answerKey("planPack", other, {}));
  });
});

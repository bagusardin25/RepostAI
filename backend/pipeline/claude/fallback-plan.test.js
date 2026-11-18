import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { PLATFORM_SPECS } from "../../lib/constants.js";
import { FIXTURE_DURATION_SEC, FIXTURE_TITLE, FIXTURE_TRANSCRIPT } from "../fixture.js";
import { defaultSkillId, fallbackFollowUp, heuristicEditPlan, heuristicPackPlan, plainToken } from "./fallback-plan.js";
import { CLEAN_PRESET, PUNCHY_PRESET, skillInput } from "./test-fixtures.js";

const INPUT = { title: FIXTURE_TITLE, durationSec: FIXTURE_DURATION_SEC, transcript: FIXTURE_TRANSCRIPT };

afterEach(() => {
  delete process.env.DEFAULT_SKILL_ID;
});

function words(text) {
  return text.split(" ").map((word, i) => ({ i, text: word, start: i * 0.4, end: i * 0.4 + 0.3, cue: 0 }));
}

describe("heuristicPackPlan", () => {
  it("gives one clip per platform inside the platform limits", () => {
    const plan = heuristicPackPlan(INPUT);
    assert.equal(plan.sourceKind, "other");
    assert.deepEqual(plan.clips.map((clip) => clip.platform).sort(), ["instagram", "tiktok", "x"]);
    for (const clip of plan.clips) {
      const length = clip.endSec - clip.startSec;
      assert.ok(length >= 8, `${clip.platform} too short`);
      assert.ok(length <= PLATFORM_SPECS[clip.platform].maxDuration);
      assert.ok(clip.endSec <= FIXTURE_DURATION_SEC);
    }
  });

  it("uses a different time window for each clip", () => {
    const plan = heuristicPackPlan(INPUT);
    assert.equal(new Set(plan.clips.map((clip) => `${clip.startSec}:${clip.endSec}`)).size, 3);
  });

  it("takes hook and caption from spoken lines and a title card of at most 7 words and 48 characters", () => {
    for (const clip of heuristicPackPlan(INPUT).clips) {
      assert.ok(clip.hook.length > 0);
      assert.ok(clip.titleCard.split(" ").length <= 7, clip.titleCard);
      assert.ok(clip.titleCard.length <= 48, clip.titleCard);
      assert.ok(clip.titleCard.length > 0);
    }
  });

  it("falls back to the default skill when nothing else decides", () => {
    const plan = heuristicPackPlan(INPUT);
    assert.deepEqual(plan.clips.map((clip) => clip.skillId), ["clean-default", "clean-default", "clean-default"]);
    assert.match(plan.clips[0].skillReason, /default/i);
  });

  it("reads DEFAULT_SKILL_ID each time", () => {
    process.env.DEFAULT_SKILL_ID = "hype-reel";
    assert.equal(defaultSkillId(), "hype-reel");
    assert.equal(heuristicPackPlan(INPUT).clips[0].skillId, "hype-reel");
  });

  it("prefers the creator's fixed skill over everything", () => {
    const plan = heuristicPackPlan({ ...INPUT, skillId: "cinematic-story", recentSkills: { tiktok: "hype-reel" } });
    assert.deepEqual(plan.clips.map((clip) => clip.skillId), ["cinematic-story", "cinematic-story", "cinematic-story"]);
    assert.match(plan.clips[0].skillReason, /creator chose/);
  });

  it("then uses the skill of the latest re-edit on that platform, then the default", () => {
    const plan = heuristicPackPlan({ ...INPUT, recentSkills: { tiktok: "hype-reel", x: "podcast-highlight" } });
    const byPlatform = Object.fromEntries(plan.clips.map((clip) => [clip.platform, clip.skillId]));
    assert.deepEqual(byPlatform, { tiktok: "hype-reel", instagram: "clean-default", x: "podcast-highlight" });
  });

  it("ignores a re-edit skill that no longer exists", () => {
    const plan = heuristicPackPlan({ ...INPUT, recentSkills: { tiktok: "deleted-skill" }, skillIds: ["clean-default", "hype-reel"] });
    assert.equal(plan.clips.find((clip) => clip.platform === "tiktok").skillId, "clean-default");
  });

  it("copes with an empty transcript and no duration", () => {
    const plan = heuristicPackPlan({ title: "Quiet video", durationSec: null, transcript: "" });
    assert.equal(plan.clips.length, 3);
    assert.ok(plan.clips.every((clip) => clip.titleCard.length > 0));
  });
});

describe("heuristicEditPlan", () => {
  const base = (text, preset = CLEAN_PRESET) => ({
    platform: "tiktok",
    hook: "Stop copying the same video",
    skill: skillInput("clean-default", preset),
    words: words(text),
    segments: [{ id: "s1", srcStart: 0, srcEnd: 2 }, { id: "s2", srcStart: 2, srcEnd: 5 }],
  });

  it("removes filler tokens, ignoring case and punctuation", () => {
    const plan = heuristicEditPlan(base("So Um, I think uh we should go"));
    assert.deepEqual(plan.removeWords, [
      { fromWord: 1, toWord: 1, reason: "filler" },
      { fromWord: 4, toWord: 4, reason: "filler" },
    ]);
  });

  it("joins neighbouring fillers into one range", () => {
    const plan = heuristicEditPlan(base("um uh we go"));
    assert.deepEqual(plan.removeWords, [{ fromWord: 0, toWord: 1, reason: "filler" }]);
  });

  it("removes the first of two identical words only when the skill removes repetitions", () => {
    const text = "the the plan is is simple";
    assert.deepEqual(heuristicEditPlan(base(text, CLEAN_PRESET)).removeWords, []);
    assert.deepEqual(heuristicEditPlan(base(text, PUNCHY_PRESET)).removeWords, [
      { fromWord: 0, toWord: 0, reason: "repetition" },
      { fromWord: 3, toWord: 3, reason: "repetition" },
    ]);
  });

  it("does not treat one-letter repeats as repetitions", () => {
    assert.deepEqual(heuristicEditPlan(base("I I know", PUNCHY_PRESET)).removeWords, []);
  });

  it("removes nothing when the skill keeps fillers", () => {
    const preset = { ...CLEAN_PRESET, pacing: { ...CLEAN_PRESET.pacing, removeFillers: false } };
    assert.deepEqual(heuristicEditPlan(base("um uh", preset)).removeWords, []);
  });

  it("frames every segment on the preset's default focus with no zoom or pan", () => {
    const plan = heuristicEditPlan(base("hello there"));
    assert.deepEqual(plan.reframe.map((entry) => entry.segment), ["s1", "s2"]);
    for (const entry of plan.reframe) {
      assert.deepEqual([entry.cx, entry.cy, entry.zoom, entry.panTo], [0.5, 0.42, 1, null]);
    }
  });

  it("leaves zooms, emphasis, transitions and sound effects to the preset rules", () => {
    const plan = heuristicEditPlan(base("hello there", PUNCHY_PRESET));
    assert.deepEqual([plan.zooms, plan.emphasis, plan.transitions, plan.sfx, plan.gradePreset], [[], [], [], [], null]);
  });

  it("labels the plan with the skill name and trims the title card to the hook", () => {
    const plan = heuristicEditPlan({ ...base("hello there"), hook: "One two three four five six seven eight nine ten" });
    assert.equal(plan.notes, "Edited by the Clean minimal skill without Claude.");
    assert.equal(plan.titleCard, "One two three four five six seven");
    assert.equal(plan.platform, "tiktok");
  });

  it("copes with a clip that has no words or segments", () => {
    const plan = heuristicEditPlan({ platform: "x", hook: "", skill: { name: "Clean minimal", preset: CLEAN_PRESET } });
    assert.deepEqual([plan.removeWords, plan.reframe], [[], []]);
  });
});

describe("helpers", () => {
  it("plainToken lowercases and drops punctuation but keeps apostrophes", () => {
    assert.equal(plainToken("Um,"), "um");
    assert.equal(plainToken("DON'T!"), "don't");
    assert.equal(plainToken(undefined), "");
  });

  it("keeps the follow-up text of the old Mind path", () => {
    assert.deepEqual(fallbackFollowUp("My video"), {
      reminder: 'Packages for "My video" are ready. Nothing ships until you review them.',
      nextMove: "Approve, edit, or reject each clip so I remember your voice on the next job.",
    });
  });
});

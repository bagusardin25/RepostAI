import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FIXTURE_TRANSCRIPT } from "./fixture.js";
import { normalizeTitleCard, parsePlanClips } from "./recipes.js";

describe("normalizeTitleCard", () => {
  it("keeps at most 7 words", () => {
    assert.equal(normalizeTitleCard("one two three four five six seven eight nine"), "one two three four five six seven");
  });

  it("keeps at most 48 characters, cutting at a word", () => {
    const text = normalizeTitleCard("extraordinarily unbelievable marvellous uncompromising ridiculous words");
    assert.ok(text.length <= 48, text);
    assert.equal(text.endsWith(" "), false);
    assert.ok(text.startsWith("extraordinarily"));
  });

  it("uses the hook when the title is empty and trims trailing punctuation", () => {
    assert.equal(normalizeTitleCard("", "Stop copying, please —"), "Stop copying, please");
    assert.equal(normalizeTitleCard("   ", ""), "");
    assert.equal(normalizeTitleCard(undefined, undefined), "");
  });
});

describe("parsePlanClips", () => {
  const plan = (clips) => ({ sourceKind: "talking_head", clips });
  const clip = (patch) => ({
    platform: "tiktok",
    startSec: 8,
    endSec: 26,
    reason: "0:08–0:26 · opens on the claim",
    hook: "Caption for TikTok, then a different hook for Reels, then a thread for X.",
    titleCard: "One hook per platform",
    caption: "Caption for TikTok, then a different hook for Reels.",
    hashtags: ["#tiktok", "#hook", "#reels"],
    skillId: "punchy-talking-head",
    skillReason: "One person to camera.",
    ...patch,
  });

  it("reads an already structured plan", () => {
    const recipes = parsePlanClips(plan([{ platform: "x", startSec: 70, endSec: 88, hook: "Skip the intro", caption: "Learn this.", reason: "CTA" }]), 96);
    assert.equal(recipes[0]?.platform, "x");
    assert.equal(recipes[0]?.hook, "Skip the intro");
  });

  it("passes titleCard, skillId and skillReason through", () => {
    const [first] = parsePlanClips(plan([clip()]), 96, FIXTURE_TRANSCRIPT);
    assert.equal(first.titleCard, "One hook per platform");
    assert.equal(first.skillId, "punchy-talking-head");
    assert.equal(first.skillReason, "One person to camera.");
  });

  it("replaces an unknown skill with the default, or forces the fixed skill", () => {
    const known = { skillIds: ["clean-default", "punchy-talking-head"], defaultSkillId: "clean-default" };
    assert.equal(parsePlanClips(plan([clip({ skillId: "made-up" })]), 96, "", known)[0].skillId, "clean-default");
    assert.equal(parsePlanClips(plan([clip({ skillId: "" })]), 96, "", known)[0].skillId, "clean-default");
    assert.equal(parsePlanClips(plan([clip()]), 96, "", known)[0].skillId, "punchy-talking-head");
    assert.equal(parsePlanClips(plan([clip()]), 96, "", { ...known, fixedSkillId: "clean-default" })[0].skillId, "clean-default");
  });

  it("trims the title card to 7 words and 48 characters and uses the hook when it is empty", () => {
    const [long] = parsePlanClips(plan([clip({ titleCard: "one two three four five six seven eight nine ten" })]), 96, FIXTURE_TRANSCRIPT);
    assert.equal(long.titleCard.split(" ").length, 7);
    const [empty] = parsePlanClips(plan([clip({ titleCard: "" })]), 96, FIXTURE_TRANSCRIPT);
    assert.ok(empty.titleCard.length > 0);
    assert.ok(empty.titleCard.split(" ").length <= 7);
  });

  it("keeps the skill reason to 200 characters", () => {
    assert.equal(parsePlanClips(plan([clip({ skillReason: "r".repeat(500) })]), 96)[0].skillReason.length, 200);
  });

  it("narrows a window to the skill's range for that platform", () => {
    const ranges = { "punchy-talking-head": { tiktok: [15, 35], instagram: [20, 45], x: [10, 30] } };
    const [tooLong] = parsePlanClips(plan([clip({ startSec: 0, endSec: 58 })]), 96, "", { ranges });
    assert.equal(tooLong.endSec - tooLong.startSec, 35);
    const [tooShort] = parsePlanClips(plan([clip({ startSec: 30, endSec: 40 })]), 96, "", { ranges });
    assert.equal(tooShort.endSec - tooShort.startSec, 15);
  });

  it("never lets a skill range push a window past the end of the video or past the platform maximum", () => {
    const ranges = { "punchy-talking-head": { tiktok: [90, 120], instagram: [20, 45], x: [10, 30] } };
    const [clipped] = parsePlanClips(plan([clip({ startSec: 40, endSec: 60 })]), 70, "", { ranges });
    assert.ok(clipped.endSec <= 70);
    assert.ok(clipped.endSec - clipped.startSec <= 60, "tiktok maximum");
  });

  it("ignores a skill range that cannot fit the platform", () => {
    const ranges = { "punchy-talking-head": { tiktok: [200, 300], instagram: [20, 45], x: [10, 30] } };
    const [same] = parsePlanClips(plan([clip()]), 96, "", { ranges });
    assert.equal(same.endSec - same.startSec, 18);
  });

  it("still grounds a hook that was not spoken and spreads cloned windows", () => {
    const clips = ["tiktok", "instagram", "x"].map((platform) =>
      clip({ platform, hook: "Quantum zebras negotiate treaties underwater tomorrow", startSec: 0, endSec: 30 }),
    );
    const recipes = parsePlanClips(plan(clips), 96, FIXTURE_TRANSCRIPT);
    assert.equal(recipes.some((recipe) => recipe.hook.includes("zebras")), false);
    assert.equal(new Set(recipes.map((recipe) => `${recipe.startSec}:${recipe.endSec}`)).size, 3);
  });

  it("drops entries without a valid platform or window", () => {
    assert.deepEqual(parsePlanClips(plan([{ platform: "youtube", startSec: 1, endSec: 20 }, { platform: "x", startSec: "a", endSec: 5 }]), 96), []);
    assert.deepEqual(parsePlanClips(null, 96), []);
  });
});

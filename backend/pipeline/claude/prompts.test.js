import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FIXTURE_TRANSCRIPT } from "../fixture.js";
import { buildVoiceMemory } from "../voice.js";
import {
  buildReviewMemoryMessage,
  cachedBlock,
  catalogueLines,
  chatContextMessage,
  chatSystem,
  clipBlock,
  clockLabel,
  directorSystem,
  distillSystem,
  distillTask,
  draftsTask,
  editFrameLabel,
  editorSystem,
  editTask,
  followUpTask,
  overviewFrameLabel,
  packTask,
  presetSummary,
  skillsBlock,
  sourceBlock,
  stableJson,
  styleMemoryPrompt,
  textBlock,
  truncateTranscript,
} from "./prompts.js";
import { CATALOGUE, CLEAN_PRESET, PUNCHY_PRESET, sampleClipInput, skillInput } from "./test-fixtures.js";

const SOURCE = {
  voice: buildVoiceMemory([]),
  styleMemory: { rules: [{ id: "r1", text: "Keep hooks under 9 words.", kind: "keep", platform: "tiktok", scope: "hook", evidence: 3, source: "claude" }], skillPreferences: [] },
  title: "Stop posting the same YouTube video everywhere",
  durationSec: 96,
  transcript: FIXTURE_TRANSCRIPT,
};

describe("determinism", () => {
  it("builds every prompt twice with byte-equal results", () => {
    const builds = [
      () => directorSystem(CATALOGUE),
      () => sourceBlock(SOURCE),
      () => packTask({ skillId: null }),
      () => packTask({ skillId: "hype-reel" }),
      () => draftsTask(),
      () => editorSystem(),
      () => skillsBlock([sampleClipInput("tiktok", skillInput("punchy-talking-head", PUNCHY_PRESET)), sampleClipInput("x")]),
      () => clipBlock(sampleClipInput()),
      () => editTask({ instructions: "Zoom less", previousPlans: [{ b: 1, a: { d: 1, c: 2 } }] }),
      () => distillSystem(),
      () => distillTask({ reviews: ["a"], notes: ["b"], edits: ["c"], skillsUsed: ["d"] }),
      () => followUpTask({ title: "T", platforms: ["tiktok"], skills: ["clean-default"] }),
      () => chatSystem(CATALOGUE),
      () => chatContextMessage({ memory: SOURCE.styleMemory, packs: [{ title: "P", status: "ready", skills: ["clean-default"] }] }),
    ];
    for (const build of builds) assert.equal(build(), build());
  });

  it("does not depend on the order the catalogue arrives in", () => {
    assert.equal(directorSystem(CATALOGUE), directorSystem([...CATALOGUE].reverse()));
    assert.equal(chatSystem(CATALOGUE), chatSystem([...CATALOGUE].reverse()));
  });

  it("writes object keys in a fixed order", () => {
    assert.equal(stableJson({ b: 1, a: { d: 1, c: 2 } }), '{"a":{"c":2,"d":1},"b":1}');
    assert.equal(editTask({ previousPlans: { z: 1, a: 2 } }), editTask({ previousPlans: { a: 2, z: 1 } }));
  });
});

describe("directorSystem", () => {
  const text = directorSystem(CATALOGUE);

  it("names the role, the tenets and the carry-over rule", () => {
    assert.match(text, /RepostAI Director/);
    assert.match(text, /never publish/i);
    assert.match(text, /NEVER change the creator's core claim/);
    assert.match(text, /Earlier packs are about other videos/);
  });

  it("carries the platform limits and window guidance", () => {
    assert.match(text, /tiktok: max 60s, 9:16, caption <= 2200 chars/);
    assert.match(text, /x: max 140s/);
    assert.match(text, /tiktok: 12–45s/);
    assert.match(text, /instagram: 15–50s/);
    assert.match(text, /x: 8–25s/);
    assert.match(text, /hook = the first intelligible sentence/);
    assert.match(text, /reason = the clock range/);
    assert.match(text, /Do not use #fyp, #repostai or #creators/);
  });

  it("carries the skill choice rules of spec C.5", () => {
    assert.match(text, /hype-reel only for high-energy moments of 30 seconds or less/);
    assert.match(text, /weight -0\.5 or lower/);
    assert.match(text, /The three clips may use different skills/);
  });

  it("lists the catalogue sorted by id, one line each", () => {
    const lines = text.split("\n").filter((line) => line.startsWith("- ") && line.includes(" — "));
    assert.deepEqual(lines.map((line) => line.split(":")[0]), ["- clean-default", "- hype-reel", "- punchy-talking-head"]);
    assert.equal(
      catalogueLines([CATALOGUE[1]]),
      "- clean-default: Clean minimal — Light jump cuts, plain readable captions and a clean grade. Safe for any video. (best for: talking_head, interview, presentation, vlog, other)",
    );
  });

  it("handles an empty catalogue", () => {
    assert.match(directorSystem([]), /no skills available/);
  });
});

describe("sourceBlock", () => {
  it("puts the style memory first, then title, duration and transcript", () => {
    const text = sourceBlock(SOURCE);
    assert.ok(text.indexOf("Keep hooks under 9 words.") < text.indexOf("Source title:"));
    assert.ok(text.indexOf("Source title:") < text.indexOf("Duration seconds: 96"));
    assert.ok(text.indexOf("Duration seconds: 96") < text.indexOf("Transcript (timestamped):"));
    assert.ok(text.includes("[00:01:30] That is the whole product"));
    assert.equal(text.includes("truncated"), false);
  });

  it("says unknown for a missing duration and tolerates a missing voice or memory", () => {
    const text = sourceBlock({ title: "T", transcript: "[00:00:01] hi" });
    assert.match(text, /Duration seconds: unknown/);
    assert.match(text, /^Source title: T/);
  });

  it("cuts a long transcript at a line boundary and says where", () => {
    const transcript = Array.from({ length: 50 }, (_, i) => `[00:00:${String(i).padStart(2, "0")}] line number ${i}`).join("\n");
    const text = sourceBlock({ ...SOURCE, transcript, maxChars: 200 });
    assert.match(text, /Transcript truncated after 0:0\d/);
    const kept = text.split("Transcript (timestamped):\n")[1].split("\n\nTranscript truncated")[0];
    assert.ok(kept.length <= 200);
    assert.ok(kept.split("\n").every((line) => /^\[00:00:\d\d\] line number \d+$/.test(line)), "no half line");
  });

  it("truncateTranscript returns the last second kept, or null when nothing is cut", () => {
    assert.deepEqual(truncateTranscript("[00:00:01] a", 100), { text: "[00:00:01] a", truncatedAtSec: null });
    const cut = truncateTranscript("[00:00:01] a\n[00:01:05] b\n[00:02:00] c", 28);
    assert.equal(cut.truncatedAtSec, 65);
    assert.equal(cut.text, "[00:00:01] a\n[00:01:05] b");
  });
});

describe("styleMemoryPrompt", () => {
  it("is empty for no memory or an empty one", () => {
    assert.equal(styleMemoryPrompt(null), "");
    assert.equal(styleMemoryPrompt({ rules: [], skillPreferences: [] }), "");
  });

  it("formats rules as [kind][platform][scope] text and preferences as prefer|avoid", () => {
    const text = styleMemoryPrompt({
      rules: [{ text: "Skip cold intros.", kind: "avoid", platform: "all", scope: "moment" }],
      skillPreferences: [
        { skillId: "hype-reel", platform: "tiktok", weight: -0.8, reason: "x" },
        { skillId: "clean-default", platform: "all", weight: 0.6, reason: "y" },
        { skillId: "neutral-one", platform: "x", weight: 0, reason: "z" },
      ],
    });
    assert.match(text, /- \[avoid\]\[all\]\[moment\] Skip cold intros\./);
    assert.match(text, /- avoid hype-reel on tiktok \(-0\.8\)/);
    assert.match(text, /- prefer clean-default on all \(0\.6\)/);
    assert.equal(text.includes("neutral-one"), false);
  });
});

describe("pack and draft tasks", () => {
  it("asks for one clip per platform and either a free or a fixed skill", () => {
    assert.match(packTask({}), /exactly one clip per platform/);
    assert.match(packTask({}), /Choose the skill for each clip from the catalogue/);
    assert.match(packTask({ skillId: "hype-reel" }), /The creator fixed the skill: hype-reel\. Use it for every clip/);
  });

  it("states the four artifact limits", () => {
    const text = draftsTask();
    assert.match(text, /at most 280 characters/);
    assert.match(text, /4–6 slides/);
    assert.match(text, /LinkedIn|linkedinPost: professional/);
  });

  it("labels overview frames", () => {
    assert.equal(overviewFrameLabel(3, 8, 192), "Frame 3 of 8 — 3:12");
  });
});

describe("clock labels", () => {
  it("formats m:ss, h:mm:ss and one-decimal seconds", () => {
    assert.equal(clockLabel(0), "0:00");
    assert.equal(clockLabel(192), "3:12");
    assert.equal(clockLabel(3725), "1:02:05");
    assert.equal(clockLabel(8, 1), "0:08.0");
    assert.equal(clockLabel(30, 1), "0:30.0");
    assert.equal(clockLabel(12.44, 1), "0:12.4");
    assert.equal(clockLabel(59.96, 1), "1:00.0");
    assert.equal(clockLabel(-4), "0:00");
  });
});

describe("planEdits layout", () => {
  it("writes the clip block of spec B.3.3", () => {
    const text = clipBlock(sampleClipInput("tiktok", skillInput("punchy-talking-head", PUNCHY_PRESET)));
    const lines = text.split("\n");
    assert.equal(lines[0], "### Clip tiktok — window 0:08.0–0:13.0 — skill punchy-talking-head");
    assert.equal(lines[1], "Segments: s1 8.00–10.40 (w0–w5) | s2 10.40–13.00 (w6–w10)");
    assert.equal(lines[2], "Words: [8.0] w0 Hey w1 so w2 um w3 I w4 used w5 to [10.4] w6 spend w7 four w8 hours w9 chopping w10 clips");
  });

  it("gives the editor the pack's title card, so the title is kept unless the clip no longer says it", () => {
    const text = clipBlock({ ...sampleClipInput(), titleCard: "Stop  chopping clips", hook: "I used to spend four hours" });
    assert.equal(text.split("\n")[1], "Title card from the pack: Stop chopping clips");
    assert.match(editorSystem(), /Return it word for word unless the words kept in this clip no longer say it/);
    assert.match(editorSystem(), /Never use removeWords to trim its first or last words/);
    assert.match(editorSystem(), /code keeps any tangent that starts or ends inside a sentence/);
  });

  it("puts one time stamp per cue and clip-local word indices", () => {
    const text = clipBlock(sampleClipInput());
    assert.equal(text.match(/\[\d+\.\d\]/g).length, 2);
    assert.ok(text.includes("w0 Hey"));
  });

  it("describes what a preset allows", () => {
    assert.equal(
      presetSummary(CLEAN_PRESET),
      "transitions allowed: cut; zoom off; no sound effects; grade presets: clean, neutral, warm, cool; reframe: subject (no pan); removals allowed: fillers; no colour emphasis",
    );
    assert.equal(
      presetSummary(PUNCHY_PRESET),
      "transitions allowed: cut, zoom, flash; zoom on (punch, scale up to 1.25, at least 3s apart); sound effects allowed: sfx:pop, sfx:whoosh, sfx:hit, sfx:tick (at most 6); grade presets: punchy, clean, vivid, warm; reframe: subject (no pan); removals allowed: fillers, false starts, repetitions; emphasis: up to 1 per caption chunk",
    );
  });

  it("lists each distinct skill once, sorted by id, with its limits", () => {
    const text = skillsBlock([
      sampleClipInput("tiktok", skillInput("punchy-talking-head", PUNCHY_PRESET)),
      sampleClipInput("instagram"),
      sampleClipInput("x"),
    ]);
    assert.equal(text.match(/## Skill /g).length, 2);
    assert.ok(text.indexOf("## Skill clean-default (Clean minimal)") < text.indexOf("## Skill punchy-talking-head"));
    assert.match(text, /Body of clean-default\.\nLimits: transitions allowed: cut;/);
  });

  it("labels frames with the segment they fall in", () => {
    const segments = sampleClipInput().segments;
    assert.equal(editFrameLabel("tiktok", { t: 12.44 }, segments), "Clip tiktok · segment s2 · 0:12.4");
    assert.equal(editFrameLabel("tiktok", { t: 40 }, segments), "Clip tiktok · segment ? · 0:40.0");
  });

  it("closes with the task, plus instructions and previous plans for a re-edit", () => {
    assert.equal(editTask(), "Plan the edit of every clip above.");
    const text = editTask({ instructions: "  Zoom less  ", previousPlans: [{ platform: "tiktok" }] });
    assert.match(text, /previous plans/);
    assert.match(text, /\[\{"platform":"tiktok"\}\]/);
    assert.match(text, /Zoom less$/);
  });

  it("tells the editor to use indices that exist and never to write times", () => {
    const text = editorSystem();
    assert.match(text, /word indices \(w0, w1, \.\.\.\) and segment ids/);
    assert.match(text, /never write times/);
    assert.match(text, /never a word that carries the claim/);
    assert.match(text, /one entry per candidate segment/);
    assert.match(text, /0\.25, 0\.5 and 0\.75/);
    assert.match(text, /at most 7 words/);
  });
});

describe("distill, follow-up and chat prompts", () => {
  it("states the anti-copy rule and the 20-rule cap", () => {
    assert.match(distillSystem(), /never quotes or paraphrases a line from any video/);
    assert.match(distillSystem(), /At most 20 rules/);
  });

  it("lists the current rules and every evidence section", () => {
    const text = distillTask({
      rules: [{ text: "Skip intros.", kind: "avoid", platform: "all", scope: "moment", evidence: 2 }],
      reviews: ["tiktok: approve, 9-word hook"],
      notes: ["shorter please"],
      edits: ["on tiktok switched skill hype-reel -> punchy-talking-head"],
      skillsUsed: ["tiktok: punchy-talking-head"],
    });
    assert.match(text, /\[avoid\]\[all\]\[moment\] \(evidence 2\) Skip intros\./);
    assert.match(text, /Recent reviews \(style only\):\n- tiktok: approve/);
    assert.match(text, /Creator notes \(the creator's own words\):\n- shorter please/);
    assert.match(text, /Rewrite the style memory\.$/);
    assert.match(distillTask({}), /\(no rules yet\)/);
    assert.match(distillTask({}), /Recent reviews \(style only\): none/);
  });

  it("tells the follow-up which skill edited which clip, so it cannot claim one skill for all", () => {
    const text = followUpTask({
      title: "My video",
      platforms: ["tiktok", "x"],
      skills: ["clean-default", "punchy-talking-head"],
      clips: [{ platform: "tiktok", skillId: "punchy-talking-head", skillName: "Punchy talking head" }, { platform: "x", skillId: "clean-default", skillName: null }],
    });
    assert.match(text, /- tiktok: Punchy talking head \(punchy-talking-head\)\n- x: clean-default/);
    assert.doesNotMatch(text, /Skills used:/);
    assert.match(text, /Name a skill only for the clips listed with it above/);
  });

  it("asks for a reminder and a next move with their limits", () => {
    const text = followUpTask({ title: "My video", platforms: ["tiktok", "x"], skills: ["clean-default"] });
    assert.match(text, /"My video" are ready for human review/);
    assert.match(text, /Platforms: tiktok, x/);
    assert.match(text, /at most 200 characters/);
    assert.match(text, /at most 160 characters/);
  });

  it("keeps the chat advisory and gives the context as a separate message", () => {
    assert.match(chatSystem(CATALOGUE), /never claim to have edited/);
    const context = chatContextMessage({ memory: null, packs: [{ title: "Pack A", status: "ready", skills: ["clean-default"] }] });
    assert.match(context, /No style rules saved yet\./);
    assert.match(context, /- Pack A \(ready; skills: clean-default\)/);
  });
});

describe("blocks", () => {
  it("marks only cached blocks with cache_control", () => {
    assert.deepEqual(textBlock("a"), { type: "text", text: "a" });
    assert.deepEqual(cachedBlock("a"), { type: "text", text: "a", cache_control: { type: "ephemeral" } });
  });
});

describe("buildReviewMemoryMessage", () => {
  it("keeps today's message word for word, with no reviewed text in it", () => {
    const message = buildReviewMemoryMessage({
      title: "Sample",
      platform: "tiktok",
      action: "edit",
      originalHook: "One two three four five six",
      editedHook: "One two three",
      originalCaption: "a b c",
      editedCaption: "a b c d e",
      note: "shorter, more aggressive",
    });
    assert.equal(
      message,
      [
        "Creator review (do NOT publish):",
        "Video: Sample",
        "Platform: tiktok",
        "Action: edit",
        "Style: cut the hook from 6 to 3 words and grew the caption from 3 to 5 words",
        "Creator note: shorter, more aggressive",
        "Remember the style as a standing preference for future packages on this platform, not the wording: lines from this video must never appear in another video's package. Confirm in one sentence. Do not propose new clips.",
      ].join("\n"),
    );
    assert.equal(message.includes("One two three four"), false);
  });

  it("falls back to 'source video' and skips the note line when there is none", () => {
    const message = buildReviewMemoryMessage({ platform: "x", action: "approve", originalHook: "Why?", originalCaption: "Short one" });
    assert.match(message, /^Creator review \(do NOT publish\):\nVideo: source video\nPlatform: x\nAction: approve\nStyle: 1-word hook \(a question\), 2-word caption\nRemember/);
    assert.equal(message.includes("Creator note"), false);
  });
});

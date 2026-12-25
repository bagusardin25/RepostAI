import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { EditSummary, SkillDetail } from "./api";
import { checksLabel, editChips, renderModeWarning } from "./edit-summary";
import {
  buildReEditRequest,
  choicesFromPreset,
  duplicateInput,
  formFromSkill,
  presetGroups,
  suggestCopyId,
} from "./skills";
import { clipLines } from "./transcript";

const preset = {
  schemaVersion: 1,
  extends: null,
  pacing: { minSilenceSec: 0.3, targetDurationSec: { tiktok: [15, 35] } },
  reframe: { mode: "subject", defaultFocus: { cx: 0.5, cy: 0.4 } },
  zoom: { enabled: true, scale: 1.15, maxScale: 1.25 },
  subtitles: { effect: "karaoke", uppercase: true, emphasis: { enabled: true, colours: ["#FFE14D"] } },
  hook: { enabled: true },
  grade: { preset: "punchy", allowedPresets: ["punchy", "clean", "vivid"] },
  audio: { loudnessLufs: -14, sfx: { enabled: true }, music: { enabled: false, sound: "bed:pulse" } },
};

const skill: SkillDetail = {
  id: "punchy-talking-head",
  name: "Punchy talking head",
  description: "Fast cuts.",
  version: "1.0.0",
  tags: ["fast"],
  bestFor: ["talking_head"],
  source: "builtin",
  overridesBuiltin: false,
  extends: null,
  valid: true,
  body: "## When to use\n- Always.",
  preset,
  rawPreset: preset,
  assets: [],
};

describe("re-edit request", () => {
  it("sends nothing when nothing changed", () => {
    const choices = choicesFromPreset(skill.id, preset, "Old title");
    const request = buildReEditRequest(choices, {
      currentSkillId: skill.id,
      preset,
      titleCard: "Old title",
      claudeConfigured: false,
    });
    assert.deepEqual(request, {});
  });

  it("sends a skill switch as skillId and only the changed tweaks", () => {
    const choices = { ...choicesFromPreset("hype-reel", preset, "Old title"), gradePreset: "vivid", zoomScale: 1.3 };
    const request = buildReEditRequest(choices, {
      currentSkillId: skill.id,
      preset,
      titleCard: "Old title",
      claudeConfigured: false,
    });
    assert.equal(request.skillId, "hype-reel");
    assert.deepEqual(request.tweaks, { zoom: { scale: 1.3, maxScale: 1.3 }, grade: { preset: "vivid" } });
    assert.equal(request.hook, undefined);
  });

  it("sends a new title, and instructions only when Claude is configured", () => {
    const choices = { ...choicesFromPreset(skill.id, preset, "New title "), instructions: "cut the intro" };
    const without = buildReEditRequest(choices, { currentSkillId: skill.id, preset, titleCard: "Old", claudeConfigured: false });
    assert.deepEqual(without, { hook: "New title" });
    const withClaude = buildReEditRequest(choices, { currentSkillId: skill.id, preset, titleCard: "Old", claudeConfigured: true });
    assert.deepEqual(withClaude, { hook: "New title", instructions: "cut the intro" });
  });

  it("turns zooms and sound on and off", () => {
    const choices = { ...choicesFromPreset(skill.id, preset, "t"), zoomEnabled: false, musicEnabled: true, sfxEnabled: false };
    const request = buildReEditRequest(choices, { currentSkillId: skill.id, preset, titleCard: "t", claudeConfigured: false });
    assert.deepEqual(request.tweaks, { zoom: { enabled: false }, audio: { music: { enabled: true }, sfx: { enabled: false } } });
  });

  it("keeps the zoom strength inside 1.05 to 1.35", () => {
    const choices = choicesFromPreset(skill.id, { ...preset, zoom: { enabled: true, scale: 1.6, maxScale: 1.6 } }, "t");
    assert.equal(choices.zoomScale, 1.35);
  });
});

describe("duplicate a skill", () => {
  it("suggests a free id", () => {
    assert.equal(suggestCopyId("clean-default", ["clean-default"]), "clean-default-copy");
    assert.equal(suggestCopyId("clean-default", ["clean-default-copy"]), "clean-default-copy-2");
  });

  it("extends the source and sends only what changed", () => {
    const form = { ...formFromSkill(skill, [skill.id]), captionEffect: "pop", gradePreset: "clean" };
    const input = duplicateInput(skill, form);
    assert.equal(input.id, "punchy-talking-head-copy");
    assert.equal(input.name, "Punchy talking head (copy)");
    assert.deepEqual(input.preset, {
      schemaVersion: 1,
      extends: "punchy-talking-head",
      subtitles: { effect: "pop" },
      grade: { preset: "clean" },
    });
    assert.equal(input.body, skill.body);
    assert.deepEqual(input.bestFor, ["talking_head"]);
  });
});

describe("preset groups", () => {
  it("groups settings the way an editor reads them", () => {
    const groups = presetGroups(preset);
    assert.deepEqual(
      groups.map((group) => group.label),
      ["Pacing", "Framing", "Zoom", "Captions", "Hook", "Grade", "Audio"],
    );
    const captions = groups.find((group) => group.key === "subtitles")!;
    assert.ok(captions.rows.some((row) => row.label === "emphasis · colours" && row.value === "#FFE14D"));
    const pacing = groups.find((group) => group.key === "pacing")!;
    assert.ok(pacing.rows.some((row) => row.label === "target duration sec" && row.value === "tiktok 15–35"));
  });
});

describe("edit summary chips", () => {
  const edit: EditSummary = {
    durationSec: 24.3,
    windowSec: 28.5,
    removedSec: 4.2,
    cuts: 9,
    wordsRemoved: 6,
    reframeMode: "subject",
    zooms: 3,
    transitions: {},
    subtitleEffect: "karaoke",
    emphasisWords: 4,
    hook: true,
    grade: "punchy",
    lut: false,
    sfx: 2,
    music: null,
    loudnessLufs: -14,
    notes: [],
  };

  it("says what the edit did", () => {
    assert.deepEqual(editChips(edit), [
      "−4.2 s dead air",
      "9 cuts",
      "3 zooms",
      "framed on the subject",
      "karaoke captions",
      "punchy grade",
      "2 sounds",
    ]);
  });

  it("leaves out what did not happen", () => {
    const chips = editChips({ ...edit, removedSec: 0, cuts: 1, zooms: 0, sfx: 0, subtitleEffect: null, music: "bed:pad" });
    assert.deepEqual(chips, ["1 cut", "framed on the subject", "punchy grade", "music bed"]);
    assert.deepEqual(editChips(null), []);
  });

  it("labels checks and safe renders", () => {
    const checks = {
      status: "warn" as const,
      renderMode: "safe" as const,
      items: [
        { id: "a", status: "pass" as const, message: "ok" },
        { id: "b", status: "warn" as const, message: "kept filler" },
      ],
    };
    assert.equal(checksLabel(checks), "1 warning");
    assert.match(renderModeWarning(checks) ?? "", /safe mode/);
    assert.equal(renderModeWarning({ ...checks, renderMode: "full" }), null);
    assert.equal(checksLabel({ ...checks, status: "pass" }), "Checks passed");
  });
});

describe("clip transcript lines", () => {
  it("uses the output-time cues of an edited clip", () => {
    const lines = clipLines(
      { startSec: 60, endSec: 90, transcriptCues: [{ start: 0, end: 1.2, text: " First " }, { start: 1.2, end: 2, text: "" }] },
      "[01:00] ignored",
    );
    assert.deepEqual(lines, [{ startSec: 0, endSec: 1.2, text: "First" }]);
  });

  it("falls back to the pack transcript for older clips", () => {
    const lines = clipLines({ startSec: 60, endSec: 90, transcriptCues: null }, "[01:00] Hello\n[01:10] World");
    assert.deepEqual(
      lines.map((line) => [line.startSec, line.text]),
      [
        [0, "Hello"],
        [10, "World"],
      ],
    );
  });
});

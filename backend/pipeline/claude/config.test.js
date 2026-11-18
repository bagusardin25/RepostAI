import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { claudeConfig, effortSummary, TASK_NAMES } from "./config.js";

describe("claudeConfig defaults", () => {
  const cfg = claudeConfig({});

  it("uses Opus 5.5, fallbacks on, 3 parallel calls and a 400k transcript cap", () => {
    assert.equal(cfg.model, "claude-opus-5-5");
    assert.equal(cfg.fallbacks, true);
    assert.equal(cfg.maxParallel, 3);
    assert.equal(cfg.transcriptMaxChars, 400_000);
  });

  it("has every task of the spec table", () => {
    assert.deepEqual(Object.keys(cfg.tasks), TASK_NAMES);
  });

  it("matches the efforts, max tokens, timeouts and wait budgets of section B.3", () => {
    const row = (name) => {
      const task = cfg.tasks[name];
      return [task.effort, task.maxTokens, task.timeoutMs / 1000, task.waitMs === null ? null : task.waitMs / 1000];
    };
    assert.deepEqual(row("planPack"), ["high", 32000, 240, 300]);
    assert.deepEqual(row("writeDrafts"), ["high", 16000, 180, 240]);
    assert.deepEqual(row("planEdits"), ["high", 32000, 240, 300]);
    assert.deepEqual(row("distillStyle"), ["medium", 8000, 120, null]);
    assert.deepEqual(row("writeFollowUp"), ["low", 2000, 60, 90]);
    assert.deepEqual(row("chatReply"), ["medium", 8000, 120, null]);
  });
});

describe("claudeConfig environment", () => {
  it("reads overrides on every call", () => {
    const env = { CLAUDE_MODEL: "claude-sonnet-5-5", CLAUDE_MAX_PARALLEL: "5", CLAUDE_TRANSCRIPT_MAX_CHARS: "1000" };
    const cfg = claudeConfig(env);
    assert.equal(cfg.model, "claude-sonnet-5-5");
    assert.equal(cfg.maxParallel, 5);
    assert.equal(cfg.transcriptMaxChars, 1000);
    env.CLAUDE_MODEL = "other";
    assert.equal(claudeConfig(env).model, "other");
  });

  it("falls back to the default for an unknown effort value", () => {
    const cfg = claudeConfig({ CLAUDE_EFFORT_PLAN: "turbo", CLAUDE_EFFORT_EDIT: "", CLAUDE_EFFORT_CHAT: "ultra" });
    assert.equal(cfg.tasks.planPack.effort, "high");
    assert.equal(cfg.tasks.planEdits.effort, "high");
    assert.equal(cfg.tasks.chatReply.effort, "medium");
  });

  it("accepts every effort level, case-insensitively", () => {
    for (const level of ["low", "medium", "high", "xhigh", "max"]) {
      assert.equal(claudeConfig({ CLAUDE_EFFORT_EDIT: level.toUpperCase() }).tasks.planEdits.effort, level);
    }
  });

  it("turns server-side fallbacks off with CLAUDE_FALLBACKS=off only", () => {
    assert.equal(claudeConfig({ CLAUDE_FALLBACKS: "off" }).fallbacks, false);
    assert.equal(claudeConfig({ CLAUDE_FALLBACKS: "OFF" }).fallbacks, false);
    assert.equal(claudeConfig({ CLAUDE_FALLBACKS: "on" }).fallbacks, true);
    assert.equal(claudeConfig({ CLAUDE_FALLBACKS: "" }).fallbacks, true);
  });

  it("ignores a bad parallel limit or transcript cap", () => {
    const cfg = claudeConfig({ CLAUDE_MAX_PARALLEL: "zero", CLAUDE_TRANSCRIPT_MAX_CHARS: "-5" });
    assert.equal(cfg.maxParallel, 3);
    assert.equal(cfg.transcriptMaxChars, 400_000);
  });

  it("keeps writeDrafts effort equal to planPack's, whatever the env says", () => {
    for (const value of ["low", "medium", "xhigh", "bogus", undefined]) {
      const cfg = claudeConfig({ CLAUDE_EFFORT_PLAN: value, CLAUDE_EFFORT_EDIT: "low" });
      assert.equal(cfg.tasks.writeDrafts.effort, cfg.tasks.planPack.effort);
    }
  });
});

describe("effortSummary", () => {
  it("lists the six efforts the Director page shows", () => {
    assert.deepEqual(effortSummary({}), {
      plan: "high", edit: "high", drafts: "high", distill: "medium", followUp: "low", chat: "medium",
    });
  });
});

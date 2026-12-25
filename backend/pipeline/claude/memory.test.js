import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-memory-"));
process.env.DATA_DIR = dataDir;
for (const name of ["DATABASE_URL", "SKILLS_DIR", "SOUNDS_DIR", "RENDER_TMP_DIR", "VIDEO_KIT_DIR"]) delete process.env[name];

const { getDb } = await import("../../db/client.js");
const memory = await import("./memory.js");

after(async () => {
  (await getDb()).close();
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    // Windows can keep the SQLite file locked briefly; a leftover temp dir is harmless.
  }
});

describe("style memory", () => {
  it("starts empty at version 0", async () => {
    assert.deepEqual(await memory.getStyleMemory(), memory.emptyMemory());
    assert.equal(memory.emptyMemory().version, 0);
  });

  it("derives rule ids from platform, kind and text", () => {
    assert.match(memory.ruleId("tiktok", "keep", "Short hooks."), /^r[0-9a-f]{8}$/);
    assert.equal(memory.ruleId("tiktok", "keep", "Short hooks."), memory.ruleId("tiktok", "keep", "Short hooks."));
    assert.notEqual(memory.ruleId("tiktok", "keep", "Short hooks."), memory.ruleId("x", "keep", "Short hooks."));
    assert.notEqual(memory.ruleId("tiktok", "keep", "Short hooks."), memory.ruleId("tiktok", "avoid", "Short hooks."));
  });

  it("saves a version with ids, clamped values and three change bullets at most", async () => {
    const saved = await memory.saveStyleMemory(
      {
        rules: [
          { text: "  Keep   hooks short.  ", kind: "keep", platform: "tiktok", scope: "hook", evidence: 3 },
          { text: "Keep hooks short.", kind: "keep", platform: "tiktok", scope: "hook", evidence: 1 },
          { text: "Skip intros.", kind: "bogus", platform: "nowhere", scope: "weird", evidence: 0 },
          { text: "   " },
        ],
        skillPreferences: [
          { skillId: "hype-reel", platform: "tiktok", weight: 5, reason: "x" },
          { skillId: "", platform: "x", weight: 1 },
        ],
        summary: "Short and direct.",
        changes: ["a", "b", "c", "d"],
      },
      { source: "claude" },
    );
    assert.equal(saved.version, 1);
    assert.equal(saved.source, "claude");
    assert.equal(saved.rules.length, 2, "duplicates and empty rules are dropped");
    assert.deepEqual(saved.rules[0], { id: memory.ruleId("tiktok", "keep", "Keep hooks short."), text: "Keep hooks short.", kind: "keep", platform: "tiktok", scope: "hook", evidence: 3, source: "claude" });
    assert.deepEqual([saved.rules[1].kind, saved.rules[1].platform, saved.rules[1].scope, saved.rules[1].evidence], ["keep", "all", "other", 1]);
    assert.deepEqual(saved.skillPreferences, [{ skillId: "hype-reel", platform: "tiktok", weight: 1, reason: "x" }]);
    assert.deepEqual(saved.changes, ["a", "b", "c"]);
    assert.equal(typeof saved.updatedAt, "number");
  });

  it("caps rules at 20, dropping the weakest evidence first and never a manual rule", async () => {
    const rules = Array.from({ length: 25 }, (_, n) => ({ text: `Rule number ${n}`, evidence: n === 24 ? 1 : 2 + (n % 5), kind: "keep", platform: "all", scope: "other" }));
    rules.push({ text: "My own rule", evidence: 1, source: "manual" });
    const saved = await memory.saveStyleMemory({ rules }, { source: "claude" });
    assert.equal(saved.rules.length, 20);
    assert.ok(saved.rules.some((rule) => rule.text === "My own rule"), "manual rule kept");
    assert.equal(saved.rules.some((rule) => rule.text === "Rule number 24"), false, "weakest evidence dropped");
  });

  it("adds a manual rule as a new version and ignores a repeat of the same rule", async () => {
    const before = await memory.getStyleMemory();
    const added = await memory.addRule({ text: "Never open on a greeting.", kind: "avoid", platform: "tiktok", scope: "moment" });
    assert.equal(added.version, before.version + 1);
    assert.equal(added.source, "manual");
    const rule = added.rules.find((item) => item.text === "Never open on a greeting.");
    assert.deepEqual([rule.kind, rule.platform, rule.scope, rule.evidence, rule.source], ["avoid", "tiktok", "moment", 1, "manual"]);
    const again = await memory.addRule({ text: "Never open on a greeting.", kind: "avoid", platform: "tiktok", scope: "moment" });
    assert.equal(again.version, added.version);
  });

  it("refuses an empty manual rule and trims a long one to 140 characters", async () => {
    await assert.rejects(memory.addRule({ text: "  " }), /some text/);
    const added = await memory.addRule({ text: "x".repeat(300), kind: "keep" });
    assert.ok(added.rules.some((rule) => rule.text.length === 140));
  });

  it("deletes a rule as a new manual version; an unknown id changes nothing", async () => {
    const current = await memory.getStyleMemory();
    const target = current.rules.find((rule) => rule.text === "Never open on a greeting.");
    const after = await memory.deleteRule(target.id);
    assert.equal(after.version, current.version + 1);
    assert.equal(after.source, "manual");
    assert.equal(after.rules.some((rule) => rule.id === target.id), false);
    const unchanged = await memory.deleteRule("rffffffff");
    assert.equal(unchanged.version, after.version);
  });

  it("keeps sandbox memory out of production and lets previews see the newest of either", async () => {
    const production = await memory.getStyleMemory();
    const sandbox = await memory.saveStyleMemory({ rules: [{ text: "Sandbox only rule." }] }, { sandbox: true, source: "claude" });
    assert.equal(sandbox.version, production.version + 1);
    assert.equal((await memory.getStyleMemory({ sandbox: false })).version, production.version);
    assert.equal((await memory.getStyleMemory({ sandbox: true })).version, sandbox.version);
    assert.equal((await memory.getStyleMemory({ sandbox: false })).rules.some((rule) => rule.text === "Sandbox only rule."), false);
  });

  it("lists versions with their rule counts", async () => {
    const versions = await memory.memoryVersions();
    assert.ok(versions.length >= 3);
    assert.deepEqual(Object.keys(versions[0]), ["version", "createdAt", "source", "ruleCount"]);
    assert.ok(versions[0].version > versions[versions.length - 1].version);
    const withSandbox = await memory.memoryVersions({ includeSandbox: true });
    assert.equal(withSandbox.length, versions.length + 1);
  });

  it("formats the memory for a prompt through styleMemoryPrompt", async () => {
    const view = await memory.getStyleMemory();
    const text = memory.styleMemoryPrompt(view);
    assert.match(text, /^Creator style rules/);
    assert.match(text, /\[keep\]\[all\]\[other\]/);
  });
});

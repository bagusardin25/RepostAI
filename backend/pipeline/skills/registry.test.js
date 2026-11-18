import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { validate } from "../../lib/json-schema.js";

// Skills live under a temp DATA_DIR; nothing of the real data folder is touched.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-skills-"));
process.env.DATA_DIR = dataDir;
for (const name of ["DATABASE_URL", "SKILLS_DIR", "SOUNDS_DIR", "RENDER_TMP_DIR", "VIDEO_KIT_DIR", "DEFAULT_SKILL_ID"]) {
  delete process.env[name];
}

const registry = await import("./registry.js");
const { parseCube, loadSchema } = await import("./validate.js");
const {
  DEFAULT_SKILL_ID, applyTweaks, builtinSkillsDir, deleteUserSkill, getSkill, listSkills, presetHash,
  resolveSkillAsset, saveUserSkill, skillCatalogue, skillsHealth, userSkillsDir,
} = registry;

const BUILTIN_IDS = ["cinematic-story", "clean-default", "educational-explainer", "hype-reel", "podcast-highlight", "punchy-talking-head"];
const HEADINGS = ["## When to use", "## Moments", "## Cutting", "## Framing and zooms", "## Captions and emphasis", "## Look and sound"];

after(() => {
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    // Windows may hold a handle on the temp dir.
  }
});

beforeEach(() => {
  fs.rmSync(userSkillsDir(), { recursive: true, force: true });
});

const cleanPreset = () => JSON.parse(fs.readFileSync(path.join(builtinSkillsDir(), "clean-default", "preset.json"), "utf8"));

function cube(size = 2) {
  const rows = [];
  for (let i = 0; i < size ** 3; i += 1) rows.push("0.500000 0.500000 0.500000");
  return Buffer.from(`TITLE "t"\nLUT_3D_SIZE ${size}\n${rows.join("\n")}\n`);
}

function skillInput(overrides = {}) {
  return {
    id: "my-skill",
    name: "My skill",
    description: "A user skill for tests.",
    body: "## When to use\n\nTesting.",
    preset: cleanPreset(),
    ...overrides,
  };
}

/** Writes a user skill folder by hand (as a user would). */
function writeUserSkill(id, { preset, meta = {}, body = "## When to use\n\nx", assets = {} } = {}) {
  const dir = path.join(userSkillsDir(), id);
  fs.mkdirSync(dir, { recursive: true });
  const header = { id, name: id, description: `Skill ${id}.`, version: "1.0.0", ...meta };
  const lines = Object.entries(header).map(([key, value]) => `${key}: ${Array.isArray(value) ? `[${value.join(", ")}]` : value}`);
  fs.writeFileSync(path.join(dir, "SKILL.md"), `---\n${lines.join("\n")}\n---\n${body}\n`);
  fs.writeFileSync(path.join(dir, "preset.json"), JSON.stringify(preset ?? cleanPreset(), null, 2));
  for (const [name, data] of Object.entries(assets)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), data);
  }
  return dir;
}

describe("built-in skills", () => {
  it("listSkills returns the six built-ins, sorted, all valid", async () => {
    const skills = await listSkills();
    assert.deepEqual(skills.map((skill) => skill.id), BUILTIN_IDS);
    for (const skill of skills) {
      assert.equal(skill.valid, true);
      assert.equal(skill.source, "builtin");
      assert.equal(skill.overridesBuiltin, false);
      assert.equal(skill.extends, null);
      assert.match(skill.version, /^\d+\.\d+\.\d+$/);
      assert.equal("dir" in skill, false);
      assert.equal("preset" in skill, false);
    }
  });

  it("the default skill id is clean-default and exists", async () => {
    assert.equal(DEFAULT_SKILL_ID, "clean-default");
    assert.ok(await getSkill(DEFAULT_SKILL_ID));
  });

  it("each body has the six headings in order and 25 to 60 lines", async () => {
    for (const id of BUILTIN_IDS) {
      const skill = await getSkill(id);
      const found = skill.body.split("\n").filter((line) => line.startsWith("## "));
      assert.deepEqual(found, HEADINGS, id);
      const lines = skill.body.split("\n").length;
      assert.ok(lines >= 25 && lines <= 60, `${id} has ${lines} lines`);
      assert.ok(skill.body.length <= 6000, id);
    }
  });

  it("every preset validates against the schema and has extends null", async () => {
    const schema = loadSchema("skill-preset.schema.json");
    for (const id of BUILTIN_IDS) {
      const skill = await getSkill(id);
      assert.deepEqual(validate(schema, skill.preset).errors, [], id);
      assert.equal(skill.preset.extends, null);
      assert.deepEqual(skill.preset, skill.rawPreset);
    }
  });

  it("transcribes the key C.6 values", async () => {
    const get = async (id) => (await getSkill(id)).preset;
    const clean = await get("clean-default");
    assert.equal(clean.pacing.minSilenceSec, 0.6);
    assert.equal(clean.zoom.enabled, false);
    assert.equal(clean.audio.loudnessLufs, -14);
    const punchy = await get("punchy-talking-head");
    assert.equal(punchy.subtitles.effect, "karaoke");
    assert.deepEqual(punchy.subtitles.emphasis.colours, ["#FFE14D", "#4DFF88"]);
    assert.equal(punchy.hook.boxColour, "#FFE14D");
    const podcast = await get("podcast-highlight");
    assert.equal(podcast.audio.music.enabled, true);
    assert.equal(podcast.audio.truePeakDb, -1.5);
    const cinematic = await get("cinematic-story");
    assert.equal(cinematic.grade.lut, "assets/teal-orange.cube");
    assert.equal(cinematic.grade.lutStrength, 0.6);
    assert.equal(cinematic.output.fps, 24);
    const explainer = await get("educational-explainer");
    assert.equal(explainer.reframe.mode, "fit-blur");
    assert.equal(explainer.hook.boxColour, "#1F5EFF");
    const hype = await get("hype-reel");
    assert.equal(hype.zoom.style, "mixed");
    assert.equal(hype.audio.loudnessLufs, -13);
    assert.equal(hype.subtitles.position, "center");
  });

  it("the cinematic LUT is a valid 17-point cube listed as an asset", async () => {
    const skill = await getSkill("cinematic-story");
    assert.deepEqual(skill.assets, ["assets/teal-orange.cube"]);
    const parsed = parseCube(fs.readFileSync(resolveSkillAsset(skill, "assets/teal-orange.cube"), "utf8"));
    assert.equal(parsed.size, 17);
    assert.equal(parsed.rows.length, 4913);
  });

  it("getSkill returns null for unknown or malformed ids", async () => {
    assert.equal(await getSkill("nope"), null);
    assert.equal(await getSkill("../clean-default"), null);
    assert.equal(await getSkill(undefined), null);
  });

  it("skillCatalogue lists id, name, description, tags and bestFor, sorted", async () => {
    const catalogue = await skillCatalogue();
    assert.deepEqual(catalogue.map((row) => row.id), BUILTIN_IDS);
    assert.deepEqual(Object.keys(catalogue[0]), ["id", "name", "description", "tags", "bestFor"]);
    assert.deepEqual(catalogue.find((row) => row.id === "podcast-highlight").bestFor, ["podcast", "interview"]);
  });

  it("skillsHealth counts built-in and user skills", async () => {
    assert.deepEqual(await skillsHealth(), { count: 6, builtin: 6, user: 0, errors: [] });
    await saveUserSkill(skillInput());
    assert.deepEqual(await skillsHealth(), { count: 7, builtin: 6, user: 1, errors: [] });
  });
});

describe("user skills: save, override, delete", () => {
  it("saves a new skill, lists it and leaves no staging folder", async () => {
    const result = await saveUserSkill(skillInput({ tags: ["a"], bestFor: ["vlog"] }));
    assert.deepEqual(result.errors, []);
    assert.equal(result.created, true);
    assert.equal(result.skill.id, "my-skill");
    assert.equal(result.skill.source, "user");
    assert.equal(result.skill.version, "1.0.0");
    assert.deepEqual(result.skill.tags, ["a"]);
    assert.deepEqual(fs.readdirSync(userSkillsDir()), ["my-skill"]);
    assert.deepEqual(fs.readdirSync(path.join(userSkillsDir(), "my-skill")).sort(), ["SKILL.md", "preset.json"]);
    assert.equal((await listSkills()).length, 7);
  });

  it("updating replaces SKILL.md and keeps earlier assets", async () => {
    const preset = cleanPreset();
    preset.grade.lut = "assets/look.cube";
    await saveUserSkill(skillInput({ preset, assets: [{ name: "look.cube", data: cube() }] }));
    const again = await saveUserSkill(skillInput({ preset, name: "Renamed", version: "1.1.0" }));
    assert.equal(again.created, false);
    assert.equal(again.skill.name, "Renamed");
    assert.equal(again.skill.version, "1.1.0");
    assert.deepEqual(again.skill.assets, ["assets/look.cube"]);
  });

  it("rejects invalid input and writes nothing", async () => {
    const bad = cleanPreset();
    bad.zoom.scale = 1.5;
    bad.zoom.maxScale = 1.2;
    const cases = [
      [skillInput({ preset: bad }), /zoom\/scale/],
      [skillInput({ id: "Bad_Id" }), /id: must match/],
      [skillInput({ name: "" }), /name: required/],
      [skillInput({ body: "" }), /body: required/],
      [skillInput({ version: "one" }), /version: must look like/],
      [skillInput({ preset: "{nope" }), /preset: not valid JSON/],
      [skillInput({ preset: 5 }), /preset: expected an object/],
      [skillInput({ bestFor: ["cooking_show"] }), /bestFor: unknown source kind/],
      [null, /expected an object/],
    ];
    for (const [input, pattern] of cases) {
      const result = await saveUserSkill(input);
      assert.equal(result.skill, null);
      assert.ok(result.errors.some((error) => pattern.test(error)), `${pattern}: ${result.errors}`);
    }
    const leftovers = fs.existsSync(userSkillsDir()) ? fs.readdirSync(userSkillsDir()) : [];
    assert.deepEqual(leftovers, []);
  });

  it("accepts the preset as JSON text (multipart form)", async () => {
    const result = await saveUserSkill(skillInput({ preset: JSON.stringify(cleanPreset()) }));
    assert.deepEqual(result.errors, []);
    assert.equal(result.skill.id, "my-skill");
  });

  it("refuses a built-in id without override, and an override replaces it entirely", async () => {
    const refused = await saveUserSkill(skillInput({ id: "clean-default" }));
    assert.equal(refused.skill, null);
    assert.equal(refused.conflict, true);
    assert.match(refused.errors[0], /built-in/);

    const preset = cleanPreset();
    preset.zoom = { ...preset.zoom, enabled: true };
    const saved = await saveUserSkill(skillInput({ id: "clean-default", name: "My clean", override: true, preset }));
    assert.deepEqual(saved.errors, []);
    const skills = await listSkills();
    assert.equal(skills.length, 6);
    const mine = skills.find((skill) => skill.id === "clean-default");
    assert.equal(mine.source, "user");
    assert.equal(mine.overridesBuiltin, true);
    assert.equal((await getSkill("clean-default")).preset.zoom.enabled, true);
  });

  it("deleting a user override brings the built-in back", async () => {
    await saveUserSkill(skillInput({ id: "hype-reel", name: "Mine", override: true }));
    assert.equal((await getSkill("hype-reel")).name, "Mine");
    assert.deepEqual(await deleteUserSkill("hype-reel"), { deleted: true, restoredBuiltin: true });
    const restored = await getSkill("hype-reel");
    assert.equal(restored.name, "Hype reel");
    assert.equal(restored.source, "builtin");
  });

  it("deleting a plain user skill, an unknown id and a built-in with no override", async () => {
    await saveUserSkill(skillInput());
    assert.deepEqual(await deleteUserSkill("my-skill"), { deleted: true, restoredBuiltin: false });
    assert.equal(await getSkill("my-skill"), null);
    assert.deepEqual(await deleteUserSkill("my-skill"), { deleted: false, restoredBuiltin: false });
    assert.deepEqual(await deleteUserSkill("clean-default"), { deleted: false, restoredBuiltin: false });
    assert.deepEqual(await deleteUserSkill("../x"), { deleted: false, restoredBuiltin: false });
    assert.equal((await listSkills()).length, 6);
  });

  it("an invalid user override is left out, the built-in stays, and the error is reported", async () => {
    const preset = cleanPreset();
    preset.grade.preset = "vivid";
    writeUserSkill("clean-default", { preset });
    const skills = await listSkills();
    assert.equal(skills.find((skill) => skill.id === "clean-default").source, "builtin");
    const health = await skillsHealth();
    assert.equal(health.errors.length, 1);
    assert.match(health.errors[0].error, /grade\/preset: vivid is not in grade\.allowedPresets/);
    assert.ok(health.errors[0].dir.endsWith("clean-default"));
  });

  it("a broken user folder is left out of the list and named in the errors", async () => {
    const dir = path.join(userSkillsDir(), "broken-one");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "SKILL.md"), "no frontmatter here");
    fs.writeFileSync(path.join(dir, "preset.json"), "{}");
    writeUserSkill("bad-json", {});
    fs.writeFileSync(path.join(userSkillsDir(), "bad-json", "preset.json"), "{not json");
    writeUserSkill("wrong-id", { meta: { id: "other-id" } });
    fs.mkdirSync(path.join(userSkillsDir(), "empty-dir"));
    const health = await skillsHealth();
    assert.equal(health.count, 6);
    const byDir = Object.fromEntries(health.errors.map((e) => [path.basename(e.dir), e.error]));
    assert.match(byDir["broken-one"], /must start with a --- line/);
    assert.match(byDir["bad-json"], /not valid JSON/);
    assert.match(byDir["wrong-id"], /must equal the folder name/);
    assert.match(byDir["empty-dir"], /SKILL\.md is missing/);
  });

  it("dot-prefixed folders (staging leftovers) are ignored", async () => {
    fs.mkdirSync(path.join(userSkillsDir(), ".my-skill.tmp-123"), { recursive: true });
    assert.deepEqual((await skillsHealth()).errors, []);
  });
});

describe("extends", () => {
  it("a partial preset merges onto the base: objects key by key, arrays replace", async () => {
    const result = await saveUserSkill({
      id: "punchy-boxed",
      name: "Punchy boxed",
      description: "Punchy with a plain hook.",
      body: "## When to use\n\nx",
      preset: { extends: "punchy-talking-head", hook: { style: "plain" }, subtitles: { emphasis: { colours: ["#00FF00"] } }, transitions: { allowed: ["cut"] } },
    });
    assert.deepEqual(result.errors, []);
    const skill = await getSkill("punchy-boxed");
    const base = (await getSkill("punchy-talking-head")).preset;
    assert.equal(skill.extends, "punchy-talking-head");
    assert.equal(skill.preset.extends, "punchy-talking-head");
    assert.equal(skill.preset.hook.style, "plain");
    assert.equal(skill.preset.hook.boxColour, base.hook.boxColour);
    assert.deepEqual(skill.preset.subtitles.emphasis.colours, ["#00FF00"]);
    assert.equal(skill.preset.subtitles.emphasis.scale, base.subtitles.emphasis.scale);
    assert.deepEqual(skill.preset.transitions.allowed, ["cut"]);
    assert.deepEqual(skill.rawPreset, { extends: "punchy-talking-head", hook: { style: "plain" }, subtitles: { emphasis: { colours: ["#00FF00"] } }, transitions: { allowed: ["cut"] } });
  });

  it("the merged result is validated, so a partial that breaks a rule is refused", async () => {
    const result = await saveUserSkill({
      id: "too-loud",
      name: "Too loud",
      description: "x",
      body: "## When to use\n\nx",
      preset: { extends: "clean-default", zoom: { scale: 1.5 } },
    });
    assert.equal(result.skill, null);
    assert.ok(result.errors.some((error) => /zoom\/scale: 1\.5 exceeds zoom\.maxScale 1\.1/.test(error)));
  });

  it("chains up to depth 3 resolve; depth 4 is an error", async () => {
    writeUserSkill("level-1", { preset: { extends: "clean-default", hook: { fontSize: 80 } } });
    writeUserSkill("level-2", { preset: { extends: "level-1", hook: { maxChars: 40 } } });
    writeUserSkill("level-3", { preset: { extends: "level-2", hook: { durationSec: 3 } } });
    writeUserSkill("level-4", { preset: { extends: "level-3", hook: { durationSec: 3.5 } } });
    const three = await getSkill("level-3");
    assert.equal(three.preset.hook.fontSize, 80);
    assert.equal(three.preset.hook.maxChars, 40);
    assert.equal(three.preset.hook.durationSec, 3);
    assert.equal(await getSkill("level-4"), null);
    const health = await skillsHealth();
    assert.ok(health.errors.some((e) => e.dir.endsWith("level-4") && /deeper than 3/.test(e.error)));
  });

  it("a cycle is an error for both skills", async () => {
    writeUserSkill("cycle-a", { preset: { extends: "cycle-b" } });
    writeUserSkill("cycle-b", { preset: { extends: "cycle-a" } });
    assert.equal(await getSkill("cycle-a"), null);
    assert.equal(await getSkill("cycle-b"), null);
    assert.ok((await skillsHealth()).errors.every((e) => /cycle/.test(e.error)));
  });

  it("extending an unknown skill is an error", async () => {
    writeUserSkill("orphan", { preset: { extends: "does-not-exist" } });
    assert.equal(await getSkill("orphan"), null);
    assert.match((await skillsHealth()).errors[0].error, /no such skill/);
  });

  it("a user skill with a built-in's id may extend that built-in", async () => {
    writeUserSkill("hype-reel", { preset: { extends: "hype-reel", zoom: { scale: 1.1 } } });
    const skill = await getSkill("hype-reel");
    assert.equal(skill.source, "user");
    assert.equal(skill.preset.zoom.scale, 1.1);
    assert.equal(skill.preset.zoom.maxScale, 1.35);
    assert.equal(skill.preset.audio.loudnessLufs, -13);
  });

  it("saving a change that would create a cycle with another skill is refused", async () => {
    writeUserSkill("base-skill", { preset: { extends: "clean-default" } });
    writeUserSkill("child-skill", { preset: { extends: "base-skill" } });
    const before = fs.readFileSync(path.join(userSkillsDir(), "base-skill", "preset.json"), "utf8");
    const result = await saveUserSkill(skillInput({ id: "base-skill", preset: { extends: "child-skill" } }));
    assert.equal(result.skill, null);
    assert.ok(result.errors.length >= 1);
    assert.equal(fs.readFileSync(path.join(userSkillsDir(), "base-skill", "preset.json"), "utf8"), before);
    assert.ok(await getSkill("child-skill"));
  });

  it("a skill that extends itself with no built-in of that id is an error", async () => {
    writeUserSkill("self-extend", { preset: { extends: "self-extend" } });
    assert.equal(await getSkill("self-extend"), null);
  });
});

describe("LUT assets", () => {
  it("accepts an uploaded .cube, sanitises its name and lists it", async () => {
    const preset = cleanPreset();
    preset.grade.lut = "assets/my-look.cube";
    const result = await saveUserSkill(skillInput({ preset, assets: [{ name: "my look.cube", data: cube() }] }));
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.skill.assets, ["assets/my-look.cube"]);
    assert.ok(fs.existsSync(resolveSkillAsset(result.skill, "assets/my-look.cube")));
  });

  it("refuses a LUT reference with no file, a non-.cube upload, an oversize or empty file, and more than 3 files", async () => {
    const preset = cleanPreset();
    preset.grade.lut = "assets/none.cube";
    assert.match((await saveUserSkill(skillInput({ preset }))).errors[0], /does not exist/);
    assert.match((await saveUserSkill(skillInput({ assets: [{ name: "x.txt", data: cube() }] }))).errors[0], /must be a \.cube file/);
    assert.match((await saveUserSkill(skillInput({ assets: [{ name: "x.cube", data: Buffer.alloc(0) }] }))).errors[0], /is empty/);
    assert.match((await saveUserSkill(skillInput({ assets: [{ name: "x.cube", data: Buffer.alloc(2 * 1024 * 1024 + 1, 35) }] }))).errors[0], /larger than 2 MB/);
    const four = ["a", "b", "c", "d"].map((name) => ({ name: `${name}.cube`, data: cube() }));
    assert.match((await saveUserSkill(skillInput({ assets: four }))).errors[0], /at most 3 files/);
    assert.equal(fs.existsSync(path.join(userSkillsDir(), "my-skill")), false);
  });

  it("an uploaded file that is not a real cube is refused when the preset uses it", async () => {
    const preset = cleanPreset();
    preset.grade.lut = "assets/bad.cube";
    const result = await saveUserSkill(skillInput({ preset, assets: [{ name: "bad.cube", data: Buffer.from("LUT_3D_SIZE 2\n0 0 0\n") }] }));
    assert.equal(result.skill, null);
    assert.match(result.errors[0], /not a valid \.cube file/);
  });

  it("a skill that extends cinematic-story and inherits its LUT is made self-contained on save", async () => {
    const result = await saveUserSkill({
      id: "my-cinema", name: "My cinema", description: "x", body: "## When to use\n\nx",
      preset: { extends: "cinematic-story", grade: { lutStrength: 0.4 } },
    });
    assert.deepEqual(result.errors, []);
    assert.equal(result.skill.preset.grade.lut, "assets/teal-orange.cube");
    assert.equal(result.skill.preset.grade.lutStrength, 0.4);
    assert.deepEqual(result.skill.assets, ["assets/teal-orange.cube"]);
    assert.ok(fs.existsSync(path.join(userSkillsDir(), "my-cinema", "assets", "teal-orange.cube")));
  });

  it("a hand-made folder that inherits the LUT finds it in the base skill's folder", async () => {
    writeUserSkill("hand-cinema", { preset: { extends: "cinematic-story" } });
    const skill = await getSkill("hand-cinema");
    assert.ok(skill, JSON.stringify((await skillsHealth()).errors));
    assert.deepEqual(skill.assets, []);
    const file = resolveSkillAsset(skill, "assets/teal-orange.cube");
    assert.ok(file.startsWith(path.join(builtinSkillsDir(), "cinematic-story")));
    assert.ok(fs.existsSync(file));
  });
});

describe("resolveSkillAsset", () => {
  const dir = path.join(builtinSkillsDir(), "cinematic-story");

  it("returns an absolute path inside the folder for a skill or a folder path", async () => {
    const skill = await getSkill("cinematic-story");
    const expected = path.join(dir, "assets", "teal-orange.cube");
    assert.equal(resolveSkillAsset(skill, "assets/teal-orange.cube"), expected);
    assert.equal(resolveSkillAsset(dir, "assets/teal-orange.cube"), expected);
    assert.equal(resolveSkillAsset({ dir }, "assets/teal-orange.cube"), expected);
  });

  it("refuses ../, absolute paths, empty paths and sneaky forms", () => {
    for (const rel of ["../preset.json", "assets/../../clean-default/preset.json", "..", "/etc/passwd", "C:\\Windows\\win.ini", "", "assets/../..", "..\\x"]) {
      assert.throws(() => resolveSkillAsset(dir, rel), /relative to the skill folder|escapes the skill folder/, rel);
    }
    assert.throws(() => resolveSkillAsset({ dir }, undefined), /relative/);
    assert.throws(() => resolveSkillAsset({}, "assets/x.cube"), /relative/);
  });

  it("allows a path with .. that stays inside", () => {
    assert.equal(resolveSkillAsset(dir, "assets/../assets/teal-orange.cube"), path.join(dir, "assets", "teal-orange.cube"));
  });
});

describe("applyTweaks", () => {
  it("merges and validates; the input preset is not changed", () => {
    const preset = cleanPreset();
    const before = structuredClone(preset);
    const { preset: out, errors } = applyTweaks(preset, { subtitles: { effect: "pop", popInMs: 90 }, hook: { style: "box" } });
    assert.deepEqual(errors, []);
    assert.equal(out.subtitles.effect, "pop");
    assert.equal(out.subtitles.popInMs, 90);
    assert.equal(out.subtitles.fontSize, 72);
    assert.equal(out.hook.style, "box");
    assert.deepEqual(preset, before);
  });

  it("arrays replace", () => {
    const { preset } = applyTweaks(cleanPreset(), { transitions: { allowed: ["cut", "fade"], default: "fade" } });
    assert.deepEqual(preset.transitions.allowed, ["cut", "fade"]);
  });

  it("returns errors and the original preset when the result is invalid", () => {
    const preset = cleanPreset();
    const { preset: out, errors } = applyTweaks(preset, { zoom: { scale: 5 }, hook: { animation: "spin" } });
    assert.ok(errors.includes("/zoom/scale: maximum 1.6"));
    assert.ok(errors.includes("/hook/animation: enum bounce|fade|slide"));
    assert.deepEqual(out, preset);
  });

  it("catches semantic errors too", () => {
    const { errors } = applyTweaks(cleanPreset(), { grade: { preset: "vivid" } });
    assert.match(errors[0], /grade\/preset: vivid is not in grade\.allowedPresets/);
  });

  it("null or missing tweaks change nothing; a non-object is an error", () => {
    assert.deepEqual(applyTweaks(cleanPreset(), null), { preset: cleanPreset(), errors: [] });
    assert.deepEqual(applyTweaks(cleanPreset(), undefined).errors, []);
    assert.deepEqual(applyTweaks(cleanPreset(), [1]).errors, ["tweaks must be an object"]);
    assert.deepEqual(applyTweaks(null, {}).errors, ["preset must be an object"]);
  });
});

describe("presetHash", () => {
  it("is 12 hex characters, stable, and independent of key order", () => {
    const preset = cleanPreset();
    const hash = presetHash(preset);
    assert.match(hash, /^[0-9a-f]{12}$/);
    assert.equal(presetHash(structuredClone(preset)), hash);
    const reordered = Object.fromEntries(Object.entries(preset).reverse());
    assert.equal(presetHash(reordered), hash);
  });

  it("changes when any value changes, including inside arrays", () => {
    const preset = cleanPreset();
    const hash = presetHash(preset);
    const a = structuredClone(preset);
    a.zoom.scale = 1.07;
    const b = structuredClone(preset);
    b.pacing.targetDurationSec.x = [10, 46];
    assert.notEqual(presetHash(a), hash);
    assert.notEqual(presetHash(b), hash);
    assert.notEqual(presetHash(a), presetHash(b));
  });

  it("the six built-ins have six different hashes", async () => {
    const hashes = new Set();
    for (const id of BUILTIN_IDS) hashes.add(presetHash((await getSkill(id)).preset));
    assert.equal(hashes.size, 6);
  });
});

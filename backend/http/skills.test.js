import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-skills-http-"));
process.env.DATA_DIR = dataDir;
for (const name of ["DATABASE_URL", "SKILLS_DIR", "SOUNDS_DIR", "RENDER_TMP_DIR", "VIDEO_KIT_DIR", "DEFAULT_SKILL_ID"]) {
  delete process.env[name];
}

const { GET, POST, DELETE } = await import("./skills.js");
const { userSkillsDir } = await import("../pipeline/skills/registry.js");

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

const cleanPreset = () =>
  JSON.parse(fs.readFileSync(new URL("../skills/clean-default/preset.json", import.meta.url), "utf8"));

const PREVIEW = { origin: "https://repostai-git-feature-x-team.vercel.app" };

function jsonRequest(method, body, headers = {}) {
  return new Request("http://127.0.0.1:4000/api/skills", {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function newSkill(overrides = {}) {
  return { id: "my-skill", name: "My skill", description: "Made in a test.", body: "## When to use\n\nx", preset: cleanPreset(), ...overrides };
}

function cubeFile(name, size = 2) {
  const rows = Array.from({ length: size ** 3 }, () => "0.250000 0.500000 0.750000").join("\n");
  return new File([`TITLE "t"\nLUT_3D_SIZE ${size}\n${rows}\n`], name, { type: "application/octet-stream" });
}

describe("GET /api/skills", () => {
  it("lists the six built-ins with the default id and no errors", async () => {
    const response = await GET(new Request("http://x/api/skills"));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.skills.map((skill) => skill.id), [
      "cinematic-story", "clean-default", "educational-explainer", "hype-reel", "podcast-highlight", "punchy-talking-head",
    ]);
    assert.equal(body.defaultSkillId, "clean-default");
    assert.deepEqual(body.errors, []);
    assert.deepEqual(Object.keys(body.skills[0]).sort(), [
      "bestFor", "description", "extends", "id", "name", "overridesBuiltin", "source", "tags", "valid", "version",
    ]);
  });

  it("reports a broken user folder in errors without failing", async () => {
    fs.mkdirSync(path.join(userSkillsDir(), "broken"), { recursive: true });
    const body = await (await GET(new Request("http://x/api/skills"))).json();
    assert.equal(body.skills.length, 6);
    assert.equal(body.errors.length, 1);
    assert.match(body.errors[0].error, /SKILL\.md is missing/);
  });
});

describe("GET /api/skills/:id", () => {
  it("returns the detail with body, merged preset and assets, but no folder path", async () => {
    const response = await GET(new Request("http://x/api/skills/cinematic-story"), { id: "cinematic-story" });
    assert.equal(response.status, 200);
    const { skill } = await response.json();
    assert.equal(skill.id, "cinematic-story");
    assert.match(skill.body, /^## When to use/);
    assert.equal(skill.preset.grade.lut, "assets/teal-orange.cube");
    assert.deepEqual(skill.assets, ["assets/teal-orange.cube"]);
    assert.equal("dir" in skill, false);
    assert.equal("assetDirs" in skill, false);
    assert.ok(!JSON.stringify(skill).includes(os.tmpdir()));
  });

  it("404 for an unknown or malformed id", async () => {
    assert.equal((await GET(new Request("http://x"), { id: "nope" })).status, 404);
    assert.equal((await GET(new Request("http://x"), { id: "../x" })).status, 404);
    assert.equal((await GET(new Request("http://x"), { id: "Bad Id" })).status, 404);
  });
});

describe("POST /api/skills (JSON)", () => {
  it("201 for a new skill, then 200 for an update", async () => {
    const created = await POST(jsonRequest("POST", newSkill({ tags: ["a"] })));
    assert.equal(created.status, 201);
    const { skill } = await created.json();
    assert.equal(skill.id, "my-skill");
    assert.equal(skill.source, "user");
    assert.equal(skill.version, "1.0.0");
    assert.equal("dir" in skill, false);

    const updated = await POST(jsonRequest("POST", newSkill({ name: "Renamed", version: "1.2.0" })));
    assert.equal(updated.status, 200);
    assert.equal((await updated.json()).skill.name, "Renamed");

    const list = await (await GET(new Request("http://x"))).json();
    assert.equal(list.skills.length, 7);
  });

  it("accepts a partial preset with extends", async () => {
    const response = await POST(jsonRequest("POST", newSkill({ preset: { extends: "hype-reel", hook: { style: "plain" } } })));
    assert.equal(response.status, 201);
    const { skill } = await response.json();
    assert.equal(skill.extends, "hype-reel");
    assert.equal(skill.preset.hook.style, "plain");
    assert.equal(skill.preset.zoom.style, "mixed");
    assert.deepEqual(skill.rawPreset, { extends: "hype-reel", hook: { style: "plain" } });
  });

  it("409 when the id is a built-in and override is not true; 201 with override", async () => {
    const refused = await POST(jsonRequest("POST", newSkill({ id: "clean-default" })));
    assert.equal(refused.status, 409);
    assert.match((await refused.json()).error, /built-in/);
    const falsy = await POST(jsonRequest("POST", newSkill({ id: "clean-default", override: "true" })));
    assert.equal(falsy.status, 409);
    const ok = await POST(jsonRequest("POST", newSkill({ id: "clean-default", override: true })));
    assert.equal(ok.status, 201);
    assert.equal((await ok.json()).skill.overridesBuiltin, true);
  });

  it("422 with error and errors for an invalid preset, and nothing is written", async () => {
    const preset = cleanPreset();
    preset.zoom.scale = 1.5;
    const response = await POST(jsonRequest("POST", newSkill({ preset })));
    assert.equal(response.status, 422);
    const body = await response.json();
    assert.match(body.error, /^Skill not saved: /);
    assert.ok(Array.isArray(body.errors) && body.errors.length >= 1);
    assert.ok(body.errors.some((error) => /zoom\/scale/.test(error)));
    assert.equal(fs.existsSync(path.join(userSkillsDir(), "my-skill")), false);
  });

  it("422 for a bad id, a missing name and an unknown source kind", async () => {
    assert.equal((await POST(jsonRequest("POST", newSkill({ id: "NO" })))).status, 422);
    assert.equal((await POST(jsonRequest("POST", newSkill({ name: undefined })))).status, 422);
    const kind = await POST(jsonRequest("POST", newSkill({ bestFor: ["cooking_show"] })));
    assert.equal(kind.status, 422);
    assert.match((await kind.json()).errors[0], /bestFor/);
  });

  it("400 for a body that is not JSON or not an object", async () => {
    assert.equal((await POST(jsonRequest("POST", "{nope"))).status, 400);
    assert.equal((await POST(jsonRequest("POST", "[1]"))).status, 400);
    assert.equal((await POST(jsonRequest("POST", "null"))).status, 400);
  });
});

describe("POST /api/skills (multipart)", () => {
  it("saves fields sent as strings with the preset as JSON text and a .cube upload", async () => {
    const preset = cleanPreset();
    preset.grade.lut = "assets/warm look.cube".replace(" ", "-");
    const form = new FormData();
    form.set("id", "my-look");
    form.set("name", "My look");
    form.set("description", "Uploaded LUT.");
    form.set("body", "## When to use\n\nx");
    form.set("tags", "film, warm");
    form.set("bestFor", '["vlog","talking_head"]');
    form.set("preset", JSON.stringify(preset));
    form.append("asset", cubeFile("warm look.cube"));
    const response = await POST(new Request("http://x/api/skills", { method: "POST", body: form }));
    assert.equal(response.status, 201, JSON.stringify(await response.clone().json()));
    const { skill } = await response.json();
    assert.deepEqual(skill.tags, ["film", "warm"]);
    assert.deepEqual(skill.bestFor, ["vlog", "talking_head"]);
    assert.deepEqual(skill.assets, ["assets/warm-look.cube"]);
    assert.ok(fs.existsSync(path.join(userSkillsDir(), "my-look", "assets", "warm-look.cube")));
  });

  it("422 for a non-.cube file, more than three files, or a preset that is not JSON", async () => {
    const base = () => {
      const form = new FormData();
      form.set("id", "my-look");
      form.set("name", "My look");
      form.set("description", "x");
      form.set("body", "## When to use\n\nx");
      form.set("preset", JSON.stringify(cleanPreset()));
      return form;
    };
    const wrongType = base();
    wrongType.append("asset", new File(["hello"], "notes.txt"));
    assert.equal((await POST(new Request("http://x", { method: "POST", body: wrongType }))).status, 422);

    const many = base();
    for (const name of ["a", "b", "c", "d"]) many.append("asset", cubeFile(`${name}.cube`));
    assert.equal((await POST(new Request("http://x", { method: "POST", body: many }))).status, 422);

    const badPreset = base();
    badPreset.set("preset", "{nope");
    const response = await POST(new Request("http://x", { method: "POST", body: badPreset }));
    assert.equal(response.status, 422);
    assert.match((await response.json()).errors[0], /preset: not valid JSON/);
    assert.equal(fs.existsSync(path.join(userSkillsDir(), "my-look")), false);
  });

  it("422 for a .cube larger than 2 MB before it is read", async () => {
    const form = new FormData();
    form.set("id", "my-look");
    form.set("name", "n");
    form.set("description", "d");
    form.set("body", "## When to use\n\nx");
    form.set("preset", JSON.stringify(cleanPreset()));
    form.append("asset", new File([Buffer.alloc(2 * 1024 * 1024 + 1, 35)], "big.cube"));
    const response = await POST(new Request("http://x", { method: "POST", body: form }));
    assert.equal(response.status, 422);
    assert.match((await response.json()).error, /larger than 2 MB/);
  });

  it("override sent as the string 'true' is honoured", async () => {
    const form = new FormData();
    form.set("id", "hype-reel");
    form.set("name", "Mine");
    form.set("description", "d");
    form.set("body", "## When to use\n\nx");
    form.set("override", "true");
    form.set("preset", JSON.stringify(cleanPreset()));
    const response = await POST(new Request("http://x", { method: "POST", body: form }));
    assert.equal(response.status, 201);
    assert.equal((await response.json()).skill.name, "Mine");
  });
});

describe("DELETE /api/skills/:id", () => {
  it("200 for a user skill; the skill is gone from the list", async () => {
    await POST(jsonRequest("POST", newSkill()));
    const response = await DELETE(new Request("http://x", { method: "DELETE" }), { id: "my-skill" });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { deleted: true, restoredBuiltin: false });
    assert.equal((await GET(new Request("http://x"), { id: "my-skill" })).status, 404);
  });

  it("200 with restoredBuiltin for a user override", async () => {
    await POST(jsonRequest("POST", newSkill({ id: "hype-reel", override: true })));
    const response = await DELETE(new Request("http://x", { method: "DELETE" }), { id: "hype-reel" });
    assert.deepEqual(await response.json(), { deleted: true, restoredBuiltin: true });
    const { skill } = await (await GET(new Request("http://x"), { id: "hype-reel" })).json();
    assert.equal(skill.source, "builtin");
  });

  it("403 for a built-in with no user override, 404 for an unknown id", async () => {
    const builtin = await DELETE(new Request("http://x", { method: "DELETE" }), { id: "clean-default" });
    assert.equal(builtin.status, 403);
    assert.match((await builtin.json()).error, /Built-in skills cannot be deleted/);
    assert.equal((await DELETE(new Request("http://x", { method: "DELETE" }), { id: "nope" })).status, 404);
    assert.equal((await DELETE(new Request("http://x", { method: "DELETE" }), { id: "../x" })).status, 404);
  });
});

describe("preview (sandbox) requests", () => {
  it("may read but not change skills", async () => {
    const read = await GET(new Request("http://x/api/skills", { headers: PREVIEW }));
    assert.equal(read.status, 200);

    const post = await POST(jsonRequest("POST", newSkill(), PREVIEW));
    assert.equal(post.status, 403);
    assert.deepEqual(await post.json(), { error: "Preview deployments cannot change skills." });
    assert.equal(fs.existsSync(path.join(userSkillsDir(), "my-skill")), false);

    await POST(jsonRequest("POST", newSkill()));
    const del = await DELETE(new Request("http://x", { method: "DELETE", headers: PREVIEW }), { id: "my-skill" });
    assert.equal(del.status, 403);
    assert.equal((await GET(new Request("http://x"), { id: "my-skill" })).status, 200);
  });
});

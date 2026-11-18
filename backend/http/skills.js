// Skills API (spec §C.7). Runner 3 wires the routes in server.js:
//   GET /api/skills        -> GET(request)
//   GET /api/skills/:id    -> GET(request, { id })
//   POST /api/skills       -> POST(request)
//   DELETE /api/skills/:id -> DELETE(request, { id })
import { json } from "../lib/http.js";
import { isPreviewRequest } from "../lib/sandbox.js";
import {
  DEFAULT_SKILL_ID,
  deleteUserSkill,
  getSkill,
  listSkills,
  saveUserSkill,
  skillsHealth,
} from "../pipeline/skills/registry.js";
import { MAX_CUBE_BYTES, SKILL_ID_PATTERN } from "../pipeline/skills/validate.js";

const PREVIEW_REFUSAL = "Preview deployments cannot change skills.";

/** Detail for the browser: the folder path on the server stays private. */
function publicDetail(skill) {
  const { dir: _dir, assetDirs: _assetDirs, ...rest } = skill;
  return rest;
}

export async function GET(_request, params = {}) {
  if (params?.id !== undefined) {
    const skill = SKILL_ID_PATTERN.test(String(params.id)) ? await getSkill(params.id) : null;
    if (!skill) return json({ error: "Skill not found" }, 404);
    return json({ skill: publicDetail(skill) });
  }
  const [skills, health] = await Promise.all([listSkills(), skillsHealth()]);
  return json({ skills, defaultSkillId: DEFAULT_SKILL_ID, errors: health.errors });
}

export async function POST(request) {
  if (isPreviewRequest(request)) return json({ error: PREVIEW_REFUSAL }, 403);

  const contentType = request.headers.get("content-type") ?? "";
  let input;
  if (contentType.includes("multipart/form-data")) {
    const parsed = await readMultipart(request);
    if (parsed.error) return json({ error: parsed.error }, parsed.status ?? 400);
    input = parsed.input;
  } else {
    try {
      input = await request.json();
    } catch {
      return json({ error: "Invalid JSON body" }, 400);
    }
    if (input === null || typeof input !== "object" || Array.isArray(input)) {
      return json({ error: "Invalid JSON body" }, 400);
    }
  }

  const result = await saveUserSkill({ ...input, override: input.override === true });
  if (result.conflict) return json({ error: result.errors[0] }, 409);
  if (!result.skill) {
    return json({ error: `Skill not saved: ${result.errors[0]}`, errors: result.errors }, 422);
  }
  return json({ skill: publicDetail(result.skill) }, result.created ? 201 : 200);
}

export async function DELETE(request, params = {}) {
  if (isPreviewRequest(request)) return json({ error: PREVIEW_REFUSAL }, 403);
  const id = String(params?.id ?? "");
  const skill = SKILL_ID_PATTERN.test(id) ? await getSkill(id) : null;
  if (!skill) return json({ error: "Skill not found" }, 404);
  if (skill.source === "builtin") {
    return json({ error: "Built-in skills cannot be deleted. Save a skill with the same id to override one." }, 403);
  }
  const result = await deleteUserSkill(id);
  if (!result.deleted) return json({ error: "Skill not found" }, 404);
  return json({ deleted: true, restoredBuiltin: result.restoredBuiltin });
}

// ---------- multipart ----------

function textField(form, name) {
  const value = form.get(name);
  return typeof value === "string" ? value : undefined;
}

/** "a, b" or '["a","b"]' -> ["a", "b"]. */
function listField(raw) {
  if (raw === undefined) return undefined;
  const text = raw.trim();
  if (text === "") return [];
  if (text.startsWith("[")) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {
      // fall through to the comma list
    }
  }
  return text.split(",").map((item) => item.trim()).filter(Boolean);
}

async function readMultipart(request) {
  let form;
  try {
    form = await request.formData();
  } catch {
    return { error: "Invalid form data", status: 400 };
  }
  const assets = [];
  for (const file of form.getAll("asset")) {
    if (!(file instanceof File) || file.size === 0) continue;
    if (file.size > MAX_CUBE_BYTES) {
      return { error: `Skill not saved: assets: ${file.name} is larger than 2 MB`, status: 422 };
    }
    assets.push({ name: file.name, data: Buffer.from(await file.arrayBuffer()) });
    if (assets.length > 3) break;
  }
  const input = {
    id: textField(form, "id"),
    name: textField(form, "name"),
    description: textField(form, "description"),
    version: textField(form, "version") || undefined,
    tags: listField(textField(form, "tags")),
    bestFor: listField(textField(form, "bestFor")),
    body: textField(form, "body"),
    preset: textField(form, "preset"),
    override: textField(form, "override") === "true",
    assets,
  };
  return { input };
}

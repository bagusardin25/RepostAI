// Skill registry (spec §C.3, §C.4): built-in skills in backend/skills/, user skills in SKILLS_DIR
// (default <dataRoot>/skills). The folders are small, so every call reads them again.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dataRoot } from "../../lib/paths.js";
import { parseFrontmatter, serializeFrontmatter } from "./frontmatter.js";
import { MAX_CUBE_BYTES, SKILL_ID_PATTERN, validatePreset, validateSkillMeta } from "./validate.js";

export const DEFAULT_SKILL_ID = process.env.DEFAULT_SKILL_ID || "clean-default";
export const MAX_EXTENDS_DEPTH = 3;
export const MAX_ASSET_UPLOADS = 3;

export function builtinSkillsDir() {
  return fileURLToPath(new URL("../../skills/", import.meta.url));
}

export function userSkillsDir() {
  return process.env.SKILLS_DIR || path.join(dataRoot(), "skills");
}

// ---------- small helpers ----------

const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/** Objects merge key by key; arrays and scalars replace. Neither input is changed. */
function deepMerge(base, patch) {
  if (!isPlainObject(base) || !isPlainObject(patch)) return structuredClone(patch);
  const out = structuredClone(base);
  for (const [key, value] of Object.entries(patch)) {
    out[key] = isPlainObject(value) && isPlainObject(out[key]) ? deepMerge(out[key], value) : structuredClone(value);
  }
  return out;
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function presetHash(preset) {
  return crypto.createHash("sha1").update(stableStringify(preset)).digest("hex").slice(0, 12);
}

function isInside(root, target) {
  const relative = path.relative(root, target);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

/**
 * Absolute path of a file inside a skill folder. Accepts a skill (uses its `assetDirs`, then `dir`)
 * or a folder path. Throws when the path escapes the folder.
 */
export function resolveSkillAsset(skillOrDir, relPath) {
  const dirs =
    typeof skillOrDir === "string"
      ? [skillOrDir]
      : skillOrDir?.assetDirs?.length
        ? skillOrDir.assetDirs
        : [skillOrDir?.dir];
  if (!dirs[0] || typeof relPath !== "string" || relPath === "" || path.isAbsolute(relPath)) {
    throw new Error("Asset path must be relative to the skill folder");
  }
  const candidates = dirs.map((dir) => {
    const root = path.resolve(dir);
    const file = path.resolve(root, relPath);
    if (!isInside(root, file)) throw new Error("Asset path escapes the skill folder");
    return { root, file };
  });
  const found = candidates.find(({ file }) => fs.existsSync(file)) ?? candidates[0];
  try {
    if (fs.existsSync(found.file) && !isInside(fs.realpathSync(found.root), fs.realpathSync(found.file))) {
      throw new Error("Asset path escapes the skill folder");
    }
  } catch (error) {
    if (error.message.includes("escapes")) throw error;
  }
  return found.file;
}

function listAssets(dir) {
  const out = [];
  const walk = (current, depth) => {
    let items;
    try {
      items = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(current, item.name);
      if (item.isDirectory() && depth < 3) walk(full, depth + 1);
      else if (item.isFile()) out.push(path.relative(dir, full).split(path.sep).join("/"));
    }
  };
  walk(path.join(dir, "assets"), 0);
  return out;
}

// ---------- reading folders ----------

function readEntry(dir, source, id = path.basename(dir)) {
  let skillText;
  let presetText;
  try {
    skillText = fs.readFileSync(path.join(dir, "SKILL.md"), "utf8");
  } catch {
    return { error: "SKILL.md is missing" };
  }
  try {
    presetText = fs.readFileSync(path.join(dir, "preset.json"), "utf8");
  } catch {
    return { error: "preset.json is missing" };
  }
  const { meta, body, errors: parseErrors } = parseFrontmatter(skillText);
  if (parseErrors.length) return { error: `SKILL.md: ${parseErrors.join("; ")}` };
  const metaErrors = validateSkillMeta(meta, body);
  if (metaErrors.length) return { error: `SKILL.md: ${metaErrors.join("; ")}` };
  if (meta.id !== id) return { error: `SKILL.md: id "${meta.id}" must equal the folder name "${id}"` };
  let rawPreset;
  try {
    rawPreset = JSON.parse(presetText);
  } catch (error) {
    return { error: `preset.json: not valid JSON (${error.message})` };
  }
  if (!isPlainObject(rawPreset)) return { error: "preset.json: must be a JSON object" };
  return { entry: { id, dir, source, meta, body, rawPreset } };
}

function readRoot(root, source) {
  const entries = new Map();
  const errors = [];
  let items = [];
  try {
    items = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return { entries, errors };
  }
  for (const item of items.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!item.isDirectory() || item.name.startsWith(".")) continue;
    const dir = path.join(root, item.name);
    if (!SKILL_ID_PATTERN.test(item.name)) {
      errors.push({ dir, error: `folder name "${item.name}" is not a valid skill id` });
      continue;
    }
    const read = readEntry(dir, source);
    if (read.error) errors.push({ dir, error: read.error });
    else entries.set(item.name, read.entry);
  }
  return { entries, errors };
}

// ---------- resolving extends and validating ----------

function createResolver(builtin, user) {
  const keyOf = (entry) => `${entry.source}:${entry.id}`;

  function candidatesFor(id, fromEntry) {
    if (fromEntry && fromEntry.source === "user" && fromEntry.id === id && builtin.has(id)) return [builtin.get(id)];
    return [user.get(id), builtin.get(id)].filter(Boolean);
  }

  /** @returns {{ detail } | { error: string }} */
  function resolveEntry(entry, seen = [], hops = 0) {
    if (seen.includes(keyOf(entry))) return { error: `extends cycle through ${entry.id}` };
    const raw = entry.rawPreset;
    const parent = raw.extends ?? null;
    let merged;
    let assetDirs = [entry.dir];

    if (parent === null) {
      merged = structuredClone(raw);
      merged.extends = null;
    } else {
      if (entry.source === "builtin") return { error: "preset.json: built-in skills must set extends to null" };
      if (typeof parent !== "string" || !SKILL_ID_PATTERN.test(parent)) return { error: "preset.json: extends must be a skill id or null" };
      if (hops >= MAX_EXTENDS_DEPTH) return { error: `extends chain is deeper than ${MAX_EXTENDS_DEPTH}` };
      const options = candidatesFor(parent, entry);
      if (options.length === 0) return { error: `extends "${parent}": no such skill` };
      let base = null;
      let lastError = null;
      for (const option of options) {
        const result = resolveEntry(option, [...seen, keyOf(entry)], hops + 1);
        if (result.detail) {
          base = result.detail;
          break;
        }
        lastError = result.error;
      }
      if (!base) return { error: `extends "${parent}": ${lastError}` };
      merged = deepMerge(base.preset, raw);
      merged.extends = parent;
      assetDirs = [entry.dir, ...base.assetDirs];
    }

    const lutDir = merged?.grade?.lut
      ? assetDirs.find((dir) => fs.existsSync(path.join(dir, String(merged.grade.lut)))) ?? entry.dir
      : entry.dir;
    const errors = validatePreset(merged, { dir: lutDir });
    if (errors.length) return { error: `preset.json: ${errors.slice(0, 6).join("; ")}${errors.length > 6 ? ` (+${errors.length - 6} more)` : ""}` };

    const meta = entry.meta;
    const detail = {
      id: entry.id,
      name: meta.name,
      description: meta.description,
      version: meta.version,
      tags: Array.isArray(meta.tags) ? meta.tags : [],
      bestFor: Array.isArray(meta.bestFor) ? meta.bestFor : [],
      source: entry.source,
      overridesBuiltin: entry.source === "user" && builtin.has(entry.id),
      extends: parent,
      valid: true,
      dir: entry.dir,
      body: entry.body,
      preset: merged,
      rawPreset: structuredClone(raw),
      assets: listAssets(entry.dir),
      assetDirs,
    };
    return { detail };
  }

  return { resolveEntry, candidatesFor };
}

/** Reads both roots and resolves every skill. `overlay` swaps one user entry in (used by save). */
function loadAll({ overlay = null } = {}) {
  const b = readRoot(builtinSkillsDir(), "builtin");
  const u = readRoot(userSkillsDir(), "user");
  const errors = [...b.errors, ...u.errors];
  if (overlay) u.entries.set(overlay.id, overlay);
  const { resolveEntry, candidatesFor } = createResolver(b.entries, u.entries);
  const skills = new Map();
  const ids = new Set([...b.entries.keys(), ...u.entries.keys()]);
  for (const id of ids) {
    for (const entry of candidatesFor(id, null)) {
      const result = resolveEntry(entry);
      if (result.detail) {
        skills.set(id, result.detail);
        break;
      }
      errors.push({ dir: entry.dir, error: result.error });
    }
  }
  return { skills, errors, builtinIds: new Set(b.entries.keys()) };
}

function toSummary(detail) {
  const { id, name, description, version, tags, bestFor, source, overridesBuiltin, extends: parent, valid } = detail;
  return { id, name, description, version, tags, bestFor, source, overridesBuiltin, extends: parent, valid };
}

// ---------- public API ----------

export async function listSkills() {
  return [...loadAll().skills.values()].sort((a, b) => a.id.localeCompare(b.id)).map(toSummary);
}

export async function getSkill(id) {
  if (typeof id !== "string" || !SKILL_ID_PATTERN.test(id)) return null;
  return loadAll().skills.get(id) ?? null;
}

export async function skillCatalogue() {
  return [...loadAll().skills.values()]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(({ id, name, description, tags, bestFor }) => ({ id, name, description, tags, bestFor }));
}

export async function skillsHealth() {
  const { skills, errors } = loadAll();
  const list = [...skills.values()];
  return {
    count: list.length,
    builtin: list.filter((skill) => skill.source === "builtin").length,
    user: list.filter((skill) => skill.source === "user").length,
    errors,
  };
}

/** Deep merge of `tweaks` onto a complete preset, validated. On errors the original preset is returned. */
export function applyTweaks(preset, tweaks) {
  if (!isPlainObject(preset)) return { preset, errors: ["preset must be an object"] };
  if (tweaks === undefined || tweaks === null) return { preset: structuredClone(preset), errors: [] };
  if (!isPlainObject(tweaks)) return { preset: structuredClone(preset), errors: ["tweaks must be an object"] };
  const merged = deepMerge(preset, tweaks);
  const errors = validatePreset(merged);
  return errors.length ? { preset: structuredClone(preset), errors } : { preset: merged, errors: [] };
}

function sanitizeAssetName(name) {
  const base = path.basename(String(name ?? "").replace(/\\/g, "/"));
  return base.replace(/[^A-Za-z0-9_.-]/g, "-").replace(/^[.-]+/, "");
}

function removeDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // Windows may hold a handle; the leftover is dot-prefixed and ignored by the loader.
  }
}

/**
 * Saves a user skill. Nothing is written unless everything validates.
 * @param {{ id, name, description, version?, tags?, bestFor?, body, preset, override?, assets?: { name: string, data: Buffer }[] }} input
 * @returns {Promise<{ skill: object | null, errors: string[], created?: boolean, conflict?: boolean }>}
 */
export async function saveUserSkill(input) {
  const fail = (errors, extra = {}) => ({ skill: null, errors, ...extra });
  if (!isPlainObject(input)) return fail(["body: expected an object"]);
  const id = input.id;
  if (typeof id !== "string" || !SKILL_ID_PATTERN.test(id)) return fail(["id: must match ^[a-z0-9][a-z0-9-]{1,47}$"]);

  const builtinIds = readRoot(builtinSkillsDir(), "builtin").entries;
  if (builtinIds.has(id) && input.override !== true) {
    return fail([`id: ${id} is a built-in skill; send override: true to replace it with your own`], { conflict: true });
  }

  let preset = input.preset;
  if (typeof preset === "string") {
    try {
      preset = JSON.parse(preset);
    } catch {
      return fail(["preset: not valid JSON"]);
    }
  }
  if (!isPlainObject(preset)) return fail(["preset: expected an object"]);

  const meta = {
    id,
    name: input.name,
    description: input.description,
    version: input.version ?? "1.0.0",
    tags: input.tags,
    bestFor: input.bestFor,
  };
  for (const key of ["tags", "bestFor"]) if (meta[key] === undefined || meta[key] === null) delete meta[key];
  const body = typeof input.body === "string" ? input.body.replace(/\r\n/g, "\n") : input.body;
  const metaErrors = validateSkillMeta(meta, body);
  if (metaErrors.length) return fail(metaErrors);

  const uploads = Array.isArray(input.assets) ? input.assets : [];
  if (uploads.length > MAX_ASSET_UPLOADS) return fail([`assets: at most ${MAX_ASSET_UPLOADS} files`]);
  const assetNames = [];
  for (const upload of uploads) {
    const name = sanitizeAssetName(upload?.name);
    if (!/\.cube$/i.test(name) || name.length < 6) return fail([`assets: ${upload?.name ?? "file"} must be a .cube file`]);
    if (!Buffer.isBuffer(upload.data) || upload.data.length === 0) return fail([`assets: ${name} is empty`]);
    if (upload.data.length > MAX_CUBE_BYTES) return fail([`assets: ${name} is larger than 2 MB`]);
    assetNames.push(name);
  }

  const root = userSkillsDir();
  const target = path.join(root, id);
  const existed = fs.existsSync(target);
  const stamp = `${process.pid}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
  const staging = path.join(root, `.${id}.tmp-${stamp}`);
  try {
    fs.mkdirSync(staging, { recursive: true });
    if (existed && fs.existsSync(path.join(target, "assets"))) {
      fs.cpSync(path.join(target, "assets"), path.join(staging, "assets"), { recursive: true });
    }
    if (uploads.length) fs.mkdirSync(path.join(staging, "assets"), { recursive: true });
    uploads.forEach((upload, index) => fs.writeFileSync(path.join(staging, "assets", assetNames[index]), upload.data));
    fs.writeFileSync(path.join(staging, "SKILL.md"), serializeFrontmatter(meta, body));
    fs.writeFileSync(path.join(staging, "preset.json"), `${JSON.stringify(preset, null, 2)}\n`);

    // Validate the staged folder exactly as the loader will see it.
    const read = readEntry(staging, "user", id);
    if (read.error) return fail([read.error]);
    const staged = read.entry;
    const baseline = new Set(loadAll().errors.map((e) => e.dir));
    const trial = loadAll({ overlay: staged });
    const own = trial.errors.find((e) => e.dir === staging);
    if (own) return fail([own.error.replace(/^preset\.json: /, "preset: ")]);
    if (!trial.skills.has(id) || trial.skills.get(id).dir !== staging) {
      // The staged entry did not resolve (its error is recorded against the staging dir above).
      return fail(["preset: could not be resolved"]);
    }
    const broken = trial.errors.filter((e) => e.dir !== staging && !baseline.has(e.dir));
    if (broken.length) return fail([`this change would break another skill: ${broken[0].error}`]);

    // Keep a skill that inherits a LUT self-contained: copy the file into this skill's folder.
    const lut = trial.skills.get(id).preset.grade.lut;
    if (lut && !fs.existsSync(path.join(staging, lut))) {
      const source = trial.skills.get(id).assetDirs.map((dir) => path.join(dir, lut)).find((file) => fs.existsSync(file));
      if (source) {
        fs.mkdirSync(path.dirname(path.join(staging, lut)), { recursive: true });
        fs.copyFileSync(source, path.join(staging, lut));
      }
    }

    // Swap the folder in. The old one is moved aside first so a failure can put it back.
    const aside = path.join(root, `.${id}.old-${stamp}`);
    if (existed) fs.renameSync(target, aside);
    try {
      fs.renameSync(staging, target);
    } catch (error) {
      if (existed) fs.renameSync(aside, target);
      throw error;
    }
    if (existed) removeDir(aside);
  } catch (error) {
    return fail([`could not save: ${error.message}`]);
  } finally {
    removeDir(staging);
  }
  const skill = await getSkill(id);
  return { skill, errors: [], created: !existed };
}

export async function deleteUserSkill(id) {
  if (typeof id !== "string" || !SKILL_ID_PATTERN.test(id)) return { deleted: false, restoredBuiltin: false };
  const target = path.join(userSkillsDir(), id);
  if (!fs.existsSync(target)) return { deleted: false, restoredBuiltin: false };
  fs.rmSync(target, { recursive: true, force: true });
  return { deleted: true, restoredBuiltin: fs.existsSync(path.join(builtinSkillsDir(), id)) };
}

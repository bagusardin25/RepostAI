// Skill validation (spec §C.1, §C.2): metadata rules, the preset schema plus the semantic rules,
// and a parser for .cube 3D LUT files.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validate } from "../../lib/json-schema.js";

export const SKILL_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,47}$/;
export const MAX_BODY_CHARS = 6000;
export const MAX_CUBE_BYTES = 2 * 1024 * 1024;

const schemaCache = new Map();

/** Loads a schema from backend/schemas (e.g. "skill-preset.schema.json"). Cached. */
export function loadSchema(file) {
  if (!schemaCache.has(file)) {
    const url = new URL(`../../schemas/${file}`, import.meta.url);
    schemaCache.set(file, JSON.parse(fs.readFileSync(fileURLToPath(url), "utf8")));
  }
  return schemaCache.get(file);
}

export function sourceKinds() {
  return loadSchema("claude/pack-plan.schema.json").properties.sourceKind.enum;
}

/**
 * Parses a .cube 3D LUT.
 * @param {string} text
 * @returns {{ size: number, title: string, rows: number[][] } | { error: string }}
 */
export function parseCube(text) {
  if (typeof text !== "string") return { error: "LUT is not text" };
  let size = null;
  let title = "";
  const rows = [];
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (line === "" || line.startsWith("#")) continue;
    const at = `line ${i + 1}`;
    if (/^TITLE\b/.test(line)) {
      title = line.slice(5).trim().replace(/^"(.*)"$/, "$1");
    } else if (/^LUT_3D_SIZE\b/.test(line)) {
      const value = Number(line.slice(11).trim());
      if (!Number.isInteger(value) || value < 2 || value > 65) {
        return { error: `${at}: LUT_3D_SIZE must be an integer from 2 to 65` };
      }
      if (size !== null) return { error: `${at}: LUT_3D_SIZE appears twice` };
      size = value;
    } else if (/^LUT_1D_SIZE\b/.test(line)) {
      return { error: `${at}: 1D LUTs are not supported` };
    } else if (/^DOMAIN_(MIN|MAX)\b/.test(line)) {
      const parts = line.split(/\s+/).slice(1).map(Number);
      const expected = line.startsWith("DOMAIN_MIN") ? 0 : 1;
      if (parts.length !== 3 || parts.some((part) => part !== expected)) {
        return { error: `${at}: only the default domain 0 to 1 is supported` };
      }
    } else if (/^[A-Z_0-9]+\b/.test(line) && !/^[-+.\d]/.test(line)) {
      return { error: `${at}: unknown keyword ${line.split(/\s+/)[0]}` };
    } else {
      if (size === null) return { error: `${at}: data row before LUT_3D_SIZE` };
      const parts = line.split(/\s+/);
      const values = parts.map(Number);
      if (parts.length !== 3 || values.some((value) => !Number.isFinite(value))) {
        return { error: `${at}: expected three numbers` };
      }
      if (values.some((value) => value < 0 || value > 1.5)) {
        return { error: `${at}: values must be between 0 and 1.5` };
      }
      rows.push(values);
    }
  }
  if (size === null) return { error: "LUT_3D_SIZE is missing" };
  const expected = size ** 3;
  if (rows.length !== expected) {
    return { error: `expected ${expected} data rows for size ${size}, found ${rows.length}` };
  }
  return { size, title, rows };
}

function isInside(root, target) {
  const relative = path.relative(root, target);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function checkLutFile(dir, lut) {
  const root = path.resolve(dir);
  const file = path.resolve(root, lut);
  if (!isInside(root, file)) return `/grade/lut: ${lut} is outside the skill folder`;
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return `/grade/lut: file ${lut} does not exist in the skill folder`;
  }
  if (!stat.isFile()) return `/grade/lut: ${lut} is not a file`;
  try {
    if (!isInside(fs.realpathSync(root), fs.realpathSync(file))) {
      return `/grade/lut: ${lut} is outside the skill folder`;
    }
  } catch {
    return `/grade/lut: file ${lut} cannot be read`;
  }
  if (stat.size > MAX_CUBE_BYTES) return `/grade/lut: ${lut} is larger than 2 MB`;
  const parsed = parseCube(fs.readFileSync(file, "utf8"));
  if (parsed.error) return `/grade/lut: ${lut} is not a valid .cube file (${parsed.error})`;
  return null;
}

/**
 * Schema plus the semantic rules of spec §C.2. `dir` is the skill folder; without it the
 * LUT file is not checked (a partial preset or a preset not yet saved).
 * @returns {string[]} error strings, empty when valid
 */
export function validatePreset(preset, { dir = null } = {}) {
  const { errors } = validate(loadSchema("skill-preset.schema.json"), preset);
  if (errors.length > 0) return errors;

  const problems = [];
  for (const platform of ["tiktok", "instagram", "x"]) {
    const [min, max] = preset.pacing.targetDurationSec[platform];
    if (min > max) problems.push(`/pacing/targetDurationSec/${platform}: minimum ${min} is larger than maximum ${max}`);
  }
  if (preset.zoom.scale > preset.zoom.maxScale) {
    problems.push(`/zoom/scale: ${preset.zoom.scale} exceeds zoom.maxScale ${preset.zoom.maxScale}`);
  }
  if (!preset.transitions.allowed.includes(preset.transitions.default)) {
    problems.push(`/transitions/default: ${preset.transitions.default} is not in transitions.allowed`);
  }
  if (!preset.grade.allowedPresets.includes(preset.grade.preset)) {
    problems.push(`/grade/preset: ${preset.grade.preset} is not in grade.allowedPresets`);
  }
  const { sfx } = preset.audio;
  if (sfx.enabled) {
    for (const key of ["onHook", "onTransition", "onZoom"]) {
      if (sfx[key] !== null && !sfx.allowed.includes(sfx[key])) {
        problems.push(`/audio/sfx/${key}: ${sfx[key]} is not in audio.sfx.allowed`);
      }
    }
  }
  if (preset.grade.lut && dir) {
    const problem = checkLutFile(dir, preset.grade.lut);
    if (problem) problems.push(problem);
  }
  return problems;
}

/**
 * Rules for SKILL.md metadata and body (spec §C.1).
 * @returns {string[]}
 */
export function validateSkillMeta(meta, body) {
  const problems = [];
  const text = (key) => (typeof meta[key] === "string" ? meta[key] : null);
  const id = text("id");
  if (!id) problems.push("id: required");
  else if (!SKILL_ID_PATTERN.test(id)) problems.push("id: must match ^[a-z0-9][a-z0-9-]{1,47}$");
  const name = text("name");
  if (!name) problems.push("name: required");
  else if (name.length > 60) problems.push("name: at most 60 characters");
  const description = text("description");
  if (!description) problems.push("description: required");
  else if (description.length > 200) problems.push("description: at most 200 characters");
  const version = text("version");
  if (!version) problems.push("version: required");
  else if (!/^\d+\.\d+\.\d+$/.test(version)) problems.push("version: must look like 1.0.0");

  if (meta.tags !== undefined) {
    if (!Array.isArray(meta.tags)) problems.push("tags: must be a list such as [a, b]");
    else {
      if (meta.tags.length > 8) problems.push("tags: at most 8");
      if (meta.tags.some((tag) => tag.length > 24)) problems.push("tags: each at most 24 characters");
    }
  }
  if (meta.bestFor !== undefined) {
    if (!Array.isArray(meta.bestFor)) problems.push("bestFor: must be a list such as [talking_head]");
    else {
      const allowed = sourceKinds();
      const unknown = meta.bestFor.filter((kind) => !allowed.includes(kind));
      if (unknown.length) problems.push(`bestFor: unknown source kind ${unknown.join(", ")} (use ${allowed.join(", ")})`);
    }
  }
  if (typeof body !== "string" || body.trim() === "") problems.push("body: required");
  else if (body.length > MAX_BODY_CHARS) problems.push(`body: at most ${MAX_BODY_CHARS} characters (has ${body.length})`);
  return problems;
}

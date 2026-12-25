// SKILL.md frontmatter: a strict, YAML-like subset (spec §C.1). No YAML library.
//
//   ---
//   key: value
//   tags: [a, b, "c d"]
//   ---
//   <markdown body>
//
// Grammar: the first line is `---`; lines up to the next `---` are `key: value`; a value wrapped
// in [ ] is a comma-separated list of trimmed strings; one pair of surrounding single or double
// quotes is stripped; blank lines are ignored; anything else is a parse error.

const KEY_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;
const KEY_ORDER = ["id", "name", "description", "version", "tags", "bestFor"];

function stripQuotes(text) {
  const value = text.trim();
  if (value.length >= 2) {
    const first = value[0];
    if ((first === '"' || first === "'") && value[value.length - 1] === first) return value.slice(1, -1);
  }
  return value;
}

// Split on commas that are not inside quotes.
function splitList(inner) {
  const items = [];
  let current = "";
  let quote = null;
  for (const char of inner) {
    if (quote) {
      current += char;
      if (char === quote) quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
      current += char;
    } else if (char === ",") {
      items.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  items.push(current);
  return items;
}

function parseValue(raw) {
  const value = raw.trim();
  if (value.startsWith("[")) {
    if (!value.endsWith("]")) return { error: "list is missing its closing ]" };
    const inner = value.slice(1, -1);
    if (inner.trim() === "") return { value: [] };
    return { value: splitList(inner).map(stripQuotes).filter((item) => item !== "") };
  }
  return { value: stripQuotes(value) };
}

/**
 * @param {string} text contents of a SKILL.md
 * @returns {{ meta: Record<string, string | string[]>, body: string, errors: string[] }}
 */
export function parseFrontmatter(text) {
  const errors = [];
  const meta = {};
  if (typeof text !== "string") return { meta, body: "", errors: ["SKILL.md is not text"] };

  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  if (lines[0]?.trim() !== "---") {
    return { meta, body: text.trim(), errors: ["line 1: the file must start with a --- line"] };
  }
  let close = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === "---") {
      close = i;
      break;
    }
  }
  if (close === -1) {
    return { meta, body: "", errors: ["frontmatter is not closed: no second --- line"] };
  }

  for (let i = 1; i < close; i += 1) {
    const line = lines[i];
    if (line.trim() === "") continue;
    const colon = line.indexOf(":");
    if (colon === -1) {
      errors.push(`line ${i + 1}: expected "key: value"`);
      continue;
    }
    const key = line.slice(0, colon).trim();
    if (!KEY_RE.test(key)) {
      errors.push(`line ${i + 1}: invalid key "${key}"`);
      continue;
    }
    if (Object.hasOwn(meta, key)) {
      errors.push(`line ${i + 1}: key "${key}" appears twice`);
      continue;
    }
    const parsed = parseValue(line.slice(colon + 1));
    if (parsed.error) {
      errors.push(`line ${i + 1}: ${parsed.error}`);
      continue;
    }
    meta[key] = parsed.value;
  }

  const body = lines.slice(close + 1).join("\n").replace(/^\n+/, "").replace(/\s+$/, "");
  return { meta, body, errors };
}

function quoteIfNeeded(value) {
  const text = String(value).replace(/\s*[\r\n]+\s*/g, " ").trim();
  const needs = text === "" || /^[[\]"']/.test(text) || /[,]/.test(text) || /^\s|\s$/.test(text);
  if (!needs) return text;
  if (!text.includes('"')) return `"${text}"`;
  if (!text.includes("'")) return `'${text}'`;
  return `"${text.replace(/"/g, "'")}"`;
}

function serializeValue(value) {
  if (Array.isArray(value)) return `[${value.map((item) => quoteIfNeeded(item)).join(", ")}]`;
  const text = String(value ?? "").replace(/\s*[\r\n]+\s*/g, " ").trim();
  if (text === "" || /^[[\]"']/.test(text)) return quoteIfNeeded(text);
  return text;
}

/**
 * Inverse of parseFrontmatter for the values it produces: strings and arrays of strings.
 * Known keys come first in a fixed order, the rest in insertion order.
 */
export function serializeFrontmatter(meta, body = "") {
  const keys = Object.keys(meta).filter((key) => meta[key] !== undefined && meta[key] !== null);
  const ordered = [
    ...KEY_ORDER.filter((key) => keys.includes(key)),
    ...keys.filter((key) => !KEY_ORDER.includes(key)),
  ];
  for (const key of ordered) {
    if (!KEY_RE.test(key)) throw new Error(`Invalid frontmatter key "${key}"`);
  }
  const head = ordered.map((key) => `${key}: ${serializeValue(meta[key])}`).join("\n");
  const cleanBody = String(body).replace(/^\n+/, "").replace(/\s+$/, "");
  return `---\n${head}${head ? "\n" : ""}---\n${cleanBody}\n`;
}

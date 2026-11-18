import { createHash } from "node:crypto";
import { getCurrentMemoryRow, insertMemoryRow, listMemoryVersions } from "../../db/director.js";
import { styleMemoryPrompt } from "./prompts.js";

export { styleMemoryPrompt };

export const MAX_RULES = 20;
export const MAX_RULE_CHARS = 140;
export const RULE_KINDS = ["keep", "avoid"];
export const RULE_PLATFORMS = ["all", "tiktok", "instagram", "x"];
export const RULE_SCOPES = ["moment", "hook", "caption", "hashtags", "pacing", "subtitles", "look", "audio", "other"];

/** Same rule text on the same platform and kind always gets the same id. */
export function ruleId(platform, kind, text) {
  return `r${createHash("sha1").update(`${platform}|${kind}|${text}`).digest("hex").slice(0, 8)}`;
}

function toRule(input, source = "claude") {
  const text = String(input?.text ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_RULE_CHARS);
  if (!text) return null;
  const kind = RULE_KINDS.includes(input.kind) ? input.kind : "keep";
  const platform = RULE_PLATFORMS.includes(input.platform) ? input.platform : "all";
  const scope = RULE_SCOPES.includes(input.scope) ? input.scope : "other";
  const evidence = Number.isFinite(Number(input.evidence)) && Number(input.evidence) >= 1 ? Math.floor(Number(input.evidence)) : 1;
  return { id: ruleId(platform, kind, text), text, kind, platform, scope, evidence, source: input.source ?? source };
}

function toPreference(input) {
  const skillId = String(input?.skillId ?? "").trim();
  if (!skillId) return null;
  const weight = Math.max(-1, Math.min(1, Number(input.weight) || 0));
  const platform = RULE_PLATFORMS.includes(input.platform) ? input.platform : "all";
  return { skillId, platform, weight, reason: String(input.reason ?? "").slice(0, 200) };
}

/** StyleMemoryView of spec H.3. An empty memory is version 0 with no rules. */
export function emptyMemory() {
  return { version: 0, updatedAt: null, source: null, rules: [], skillPreferences: [], summary: "", changes: [] };
}

function viewOf(row) {
  if (!row) return emptyMemory();
  return {
    version: row.version,
    updatedAt: row.createdAt,
    source: row.source,
    rules: row.rules.map((rule) => toRule(rule, row.source)).filter(Boolean),
    skillPreferences: row.skillPreferences.map(toPreference).filter(Boolean),
    summary: row.summary,
    changes: row.changes.map(String),
  };
}

/** Production reads production rows only; a sandbox pack reads the newest of either. */
export async function getStyleMemory({ sandbox = false } = {}) {
  return viewOf(await getCurrentMemoryRow({ includeSandbox: Boolean(sandbox) }));
}

/** `memory`: { rules, skillPreferences, summary, changes }. Rules beyond 20 are dropped, weakest evidence first. */
export async function saveStyleMemory(memory, { sandbox = false, source = "claude" } = {}) {
  const seen = new Set();
  const rules = (memory.rules ?? [])
    .map((rule) => toRule(rule, source))
    .filter((rule) => rule && !seen.has(rule.id) && seen.add(rule.id));
  const kept = rules
    .map((rule, order) => ({ rule, order }))
    // The creator's own rules are never the ones dropped.
    .sort(
      (a, b) =>
        Number(b.rule.source === "manual") - Number(a.rule.source === "manual") ||
        b.rule.evidence - a.rule.evidence ||
        a.order - b.order,
    )
    .slice(0, MAX_RULES)
    .sort((a, b) => a.order - b.order)
    .map((entry) => entry.rule);
  await insertMemoryRow({
    rules: kept,
    skillPreferences: (memory.skillPreferences ?? []).map(toPreference).filter(Boolean),
    summary: String(memory.summary ?? ""),
    changes: (memory.changes ?? []).map(String).slice(0, 3),
    source,
    sandbox: Boolean(sandbox),
  });
  return getStyleMemory({ sandbox: true });
}

/** A rule the creator typed in: saved as a new version with source "manual". */
export async function addRule(rule, { sandbox = false } = {}) {
  const added = toRule({ ...rule, evidence: 1 }, "manual");
  if (!added) throw new Error("A rule needs some text");
  added.source = "manual";
  const current = await getStyleMemory({ sandbox });
  if (current.rules.some((item) => item.id === added.id)) return current;
  const saved = await saveStyleMemory({ ...current, rules: [...current.rules, added] }, { sandbox, source: "manual" });
  return sandbox ? saved : getStyleMemory({ sandbox: false });
}

/** Removing a rule is also a new version. An unknown id changes nothing. */
export async function deleteRule(id, { sandbox = false } = {}) {
  const current = await getStyleMemory({ sandbox });
  if (!current.rules.some((rule) => rule.id === id)) return current;
  const saved = await saveStyleMemory(
    { ...current, rules: current.rules.filter((rule) => rule.id !== id), changes: current.changes },
    { sandbox, source: "manual" },
  );
  return sandbox ? saved : getStyleMemory({ sandbox: false });
}

/** Version list for the Director page. */
export async function memoryVersions({ includeSandbox = false } = {}) {
  const rows = await listMemoryVersions({ includeSandbox });
  return rows.map((row) => ({
    version: row.version,
    createdAt: row.createdAt,
    source: row.source,
    ruleCount: Array.isArray(row.rules) ? row.rules.length : 0,
  }));
}

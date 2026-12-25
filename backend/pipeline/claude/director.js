import { getClip, getJob, listClipsForJob } from "../../db/client.js";
import {
  directorUsage24h,
  insertDirectorCall,
  insertDirectorMessage,
  listDirectorCalls,
  listDirectorMessages,
} from "../../db/director.js";
import { MIND_TENETS } from "../../lib/tenets.js";
import { describeReviewStyle, loadVoiceMemory, voiceSourceKey } from "../voice.js";
import { claudeConfigured, ClaudeError, describeKind, getLastAuthError, setCallRecorder, toClaudeError } from "./client.js";
import { claudeConfig, effortSummary } from "./config.js";
import { addRule, deleteRule, getStyleMemory, memoryVersions } from "./memory.js";
import * as tasks from "./tasks.js";
import { mindsConfigured, mindsHealthCached } from "../minds/client.js";
import * as minds from "../minds/tasks.js";

// The public face of the Director (spec J.2). It decides Claude, Minds or rule-based, loads the memories a request
// needs, labels results, and keeps sandbox packs away from production memory.

export { setDirectorSources } from "./tasks.js";

// Every Claude call, ok or not, becomes a director_calls row.
setCallRecorder((row) => insertDirectorCall(row));

const NOT_CONFIGURED_MESSAGE = "Claude is not configured. Set ANTHROPIC_API_KEY to chat with the Director.";

export const PROVIDERS = ["claude", "minds", "rules"];

/**
 * Who plans packs, writes follow-ups and answers the Director chat. DIRECTOR_PROVIDER = claude | minds | rules | auto
 * (default auto: Claude when ANTHROPIC_API_KEY is set, else Minds when MINDS_BUILDER_API_KEY is set, else rules).
 * Edit plans need frames and word indices, so they use Claude whenever it is configured, else the skill's rules.
 */
export function directorProvider(env = process.env) {
  const wanted = String(env.DIRECTOR_PROVIDER ?? "auto").trim().toLowerCase();
  if (PROVIDERS.includes(wanted)) return wanted;
  if (claudeConfigured(env)) return "claude";
  if (mindsConfigured(env)) return "minds";
  return "rules";
}

/** True when packs are planned by an AI (Claude or a Mind), for the progress label. */
export function directorPlans({ sandbox = false } = {}, env = process.env) {
  const provider = directorProvider(env);
  if (provider === "minds") return mindsConfigured(env);
  return provider === "claude" && directorConfigured({ sandbox }, env);
}

function mindsNote(error, what) {
  const detail = String(error?.message ?? error ?? "no answer").replace(/\s+/g, " ").slice(0, 160);
  return `The Mind could not plan this pack (${detail}), so ${what}.`;
}

/** True when Claude may be called for this kind of pack. Preview (sandbox) packs follow CLAUDE_SANDBOX. */
export function directorConfigured({ sandbox = false } = {}, env = process.env) {
  if (!claudeConfigured(env)) return false;
  if (sandbox && String(env.CLAUDE_SANDBOX ?? "on").trim().toLowerCase() === "off") return false;
  return true;
}

/** Preview packs with CLAUDE_SANDBOX=off. A missing key is told apart by the tasks themselves. */
function sandboxOff(sandbox, env = process.env) {
  return Boolean(sandbox) && String(env.CLAUDE_SANDBOX ?? "on").trim().toLowerCase() === "off";
}

export async function directorStatus({ includeSandbox = false } = {}) {
  const config = claudeConfig();
  const provider = directorProvider();
  const authError = getLastAuthError();
  const mindsInfo = mindsConfigured() ? await mindsHealthCached() : { configured: false, ok: false };
  const useMinds = provider === "minds";
  const configured = useMinds ? mindsInfo.configured : claudeConfigured();
  return {
    provider,
    configured,
    ok: useMinds ? Boolean(mindsInfo.ok) : configured && !authError,
    model: useMinds ? `Minds${mindsInfo.name ? ` · ${mindsInfo.name}` : ""}` : config.model,
    minds: mindsInfo,
    fallbacks: config.fallbacks,
    error: useMinds ? (mindsInfo.error ?? null) : authError ? authError.message : null,
    efforts: effortSummary(),
    tenets: [...MIND_TENETS],
    memory: await getStyleMemory({ sandbox: includeSandbox }),
    usage24h: await directorUsage24h(),
  };
}

/* ---------- pack planning ---------- */

// planPack and writeDrafts must send the same bytes in their cached blocks, so the voice and style memories
// loaded for one are kept for the other.
const memoryByJob = new Map();

async function loadMemories(input) {
  const key = input.jobId ?? null;
  if (key && memoryByJob.has(key)) return memoryByJob.get(key);
  const sandbox = Boolean(input.sandbox);
  const voice =
    input.voice ??
    (await loadVoiceMemory({
      includeSandbox: sandbox,
      sourceKey: input.job ? voiceSourceKey(input.job) : (input.sourceKey ?? null),
    }));
  const styleMemory = input.styleMemory ?? (await getStyleMemory({ sandbox }));
  const memories = { voice, styleMemory };
  if (key) {
    memoryByJob.set(key, memories);
    if (memoryByJob.size > 20) memoryByJob.delete(memoryByJob.keys().next().value);
  }
  return memories;
}

async function skillRangesFor(catalogue) {
  const ranges = {};
  try {
    const { getSkill } = await import("../skills/registry.js");
    for (const entry of catalogue ?? []) {
      const skill = await getSkill(entry.id);
      const range = skill?.preset?.pacing?.targetDurationSec;
      if (range) ranges[entry.id] = range;
    }
  } catch {
    // Without the registry the windows are only clamped to the platform limits.
  }
  return ranges;
}

function parseRequest(raw) {
  if (raw && typeof raw === "object") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

/** { platform: skillId } from the creator's latest re-edits that changed the skill (newest first). */
async function recentSkills({ sandbox }, sources) {
  const found = {};
  try {
    const rows = (await sources.listClipEdits({ limit: 20, includeSandbox: Boolean(sandbox) })) ?? [];
    for (const row of rows) {
      const skillId = parseRequest(row.request).skillId;
      if (!skillId) continue;
      const platform = row.platform ?? (await getClip(row.clipId).catch(() => null))?.platform;
      if (platform && !found[platform]) found[platform] = skillId;
    }
  } catch {
    // No re-edit history is not a reason to fail a pack.
  }
  return found;
}

/**
 * Plans the three moments of a pack, with their copy and skill.
 * @returns {{ plan: { sourceKind: string, clips: object[] }, planner: "claude"|"claude_saved"|"fallback", note: string|null }}
 */
export async function directorPlanPack(input) {
  const sandbox = Boolean(input.sandbox);
  const memories = await loadMemories(input);
  const request = {
    ...input,
    ...memories,
    sandbox,
    claudeOff: sandboxOff(sandbox),
    skillRanges: await skillRangesFor(input.catalogue),
    recentSkills: await recentSkills({ sandbox }, tasks.getDirectorSources()),
  };
  if (directorProvider() === "minds") {
    try {
      return await minds.mindsPlanPack(request);
    } catch (error) {
      console.warn(`Director planPack (Minds) fell back: ${String(error?.message ?? error).slice(0, 160)}`);
      const result = tasks.fallbackPackResult(request, null);
      return { ...result, note: mindsNote(error, `moments were picked by rule and the ${request.skillId ? "chosen" : "default"} skill edited them`) };
    }
  }
  return tasks.planPack(request);
}

/**
 * Writes the four drafts. Runs beside directorPlanPack, not after it: each task has its own output schema and therefore
 * its own cache entry, so neither can read what the other wrote.
 */
export async function directorWriteDrafts(input) {
  const sandbox = Boolean(input.sandbox);
  const memories = await loadMemories(input);
  if (directorProvider() === "minds") {
    try {
      return await minds.mindsWriteDrafts({ ...input, ...memories, sandbox });
    } catch {
      const { fallbackArtifacts } = await import("../artifacts.js");
      return { artifacts: fallbackArtifacts(input.transcript), planner: "fallback", note: null };
    }
  }
  return tasks.writeDrafts({ ...input, ...memories, sandbox, claudeOff: sandboxOff(sandbox) });
}

/** Edit plans for one or more clips (a pack passes all three, a re-edit one). */
export async function directorPlanEdits(input) {
  const sandbox = Boolean(input.sandbox);
  const styleMemory = input.styleMemory ?? (await getStyleMemory({ sandbox }));
  return tasks.planEdits({ ...input, styleMemory, sandbox, claudeOff: sandboxOff(sandbox) });
}

/** Follow-up note of a ready pack; also appended to the Director's conversation. */
export async function directorFollowUp(input) {
  const sandbox = Boolean(input.sandbox);
  const result = directorProvider() === "minds"
    ? await minds.mindsFollowUp({ ...input, sandbox })
    : await tasks.writeFollowUp({ ...input, sandbox, claudeOff: sandboxOff(sandbox) });
  await insertDirectorMessage({
    role: "director",
    kind: "follow_up",
    text: `${result.followUp.reminder} ${result.followUp.nextMove}`,
    jobId: input.jobId ?? null,
    meta: { planner: result.planner },
    sandbox,
  }).catch((error) => console.warn("Director follow-up was not saved to the conversation", error));
  memoryByJob.delete(input.jobId ?? null);
  return { reminder: result.followUp.reminder, nextMove: result.followUp.nextMove };
}

/* ---------- reviews and learning ---------- */

const VERBS = { approve: "approved", reject: "rejected", edit: "edited" };

/** One line in the Director's conversation for a review the creator made. The reviewed words are never quoted. */
export async function recordReview({ job, clip, action, before = null, after = null, notes = null }) {
  const style = describeReviewStyle({
    action,
    originalHook: before?.hook ?? clip?.hook,
    editedHook: after?.hook ?? null,
    originalCaption: before?.caption ?? clip?.caption,
    editedCaption: after?.caption ?? null,
  });
  const title = job?.sourceTitle ?? "the source video";
  if (directorProvider() === "minds") {
    // The Mind learns from every review in its own conversation (deferred, never blocks the review).
    minds.mindsRememberReview({
      title, platform: clip?.platform ?? "clip", action, note: notes,
      originalHook: before?.hook ?? clip?.hook, editedHook: after?.hook ?? null,
      originalCaption: before?.caption ?? clip?.caption, editedCaption: after?.caption ?? null,
      sandbox: Boolean(job?.sandbox),
    }).catch(() => {});
  }
  const text = `You ${VERBS[action] ?? action} the ${clip?.platform ?? "clip"} clip of "${title}": ${style}${notes ? `. Your note: ${notes}` : ""}`;
  return insertDirectorMessage({
    role: "event",
    kind: "pack_event",
    text,
    jobId: job?.id ?? clip?.jobId ?? null,
    meta: { action, platform: clip?.platform ?? null },
    sandbox: Boolean(job?.sandbox),
  });
}

/** When every clip of the pack has been reviewed, learn from the reviews. Never throws. */
export async function maybeDistill({ jobId, sandbox = false }) {
  try {
    const useMinds = directorProvider() === "minds";
    if (!useMinds && !directorConfigured({ sandbox })) return { distilled: false, reason: "Claude is off" };
    const clips = await listClipsForJob(jobId);
    if (clips.length === 0 || clips.some((clip) => clip.status === "needs_review")) {
      return { distilled: false, reason: "clips still waiting for review" };
    }
    if (useMinds) {
      const job = await getJob(jobId).catch(() => null);
      const reply = await minds.mindsRecapSession({ title: job?.sourceTitle ?? "the source video", clips, sandbox });
      if (!reply) return { distilled: false, reason: "the Mind did not answer" };
      await insertDirectorMessage({ role: "director", kind: "memory_update", text: reply.slice(0, 2000), jobId, meta: { task: "mindsRecap", model: "minds" }, sandbox: Boolean(sandbox) });
      return { distilled: true, memory: null, minds: true };
    }
    const memory = await tasks.distillStyle({ sandbox: Boolean(sandbox), jobId });
    return memory ? { distilled: true, memory } : { distilled: false, reason: "nothing changed" };
  } catch (error) {
    console.warn("Director distill failed", error);
    return { distilled: false, reason: "failed" };
  }
}

/* ---------- Director page ---------- */

const pendingChats = new Set();

/** Resolves when no chat reply is being written (tests wait on this). */
export async function directorIdle() {
  while (pendingChats.size) await Promise.allSettled([...pendingChats]);
}

async function answerChat(row, { sandbox }) {
  try {
    const catalogue = await (async () => {
      try {
        return await (await import("../skills/registry.js")).skillCatalogue();
      } catch {
        return [];
      }
    })();
    const reply = directorProvider() === "minds" ? await minds.mindsChatReply(row.text) : await tasks.chatReply({ sandbox, catalogue, jobId: null });
    await insertDirectorMessage({ role: "director", kind: "chat", text: reply.text, meta: { task: "chatReply", model: reply.model, replyTo: row.id }, sandbox });
  } catch (error) {
    const wrapped = toClaudeError(error);
    console.warn(`Director chat failed: ${wrapped.kind} ${wrapped.detail ?? ""}`.trim());
    await insertDirectorMessage({
      role: "director",
      kind: "chat",
      text: `${describeKind(wrapped.kind, wrapped)}. Try again in a moment.`,
      meta: { task: "chatReply", error: wrapped.kind, replyTo: row.id },
      sandbox,
    }).catch(() => {});
  }
}

/** Stores the creator's message and answers it in the background. Throws a 400-style error without Claude. */
export async function sendDirectorMessage(text, { sandbox = false } = {}) {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) throw Object.assign(new Error("Message is empty"), { status: 400, code: "empty" });
  const viaMinds = directorProvider() === "minds" && mindsConfigured();
  if (!viaMinds && !directorConfigured({ sandbox })) {
    throw Object.assign(new Error(NOT_CONFIGURED_MESSAGE), { status: 400, code: "not_configured" });
  }
  const row = await insertDirectorMessage({ role: "user", kind: "chat", text: trimmed, sandbox: Boolean(sandbox) });
  const work = answerChat(row, { sandbox: Boolean(sandbox) }).finally(() => pendingChats.delete(work));
  pendingChats.add(work);
  return { messageId: row.id };
}

function publicMessage(message) {
  return {
    id: message.id,
    role: message.role,
    kind: message.kind,
    text: message.text,
    jobId: message.jobId,
    createdAt: message.createdAt,
    ...(message.error ? { error: message.error } : {}),
  };
}

/** DirectorMessage[] (oldest first). Production hides sandbox rows; previews see both. */
export async function directorHistory({ limit = 40, includeSandbox = false } = {}) {
  return (await listDirectorMessages({ limit, includeSandbox })).map(publicMessage);
}

export async function directorMemoryView({ includeSandbox = false } = {}) {
  return {
    memory: await getStyleMemory({ sandbox: includeSandbox }),
    versions: await memoryVersions({ includeSandbox }),
  };
}

export async function addDirectorRule(rule, { sandbox = false } = {}) {
  return addRule(rule, { sandbox });
}

/** Returns the memory after the delete; an unknown id changes nothing. */
export async function deleteDirectorRule(id, { sandbox = false } = {}) {
  return deleteRule(id, { sandbox });
}

export async function directorCalls({ limit = 20 } = {}) {
  return listDirectorCalls({ limit });
}

export { ClaudeError as DirectorError };

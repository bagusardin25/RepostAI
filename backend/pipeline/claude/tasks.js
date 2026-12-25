import fs from "node:fs";
import { createHash } from "node:crypto";
import { getClip, getSetting, listClipsForJob, listJobs, listVoiceEdits, setSetting } from "../../db/client.js";
import { insertDirectorMessage, listDirectorMessages } from "../../db/director.js";
import { PLATFORMS } from "../../lib/constants.js";
import { fallbackArtifacts, normalizeArtifacts } from "../artifacts.js";
import { diversifyClipWindows, normalizeTitleCard, parsePlanClips } from "../recipes.js";
import { describeReviewStyle } from "../voice.js";
import { callStructured, callText, claudeConfigured, ClaudeError, describeKind, toClaudeError } from "./client.js";
import { claudeConfig } from "./config.js";
import { defaultSkillId, fallbackFollowUp, heuristicEditPlan, heuristicPackPlan } from "./fallback-plan.js";
import { getStyleMemory, ruleId, saveStyleMemory } from "./memory.js";
import {
  cachedBlock,
  chatContextMessage,
  chatSystem,
  clipBlock,
  directorSystem,
  distillSystem,
  distillTask,
  draftsTask,
  editFrameLabel,
  editorSystem,
  editTask,
  followUpTask,
  overviewFrameLabel,
  packTask,
  skillsBlock,
  sourceBlock,
  styleMemoryPrompt,
  textBlock,
  truncateTranscript,
} from "./prompts.js";
import { createAsker, createPriorityLimiter, createSavedAnswers, HIGH, LOW, promptKey } from "./queue.js";

export { ClaudeError as DirectorError };

/* ---------- schemas ---------- */

const schemaCache = new Map();

export function loadClaudeSchema(name) {
  if (!schemaCache.has(name)) {
    const url = new URL(`../../schemas/claude/${name}.schema.json`, import.meta.url);
    schemaCache.set(name, JSON.parse(fs.readFileSync(url, "utf8")));
  }
  return schemaCache.get(name);
}

export const SCHEMA_OF_TASK = {
  planPack: "pack-plan",
  writeDrafts: "drafts",
  planEdits: "edit-plan",
  distillStyle: "style-memory",
  writeFollowUp: "follow-up",
};

const SOURCE_KINDS = loadClaudeSchema("pack-plan").properties.sourceKind.enum;

/* ---------- queue and saved answers ---------- */

let limiter = null;
let ask = null;

function getAsker() {
  if (!ask) {
    limiter = createPriorityLimiter(claudeConfig().maxParallel);
    ask = createAsker({
      limiter,
      saved: createSavedAnswers({
        get: (key) => getSetting(`claude.answer.${key}`),
        set: (key, value) => setSetting(`claude.answer.${key}`, value),
      }),
    });
  }
  return ask;
}

/** Tests build a new limiter after changing CLAUDE_MAX_PARALLEL. */
export function resetClaudeQueue() {
  limiter = null;
  ask = null;
}

const PRIORITY = { planPack: HIGH, writeDrafts: HIGH, planEdits: HIGH, distillStyle: LOW, writeFollowUp: LOW, chatReply: LOW };

// Other data the Director reads, set by runner 3 (the re-edit table lives in db/client.js).
const sources = { listClipEdits: async () => [] };

export function getDirectorSources() {
  return sources;
}

export function setDirectorSources(next = {}) {
  if (typeof next.listClipEdits === "function") sources.listClipEdits = next.listClipEdits;
}

/** Images become their hash, so a saved answer keys on pixels without storing them. */
export function stripImages(value) {
  if (Array.isArray(value)) return value.map(stripImages);
  if (value && typeof value === "object") {
    if (value.type === "image" && value.source?.data) {
      return { type: "image", sha256: createHash("sha256").update(value.source.data).digest("hex") };
    }
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, stripImages(item)]));
  }
  return value;
}

export function answerKey(task, { system, messages, schema }, env = process.env) {
  const config = claudeConfig(env);
  return promptKey([task, config.model, config.tasks[task].effort, schema?.$id ?? null, stripImages(system), stripImages(messages)]);
}

async function runStructured(task, request, { reuseSaved = false, jobId = null } = {}) {
  const config = claudeConfig().tasks[task];
  const key = answerKey(task, request);
  const answer = await getAsker()(
    key,
    ({ signal, timeoutMs }) => callStructured(task, { ...request, jobId, signal, timeoutMs }).then((result) => result.data),
    {
      priority: PRIORITY[task] ?? LOW,
      timeoutMs: config.timeoutMs,
      waitMs: config.waitMs ?? undefined,
      reuseSaved,
      accept: (value) => value && typeof value === "object",
    },
  );
  if (!answer) throw new ClaudeError("timeout", "no answer within the wait budget");
  return { data: answer.value, saved: answer.saved };
}

function logFallback(task, error) {
  const wrapped = toClaudeError(error);
  console.warn(`Director ${task} fell back: ${wrapped.kind} ${wrapped.detail ?? ""}`.trim());
  return wrapped;
}

/** A ClaudeError when no call may be made (no key, or preview packs with CLAUDE_SANDBOX=off), else null. */
function unavailable(input) {
  if (input?.claudeOff) return new ClaudeError("not_configured", "sandbox_off");
  if (!claudeConfigured()) return new ClaudeError("not_configured", "no_key");
  return null;
}

/* ---------- frames ---------- */

/** Label + base64 image blocks for FrameRefs; a missing file is skipped. `label(frame, index)` names each frame. */
export function frameBlocks(frames, label) {
  const blocks = [];
  (frames ?? []).forEach((frame, index) => {
    let data;
    try {
      data = fs.readFileSync(frame.path).toString("base64");
    } catch {
      console.warn("Director frame skipped, file not readable");
      return;
    }
    blocks.push(textBlock(label(frame, index)));
    blocks.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } });
  });
  return blocks;
}

/* ---------- planPack and writeDrafts ---------- */

function sourceInput(input) {
  return {
    voice: input.voice,
    styleMemory: input.styleMemory,
    title: input.title,
    durationSec: input.durationSec,
    transcript: input.transcript,
    maxChars: claudeConfig().transcriptMaxChars,
  };
}

/** The system block and the source block of planPack and writeDrafts (the same bytes; each task caches them under its own schema). */
export function sharedPrefix(input) {
  return {
    system: [cachedBlock(directorSystem(input.catalogue))],
    source: cachedBlock(sourceBlock(sourceInput(input))),
  };
}

export function buildPlanPackRequest(input) {
  const { system, source } = sharedPrefix(input);
  const frames = input.frames ?? [];
  const content = [
    source,
    textBlock(packTask({ skillId: input.skillId ?? null })),
    ...frameBlocks(frames, (frame, index) => overviewFrameLabel(index + 1, frames.length, frame.t)),
  ];
  return { system, messages: [{ role: "user", content }], schema: loadClaudeSchema("pack-plan") };
}

export function buildWriteDraftsRequest(input) {
  const { system, source } = sharedPrefix(input);
  return { system, messages: [{ role: "user", content: [source, textBlock(draftsTask())] }], schema: loadClaudeSchema("drafts") };
}

export function fallbackPackResult(input, error) {
  const skillIds = (input.catalogue ?? []).map((skill) => skill.id);
  const plan = heuristicPackPlan({ ...input, skillIds: skillIds.length ? skillIds : null });
  let note = null;
  if (error && error.kind === "not_configured") {
    // Not an error: the pack simply runs without AI (spec B.6).
    note =
      error.detail === "sandbox_off"
        ? "Claude is off for preview packs."
        : `No Claude API key: moments picked by rule and edited by the ${input.skillId ?? defaultSkillId()} skill.`;
  } else if (error) {
    const wrapped = logFallback("planPack", error);
    const editor = input.skillId ? "chosen skill" : "default skill";
    note = `${describeKind(wrapped.kind, wrapped)}, so moments were picked by rule and the ${editor} edited them without AI.`;
  }
  return { plan, planner: "fallback", note };
}

/** Claude's pack plan -> clips for all three platforms (a missing platform comes from the rule-based plan). */
export function normalizePackPlan(data, input) {
  const catalogue = input.catalogue ?? [];
  const parsed = parsePlanClips(data, input.durationSec, input.transcript, {
    skillIds: catalogue.length ? catalogue.map((skill) => skill.id) : null,
    fixedSkillId: input.skillId ?? null,
    defaultSkillId: defaultSkillId(),
    ranges: input.skillRanges ?? {},
  });
  const byPlatform = new Map();
  for (const clip of parsed) if (!byPlatform.has(clip.platform)) byPlatform.set(clip.platform, clip);
  if (byPlatform.size === 0) throw new ClaudeError("parse", "the plan had no usable clips");
  const missing = PLATFORMS.filter((platform) => !byPlatform.has(platform));
  const rule = missing.length
    ? heuristicPackPlan({ ...input, skillIds: catalogue.length ? catalogue.map((skill) => skill.id) : null }).clips
    : [];
  const clips = diversifyClipWindows(
    PLATFORMS.map((platform) => byPlatform.get(platform) ?? rule.find((clip) => clip.platform === platform)).filter(Boolean),
    input.durationSec,
  );
  return {
    sourceKind: SOURCE_KINDS.includes(data.sourceKind) ? data.sourceKind : "other",
    clips,
    missing,
  };
}

export async function planPack(input) {
  const off = unavailable(input);
  if (off) return fallbackPackResult(input, off);
  try {
    const request = buildPlanPackRequest(input);
    const { data, saved } = await runStructured("planPack", request, { reuseSaved: input.reuseSaved, jobId: input.jobId });
    const { missing, ...plan } = normalizePackPlan(data, input);
    const notes = [];
    const cut = truncateTranscript(input.transcript, claudeConfig().transcriptMaxChars);
    if (cut.truncatedAtSec != null) notes.push(`The transcript was cut after ${Math.floor(cut.truncatedAtSec / 60)}:${String(cut.truncatedAtSec % 60).padStart(2, "0")} to fit.`);
    if (missing.length) notes.push(`Claude gave no clip for ${missing.join(", ")}, so the rule-based pick was used there.`);
    return { plan, planner: saved ? "claude_saved" : "claude", note: notes.length ? notes.join(" ") : null };
  } catch (error) {
    return fallbackPackResult(input, error);
  }
}

export async function writeDrafts(input) {
  const fallback = (error) => {
    const wrapped = error && error.kind !== "not_configured" ? logFallback("writeDrafts", error) : null;
    return {
      artifacts: fallbackArtifacts(input.transcript),
      planner: "fallback",
      note: wrapped ? `${describeKind(wrapped.kind, wrapped)}, so the drafts were written from the transcript by rule.` : null,
    };
  };
  const off = unavailable(input);
  if (off) return fallback(off);
  try {
    const { data, saved } = await runStructured("writeDrafts", buildWriteDraftsRequest(input), {
      reuseSaved: input.reuseSaved,
      jobId: input.jobId,
    });
    return { artifacts: normalizeArtifacts(data, input.transcript), planner: saved ? "claude_saved" : "claude", note: null };
  } catch (error) {
    return fallback(error);
  }
}

/* ---------- planEdits ---------- */

function asInt(value) {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

function clamp(value, low, high, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(high, Math.max(low, number)) : fallback;
}

function uniqueBy(items, keyOf) {
  const seen = new Set();
  return items.filter((item) => {
    const key = keyOf(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const REMOVE_REASONS = ["filler", "false_start", "repetition", "tangent"];
const ZOOM_STYLES = ["punch", "push"];
const EMPHASIS_LEVELS = ["keyword", "strong"];
const TRANSITION_TYPES = ["cut", "fade", "flash", "zoom", "whip"];

/**
 * One entry of Claude's edit plan -> a plan that only names words, segments, sounds and presets that exist.
 * `clipInput`: { platform, hook, titleCard?, skill: { preset }, words, segments }.
 */
export function normalizeEditPlan(raw, clipInput) {
  const preset = clipInput.skill?.preset ?? {};
  const wordIds = new Set((clipInput.words ?? []).map((word) => word.i));
  const segmentIds = (clipInput.segments ?? []).map((segment) => segment.id);
  const segmentSet = new Set(segmentIds);
  const list = (value) => (Array.isArray(value) ? value.filter((item) => item && typeof item === "object") : []);

  const range = (item) => {
    let from = asInt(item.fromWord);
    let to = asInt(item.toWord);
    if (from == null || to == null) return null;
    if (to < from) [from, to] = [to, from];
    return wordIds.has(from) && wordIds.has(to) ? { fromWord: from, toWord: to } : null;
  };

  const removeWords = uniqueBy(
    list(raw.removeWords)
      .map((item) => {
        const span = range(item);
        return span ? { ...span, reason: REMOVE_REASONS.includes(item.reason) ? item.reason : "tangent" } : null;
      })
      .filter(Boolean),
    (item) => `${item.fromWord}:${item.toWord}`,
  );

  const focus = preset.reframe?.defaultFocus ?? { cx: 0.5, cy: 0.42 };
  const reframeById = new Map();
  for (const item of list(raw.reframe)) {
    if (!segmentSet.has(item.segment) || reframeById.has(item.segment)) continue;
    const pan = item.panTo && typeof item.panTo === "object" ? { cx: clamp(item.panTo.cx, 0, 1, focus.cx), cy: clamp(item.panTo.cy, 0, 1, focus.cy) } : null;
    reframeById.set(item.segment, {
      segment: item.segment,
      cx: clamp(item.cx, 0, 1, focus.cx),
      cy: clamp(item.cy, 0, 1, focus.cy),
      zoom: clamp(item.zoom, 1, 1.5, 1),
      panTo: pan,
      subject: String(item.subject ?? "").trim().slice(0, 60) || "the speaker",
    });
  }
  const reframe = segmentIds.map(
    (id) => reframeById.get(id) ?? { segment: id, cx: focus.cx, cy: focus.cy, zoom: 1, panTo: null, subject: "the speaker" },
  );

  const zooms = uniqueBy(
    list(raw.zooms)
      .map((item) => {
        const span = range(item);
        return span ? { ...span, scale: clamp(item.scale, 1, 1.5, 1.15), style: ZOOM_STYLES.includes(item.style) ? item.style : "punch" } : null;
      })
      .filter(Boolean),
    (item) => `${item.fromWord}:${item.toWord}`,
  );

  const emphasisByWord = new Map();
  for (const item of list(raw.emphasis)) {
    const word = asInt(item.word);
    if (word == null || !wordIds.has(word)) continue;
    const level = EMPHASIS_LEVELS.includes(item.level) ? item.level : "keyword";
    if (emphasisByWord.get(word) !== "strong") emphasisByWord.set(word, level);
  }
  const emphasis = [...emphasisByWord.entries()].sort((a, b) => a[0] - b[0]).map(([word, level]) => ({ word, level }));

  const lastSegment = segmentIds[segmentIds.length - 1];
  const transitions = uniqueBy(
    list(raw.transitions).filter(
      (item) => segmentSet.has(item.afterSegment) && item.afterSegment !== lastSegment && TRANSITION_TYPES.includes(item.type),
    ),
    (item) => item.afterSegment,
  ).map((item) => ({ afterSegment: item.afterSegment, type: item.type }));

  const allowedSfx = new Set(preset.audio?.sfx?.enabled ? (preset.audio.sfx.allowed ?? []) : []);
  const sfx = uniqueBy(
    list(raw.sfx).filter((item) => asInt(item.atWord) != null && wordIds.has(item.atWord) && allowedSfx.has(item.sound)),
    (item) => `${item.atWord}:${item.sound}`,
  ).map((item) => ({ atWord: item.atWord, sound: item.sound }));

  const allowedGrades = preset.grade?.allowedPresets ?? [];
  return {
    platform: clipInput.platform,
    removeWords,
    reframe,
    zooms,
    emphasis,
    transitions,
    sfx,
    titleCard: normalizeTitleCard(raw.titleCard, clipInput.titleCard || clipInput.hook),
    gradePreset: allowedGrades.includes(raw.gradePreset) ? raw.gradePreset : null,
    notes: String(raw.notes ?? "").replace(/\s+/g, " ").trim().slice(0, 400),
  };
}

export function buildPlanEditsRequest(input) {
  const clips = input.clips ?? [];
  const content = [
    textBlock(
      [
        `Source: ${input.title ?? "video"}${input.sourceSize ? `, ${input.sourceSize.width}x${input.sourceSize.height}` : ""}`,
        styleMemoryPrompt(input.styleMemory),
      ]
        .filter(Boolean)
        .join("\n"),
    ),
    textBlock(skillsBlock(clips)),
  ];
  for (const clip of clips) {
    content.push(textBlock(clipBlock(clip)));
    content.push(...frameBlocks(clip.frames, (frame) => editFrameLabel(clip.platform, frame, clip.segments)));
  }
  content.push(textBlock(editTask({ instructions: input.instructions ?? null, previousPlans: input.previousPlans ?? null })));
  return { system: [cachedBlock(editorSystem())], messages: [{ role: "user", content }], schema: loadClaudeSchema("edit-plan") };
}

export async function planEdits(input) {
  const clips = input.clips ?? [];
  const fallbackAll = (error) => {
    const wrapped = error && error.kind !== "not_configured" ? logFallback("planEdits", error) : null;
    return {
      plans: clips.map((clip) => heuristicEditPlan(clip)),
      planners: clips.map(() => "fallback"),
      note: wrapped ? `${describeKind(wrapped.kind, wrapped)}, so the chosen skills edited the clips by rule without AI.` : null,
    };
  };
  if (clips.length === 0) return { plans: [], planners: [], note: null };
  const off = unavailable(input);
  if (off) return fallbackAll(off);
  try {
    const { data, saved } = await runStructured("planEdits", buildPlanEditsRequest(input), { reuseSaved: input.reuseSaved, jobId: input.jobId });
    const entries = Array.isArray(data.clips) ? data.clips.filter((item) => item && typeof item === "object") : [];
    const used = new Set();
    const plans = [];
    const planners = [];
    clips.forEach((clip) => {
      const index = entries.findIndex((entry, at) => !used.has(at) && entry.platform === clip.platform);
      if (index === -1) {
        plans.push(heuristicEditPlan(clip));
        planners.push("fallback");
        return;
      }
      used.add(index);
      plans.push(normalizeEditPlan(entries[index], clip));
      planners.push(saved ? "claude_saved" : "claude");
    });
    const missing = planners.filter((planner) => planner === "fallback").length;
    return {
      plans,
      planners,
      note: missing ? `Claude gave no edit plan for ${missing} clip${missing === 1 ? "" : "s"}, so the skill edited ${missing === 1 ? "it" : "them"} by rule.` : null,
    };
  } catch (error) {
    return fallbackAll(error);
  }
}

/* ---------- distillStyle ---------- */

const GRAM = 6;

function wordsOf(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}'\s]/gu, " ")
    .split(/\s+/)
    .map((word) => word.replace(/^'+|'+$/g, ""))
    .filter(Boolean);
}

export function wordGrams(text, size = GRAM) {
  const words = wordsOf(text);
  const grams = new Set();
  for (let at = 0; at + size <= words.length; at += 1) grams.add(words.slice(at, at + size).join(" "));
  return grams;
}

/** True when the rule repeats a run of 6 or more words from a reviewed hook or caption. */
export function copiesReviewedText(ruleText, reviewedGrams) {
  for (const gram of wordGrams(ruleText)) if (reviewedGrams.has(gram)) return true;
  return false;
}

/** Claude's rewritten memory -> what is saved: no copied lines, the creator's own rules kept, three bullets. */
export function normalizeDistill(data, { current, reviewedTexts = [] }) {
  const reviewed = new Set();
  for (const text of reviewedTexts) for (const gram of wordGrams(text)) reviewed.add(gram);
  const claudeRules = (Array.isArray(data.rules) ? data.rules : [])
    .filter((rule) => rule && typeof rule.text === "string" && !copiesReviewedText(rule.text, reviewed))
    .map((rule) => ({ ...rule, source: "claude" }));
  const manual = (current?.rules ?? []).filter((rule) => rule.source === "manual");
  const rules = [...manual, ...claudeRules].filter(
    (rule, at, all) => all.findIndex((other) => ruleId(other.platform, other.kind, other.text) === ruleId(rule.platform, rule.kind, rule.text)) === at,
  );
  return {
    rules,
    skillPreferences: Array.isArray(data.skillPreferences) ? data.skillPreferences : [],
    summary: String(data.summary ?? "").trim(),
    changes: (Array.isArray(data.changes) ? data.changes : []).map((line) => String(line).trim()).filter(Boolean).slice(0, 3),
  };
}

function describeClipEdit(row, clip) {
  let request = row.request;
  if (typeof request === "string") {
    try {
      request = JSON.parse(request);
    } catch {
      request = {};
    }
  }
  request = request && typeof request === "object" ? request : {};
  const parts = [];
  if (request.skillId) parts.push(`switched skill to ${request.skillId}`);
  const leaves = [];
  const walk = (value, path) => {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const [key, item] of Object.entries(value)) walk(item, [...path, key]);
    } else if (path.length) {
      leaves.push(`${path.join(".")}=${String(value)}`);
    }
  };
  walk(request.tweaks, []);
  if (leaves.length) parts.push(`changed ${leaves.slice(0, 4).join(", ")}`);
  if (request.hook) parts.push("rewrote the title card");
  if (request.instructions) parts.push(`asked: ${String(request.instructions).trim().slice(0, 120)}`);
  if (request.replan) parts.push("asked for a new plan");
  return `on ${clip?.platform ?? "a clip"} ${parts.join("; ") || "re-edited the clip"}`;
}

export async function gatherDistillInput({ sandbox = false } = {}) {
  const voiceEdits = await listVoiceEdits(40, null, { includeSandbox: Boolean(sandbox) });
  const clipEditRows = (await sources.listClipEdits({ limit: 20, includeSandbox: Boolean(sandbox) })) ?? [];
  const skillByClip = new Map();
  const clipOf = async (clipId) => {
    if (!skillByClip.has(clipId)) skillByClip.set(clipId, await getClip(clipId).catch(() => null));
    return skillByClip.get(clipId);
  };
  const reviews = [];
  const notes = [];
  const reviewedTexts = [];
  const skillsUsed = [];
  for (const edit of voiceEdits) {
    const clip = await clipOf(edit.clipId);
    const skill = clip?.skillId ?? null;
    reviews.push(`${edit.platform}: ${edit.action}${skill ? ` (skill ${skill})` : ""} — ${describeReviewStyle(edit)}`);
    if (edit.note) notes.push(`${edit.platform} ${edit.action}: ${edit.note}`);
    reviewedTexts.push(edit.originalHook, edit.editedHook, edit.originalCaption, edit.editedCaption);
    if (skill) skillsUsed.push(`${edit.platform}: ${skill}`);
  }
  const edits = [];
  for (const row of clipEditRows) edits.push(describeClipEdit(row, await clipOf(row.clipId)));
  return {
    reviews,
    notes,
    edits,
    skillsUsed: [...new Set(skillsUsed)],
    reviewedTexts: reviewedTexts.filter(Boolean),
    isEmpty: voiceEdits.length === 0 && clipEditRows.length === 0,
  };
}

/** Rewrites the creator's style memory from the newest reviews and re-edits. Returns the saved memory, or null. */
export async function distillStyle({ sandbox = false, jobId = null } = {}) {
  if (!claudeConfigured()) return null;
  try {
    const gathered = await gatherDistillInput({ sandbox });
    if (gathered.isEmpty) return null;
    const current = await getStyleMemory({ sandbox });
    const request = {
      system: [cachedBlock(distillSystem())],
      messages: [
        {
          role: "user",
          content: [
            textBlock(
              distillTask({
                rules: current.rules,
                skillPreferences: current.skillPreferences,
                reviews: gathered.reviews,
                notes: gathered.notes,
                edits: gathered.edits,
                skillsUsed: gathered.skillsUsed,
              }),
            ),
          ],
        },
      ],
      schema: loadClaudeSchema("style-memory"),
    };
    const { data } = await runStructured("distillStyle", request, { jobId });
    const next = normalizeDistill(data, { current, reviewedTexts: gathered.reviewedTexts });
    const memory = await saveStyleMemory(next, { sandbox, source: "claude" });
    await insertDirectorMessage({
      role: "director",
      kind: "memory_update",
      text: next.changes.map((line) => `- ${line}`).join("\n") || "Style memory updated.",
      jobId,
      meta: { task: "distillStyle", version: memory.version },
      sandbox,
    });
    return memory;
  } catch (error) {
    logFallback("distillStyle", error);
    return null;
  }
}

/* ---------- writeFollowUp ---------- */

const FOLLOW_UP_SYSTEM = "You are the RepostAI Director. You write short, plain notes for the creator. You never publish anything.";

export function buildFollowUpRequest(input) {
  return {
    system: [textBlock(FOLLOW_UP_SYSTEM)],
    messages: [{ role: "user", content: [textBlock(followUpTask({ title: input.title, platforms: input.platforms, skills: input.skills, clips: input.clips }))] }],
    schema: loadClaudeSchema("follow-up"),
  };
}

export function normalizeFollowUp(data, fallback) {
  const reminder = String(data?.reminder ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  const nextMove = String(data?.nextMove ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
  return { reminder: reminder || fallback.reminder, nextMove: nextMove || fallback.nextMove };
}

export async function writeFollowUp(input) {
  const fallback = fallbackFollowUp(input.title);
  // Sandbox packs keep test chatter away from Claude.
  if (input.sandbox || unavailable(input)) return { followUp: fallback, planner: "fallback", note: null };
  try {
    const { data, saved } = await runStructured("writeFollowUp", buildFollowUpRequest(input), { reuseSaved: input.reuseSaved, jobId: input.jobId });
    return { followUp: normalizeFollowUp(data, fallback), planner: saved ? "claude_saved" : "claude", note: null };
  } catch (error) {
    logFallback("writeFollowUp", error);
    return { followUp: fallback, planner: "fallback", note: null };
  }
}

/* ---------- chatReply ---------- */

export function chatMessagesFrom(rows) {
  const turns = rows
    .filter((row) => row.text && row.text.trim())
    .map((row) => ({ role: row.role === "user" ? "user" : "assistant", text: row.text }));
  while (turns.length && turns[0].role !== "user") turns.shift();
  const merged = [];
  for (const turn of turns) {
    const last = merged[merged.length - 1];
    if (last && last.role === turn.role) last.text += `\n\n${turn.text}`;
    else merged.push({ ...turn });
  }
  return merged;
}

async function recentPacks(limit, includeSandbox) {
  try {
    const jobs = (await listJobs({ includeSandbox })).slice(0, limit);
    const packs = [];
    for (const job of jobs) {
      const clips = await listClipsForJob(job.id);
      packs.push({ title: job.sourceTitle, status: job.status, skills: [...new Set(clips.map((clip) => clip.skillId).filter(Boolean))].sort() });
    }
    return packs;
  } catch {
    return [];
  }
}

/** Answers the newest chat message. Throws a ClaudeError on failure; the caller stores an error row. */
export async function chatReply({ sandbox = false, catalogue = [], jobId = null } = {}) {
  const rows = await listDirectorMessages({ limit: 30, includeSandbox: Boolean(sandbox), kinds: ["chat", "memory_update"] });
  const turns = chatMessagesFrom(rows);
  if (turns.length === 0 || turns[turns.length - 1].role !== "user") throw new ClaudeError("bad_request", "no message to answer");
  const lastIndex = turns.length - 1;
  const messages = turns.map((turn, index) => ({
    role: turn.role,
    content: [index === lastIndex ? cachedBlock(turn.text) : textBlock(turn.text)],
  }));
  const memory = await getStyleMemory({ sandbox: Boolean(sandbox) });
  messages.push({ role: "system", content: chatContextMessage({ memory, packs: await recentPacks(3, Boolean(sandbox)) }) });
  const config = claudeConfig().tasks.chatReply;
  const answer = await getAsker()(
    promptKey(["chatReply", stripImages(messages), Date.now()]),
    ({ signal, timeoutMs }) => callText("chatReply", { system: [cachedBlock(chatSystem(catalogue))], messages, jobId, signal, timeoutMs }),
    { priority: LOW, timeoutMs: config.timeoutMs },
  );
  if (!answer) throw new ClaudeError("timeout", "no answer in time");
  return { text: answer.value.text.trim(), model: answer.value.model };
}

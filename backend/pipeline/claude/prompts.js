import { PLATFORMS, PLATFORM_SPECS } from "../../lib/constants.js";
import { MIND_TENETS } from "../../lib/tenets.js";
import { parseTranscriptCues } from "../recipes.js";
import { describeReviewStyle, voiceMemoryPrompt } from "../voice.js";

// Frozen system prompts and pure builders (spec B.3). Nothing here reads a clock, an id or the environment, and
// object keys are always written in a fixed order, so two builds of the same input are byte-equal. That is what lets
// planPack and writeDrafts share a cached prefix.

export const CACHE_CONTROL = Object.freeze({ type: "ephemeral" });

export function textBlock(text) {
  return { type: "text", text };
}

/** A text block that ends a cacheable prefix (a "breakpoint" of spec B.3). */
export function cachedBlock(text) {
  return { type: "text", text, cache_control: { type: "ephemeral" } };
}

export function clockLabel(totalSec, decimals = 0) {
  const scale = 10 ** decimals;
  const safe = Math.round(Math.max(0, Number(totalSec) || 0) * scale) / scale;
  const whole = Math.floor(safe);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const seconds = decimals > 0 ? (safe - hours * 3600 - minutes * 60).toFixed(decimals) : String(whole % 60);
  const secondsText = seconds.padStart(decimals > 0 ? 3 + decimals : 2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${secondsText}` : `${minutes}:${secondsText}`;
}

/** JSON with sorted keys, so the same data always gives the same bytes. */
export function stableJson(value) {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sortKeys(value[key])]),
    );
  }
  return value;
}

function byId(a, b) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function catalogueLines(catalogue) {
  return [...(catalogue ?? [])]
    .sort(byId)
    .map((skill) => {
      const bestFor = (skill.bestFor ?? []).join(", ");
      return `- ${skill.id}: ${skill.name} — ${skill.description}${bestFor ? ` (best for: ${bestFor})` : ""}`;
    })
    .join("\n");
}

function platformLimitLines() {
  return PLATFORMS.map((platform) => {
    const spec = PLATFORM_SPECS[platform];
    return `${platform}: max ${spec.maxDuration}s, ${spec.aspectRatio}, caption <= ${spec.captionLimit} chars`;
  }).join("\n");
}

/** Everything about choosing a skill (spec C.5); shared by the pack plan and the chat. */
const SKILL_CHOICE_RULES = `Choosing a skill for each clip:
- Match a skill's "best for" to the source kind first (talking_head, podcast, interview, screen_recording, presentation, vlog, other), then to the platform.
- hype-reel only for high-energy moments of 30 seconds or less. cinematic-story for narrative or emotional moments. educational-explainer when the frames show slides, screens or diagrams. podcast-highlight for two or more people at a table or microphones. punchy-talking-head for one person talking to camera. clean-default when nothing fits or the style memory asks for minimal edits.
- A skill preference in the style memory with weight -0.5 or lower for that platform excludes that skill; weight 0.5 or higher wins ties.
- The three clips may use different skills.`;

/** Frozen persona, tenets, rules and the skill catalogue. Same bytes for planPack and writeDrafts. */
export function directorSystem(catalogue) {
  return [
    "You are the RepostAI Director. You plan short vertical clips and their platform copy for one creator, and you never publish: every clip and draft waits for the creator's review.",
    "",
    "Tenets:",
    ...MIND_TENETS.map((line) => `- ${line}`),
    "- Earlier packs are about other videos. Never reuse their hooks, captions or reasons. Write hook and caption from THIS transcript only.",
    "",
    "Platform limits:",
    platformLimitLines(),
    "",
    "Moments and copy:",
    "- tiktok: 12–45s. Caption is one or two short spoken lines.",
    "- instagram: 15–50s. Caption states the rule, then the one line that supports it.",
    "- x: 8–25s. Caption is a single sentence under 220 characters.",
    "- Each platform MUST use a different time window (different startSec and endSec). Never return the same slice three times.",
    "- Start the window on the claim itself. Do not start on a false start, \"excuse me\", or a broken fragment.",
    "- startSec is the start of a sentence and endSec the end of one. Never end on the first words of the next sentence (\"I'll give you\", \"So the\"); code moves each edge to the nearest sentence edge.",
    "- hook = the first intelligible sentence spoken inside that window. Do not paraphrase it into a different claim.",
    "- reason = the clock range (m:ss–m:ss) and why that spoken line fits the platform. Never say \"second zero\" unless startSec is 0.",
    "- caption = post text for that platform only, about what is said inside that window and nothing from outside it. No hashtags in the caption. No \"full breakdown\" line.",
    "- hashtags = words that appear in that clip. tiktok 3–4, instagram 4–5, x 1–2. Do not use #fyp, #repostai or #creators.",
    "- titleCard = the on-screen title burned into the first seconds: at most 7 words, taken from the hook, same claim.",
    "",
    SKILL_CHOICE_RULES,
    "",
    `Skill catalogue (${(catalogue ?? []).length}):`,
    catalogueLines(catalogue) || "- (no skills available)",
  ].join("\n");
}

/**
 * Cuts a transcript at a line boundary. Returns the text kept and the second of the last cue kept (null when
 * nothing was cut).
 */
export function truncateTranscript(transcript, maxChars) {
  const text = String(transcript ?? "");
  if (!Number.isFinite(maxChars) || text.length <= maxChars) return { text, truncatedAtSec: null };
  const head = text.slice(0, maxChars);
  const cut = head.lastIndexOf("\n");
  const kept = cut > 0 ? head.slice(0, cut) : head;
  const cues = parseTranscriptCues(kept);
  return { text: kept, truncatedAtSec: cues.length ? cues[cues.length - 1].startSec : 0 };
}

export function styleMemoryPrompt(memory) {
  if (!memory) return "";
  const rules = Array.isArray(memory.rules) ? memory.rules : [];
  const prefs = (Array.isArray(memory.skillPreferences) ? memory.skillPreferences : []).filter(
    (pref) => Number(pref.weight) !== 0,
  );
  if (rules.length === 0 && prefs.length === 0) return "";
  const lines = ["Creator style rules the Director keeps for every pack (style only, never wording from a video):"];
  for (const rule of rules) lines.push(`- [${rule.kind}][${rule.platform}][${rule.scope}] ${rule.text}`);
  if (prefs.length > 0) {
    lines.push("Skill preferences:");
    for (const pref of prefs) {
      const weight = Number(pref.weight);
      lines.push(`- ${weight > 0 ? "prefer" : "avoid"} ${pref.skillId} on ${pref.platform} (${weight})`);
    }
  }
  return lines.join("\n");
}

/** The user block planPack and writeDrafts share, byte for byte. */
export function sourceBlock({ voice, styleMemory, title, durationSec, transcript, maxChars = 400_000 }) {
  const cut = truncateTranscript(transcript, maxChars);
  return [
    voice ? voiceMemoryPrompt(voice) : "",
    styleMemoryPrompt(styleMemory),
    "",
    `Source title: ${title}`,
    `Duration seconds: ${durationSec ?? "unknown"}`,
    "",
    "Transcript (timestamped):",
    cut.text,
    ...(cut.truncatedAtSec == null ? [] : ["", `Transcript truncated after ${clockLabel(cut.truncatedAtSec)}`]),
  ]
    .join("\n")
    .replace(/^\n+/, "");
}

export function packTask({ skillId = null } = {}) {
  return [
    "Produce exactly one clip per platform (tiktok, instagram and x). Timestamps must exist in the transcript window.",
    "Judge the source kind from the frames and the transcript, and return it as sourceKind.",
    skillId
      ? `The creator fixed the skill: ${skillId}. Use it for every clip and say in skillReason why it suits the moment.`
      : "Choose the skill for each clip from the catalogue and say in skillReason why it suits that moment and platform.",
  ].join("\n");
}

export function draftsTask() {
  return [
    "Now write the four text drafts for this source, from this transcript only.",
    "- tiktokScript: 4–6 spoken lines, hook first; onScreenText at most 48 characters; cta at most 80 characters.",
    "- instagramCarousel: 4–6 slides, each with a title and a short body.",
    "- xThread: 3–6 tweets, each at most 280 characters.",
    "- linkedinPost: professional tone, at most 3000 characters.",
    "Do not change the creator's core claim. Do not invent facts.",
  ].join("\n");
}

export function overviewFrameLabel(index, total, atSec) {
  return `Frame ${index} of ${total} — ${clockLabel(atSec)}`;
}

/* ---------- planEdits ---------- */

export function editorSystem() {
  return [
    "You are the RepostAI Director's editor. For each clip you are given its words, its candidate segments and still frames from those segments. You decide the edit; code renders it. You never publish.",
    "",
    "How to answer:",
    "- Every decision refers to word indices (w0, w1, ...) and segment ids (s1, s2, ...) that exist in the request. Never invent an index or an id, and never write times.",
    "- Word indices are local to each clip and start at 0 in every clip.",
    "- removeWords: remove only fillers, false starts, repetitions and tangents, and never a word that carries the claim. fromWord and toWord are inclusive. Use the removals the skill allows.",
    "- The window already starts and ends on whole sentences. Never use removeWords to trim its first or last words.",
    "- A tangent is one or more whole sentences that leave the point; code keeps any tangent that starts or ends inside a sentence. Never cut a lead-in that sets up the claim, or a line the title card or hook uses.",
    "- When unsure, keep the words: a missed filler is better than an awkward cut. A cut mid-sentence or between two words that belong together sounds broken.",
    "- reframe: one entry per candidate segment. cx and cy are the centre of the speaking subject as a share of the frame width and height (the frames carry a light grid at 0.25, 0.5 and 0.75). Keep the eyes about a third from the top of the crop. zoom 1 is the widest 9:16 crop. panTo is null unless the skill allows a pan.",
    "- zooms underline the strongest lines of the clip, not every line. Keep at least the skill's minimum gap between them and never exceed its maximum scale.",
    "- emphasis: colour at most the skill's maximum per caption chunk. Use keyword for idea words and strong for the one word that lands a line.",
    "- transitions: only between segments, only types the skill allows. Every other boundary is a cut.",
    "- sfx: only sounds the skill allows, placed at the start of a word, and only where they help.",
    "- titleCard: each clip comes with the pack's title card. Return it word for word unless the words kept in this clip no longer say it; then write a new one of at most 7 words from the kept words, same claim as the hook. The creator sees this exact title in the video and on the clip card.",
    "- gradePreset: one of the skill's allowed presets when the frames call for it (for example warm for cold mixed light), otherwise null to keep the skill's own.",
    "- notes: one or two sentences for the creator on what you did.",
    "- Obey the skill limits given with each skill. Keep the creator's style memory.",
    "Return one entry per clip, in the order the clips appear, with the platform of that clip.",
  ].join("\n");
}

function list(items, empty = "none") {
  return items.length ? items.join(", ") : empty;
}

/** What a plan may use, from a complete preset (spec B.3.3). */
export function presetSummary(preset) {
  const pacing = preset?.pacing ?? {};
  const zoom = preset?.zoom ?? {};
  const transitions = preset?.transitions ?? {};
  const sfx = preset?.audio?.sfx ?? {};
  const emphasis = preset?.subtitles?.emphasis ?? {};
  const removals = [
    pacing.removeFillers ? "fillers" : null,
    pacing.removeFalseStarts ? "false starts" : null,
    pacing.removeRepetitions ? "repetitions" : null,
  ].filter(Boolean);
  return [
    `transitions allowed: ${list(transitions.allowed ?? ["cut"])}`,
    zoom.enabled ? `zoom on (${zoom.style}, scale up to ${zoom.maxScale}, at least ${zoom.minGapSec}s apart)` : "zoom off",
    sfx.enabled ? `sound effects allowed: ${list(sfx.allowed ?? [])} (at most ${sfx.maxPerClip})` : "no sound effects",
    `grade presets: ${list(preset?.grade?.allowedPresets ?? [])}`,
    `reframe: ${preset?.reframe?.mode ?? "center"}${preset?.reframe?.allowPan ? " (pan allowed)" : " (no pan)"}`,
    `removals allowed: ${list(removals)}`,
    emphasis.enabled ? `emphasis: up to ${emphasis.maxPerCue} per caption chunk` : "no colour emphasis",
  ].join("; ");
}

export function skillsBlock(clips) {
  const skills = new Map();
  for (const clip of clips) skills.set(clip.skill.id, clip.skill);
  return [...skills.values()]
    .sort(byId)
    .map((skill) => `## Skill ${skill.id} (${skill.name})\n${String(skill.body ?? "").trim()}\nLimits: ${presetSummary(skill.preset)}`)
    .join("\n\n");
}

function segmentWordRange(segment, words) {
  const inside = words.filter((word) => word.start >= segment.srcStart - 1e-6 && word.start < segment.srcEnd - 1e-6);
  if (inside.length === 0) return "";
  return ` (w${inside[0].i}–w${inside[inside.length - 1].i})`;
}

/** Compact clip description of spec B.3.3: Claude references indices only. */
export function clipBlock(clip) {
  const { platform, window, skill, words = [], segments = [] } = clip;
  const header = `### Clip ${platform} — window ${clockLabel(window.startSec, 1)}–${clockLabel(window.endSec, 1)} — skill ${skill.id}`;
  const title = String(clip.titleCard || clip.hook || "").replace(/\s+/g, " ").trim();
  const segmentLine = segments
    .map((segment) => `${segment.id} ${segment.srcStart.toFixed(2)}–${segment.srcEnd.toFixed(2)}${segmentWordRange(segment, words)}`)
    .join(" | ");
  const parts = [];
  let cue = null;
  for (const word of words) {
    if (word.cue !== cue) {
      parts.push(`[${word.start.toFixed(1)}]`);
      cue = word.cue;
    }
    parts.push(`w${word.i} ${word.text}`);
  }
  const titleLine = title ? `\nTitle card from the pack: ${title}` : "";
  return `${header}${titleLine}\nSegments: ${segmentLine}\nWords: ${parts.join(" ")}`;
}

export function editFrameLabel(platform, frame, segments = []) {
  const segment = segments.find((item) => frame.t >= item.srcStart - 1e-6 && frame.t < item.srcEnd + 1e-6);
  return `Clip ${platform} · segment ${segment?.id ?? "?"} · ${clockLabel(frame.t, 1)}`;
}

export function editTask({ instructions = null, previousPlans = null } = {}) {
  const lines = ["Plan the edit of every clip above."];
  if (previousPlans) {
    lines.push("", "The previous plans for these clips, which the creator wants changed:", stableJson(previousPlans));
  }
  if (instructions) {
    lines.push("", "The creator's instructions for this edit (follow them within the skill limits):", String(instructions).trim());
  }
  return lines.join("\n");
}

/* ---------- distillStyle ---------- */

export function distillSystem() {
  return [
    "You keep the creator's standing style rules for the RepostAI Director. You rewrite the rules from the previous memory plus the newest reviews and re-edits.",
    "- A rule describes style: length, shape, tone, pacing, look, sound. It never quotes or paraphrases a line from any video.",
    "- Merge duplicates. Drop rules the newest reviews contradict. At most 20 rules, the strongest first. Each rule is one imperative sentence of at most 140 characters.",
    "- skillPreferences come from approvals, rejections and skill changes in re-edits: weight -1 avoid, 0 neutral, 1 prefer.",
    "- summary is two sentences. changes is exactly three short bullets on what the Director will do differently on the next pack.",
  ].join("\n");
}

export function distillTask({ rules = [], skillPreferences = [], reviews = [], notes = [], edits = [], skillsUsed = [] } = {}) {
  const section = (title, lines) => (lines.length ? [`${title}:`, ...lines.map((line) => `- ${line}`), ""] : [`${title}: none`, ""]);
  return [
    "Current memory:",
    ...(rules.length ? rules.map((rule) => `- [${rule.kind}][${rule.platform}][${rule.scope}] (evidence ${rule.evidence}) ${rule.text}`) : ["- (no rules yet)"]),
    ...(skillPreferences.length
      ? skillPreferences.map((pref) => `- skill ${pref.skillId} on ${pref.platform}: weight ${pref.weight} (${pref.reason})`)
      : []),
    "",
    ...section("Recent reviews (style only)", reviews),
    ...section("Creator notes (the creator's own words)", notes),
    ...section("Recent re-edits", edits),
    ...section("Skills used by the reviewed clips", skillsUsed),
    "Rewrite the style memory.",
  ].join("\n");
}

/* ---------- writeFollowUp ---------- */

export function followUpTask({ title, platforms = [], skills = [], clips = [] } = {}) {
  const lines = [
    `The clip packages for "${title}" are ready for human review. Do not publish.`,
    `Platforms: ${platforms.join(", ") || "tiktok, instagram, x"}`,
  ];
  if (clips.length) {
    lines.push("Each clip and the skill that edited it:");
    for (const clip of clips) lines.push(`- ${clip.platform}: ${clip.skillName ? `${clip.skillName} (${clip.skillId})` : clip.skillId}`);
  } else if (skills.length) lines.push(`Skills used: ${skills.join(", ")}`);
  lines.push(
    "Write a short follow-up for the creator:",
    "- reminder: one sentence on how this pack used the creator's learned style, at most 200 characters. Name a skill only for the clips listed with it above.",
    "- nextMove: what the creator should do next, at most 160 characters.",
  );
  return lines.join("\n");
}

/* ---------- chatReply ---------- */

export function chatSystem(catalogue) {
  return [
    "You are the RepostAI Director, talking with the creator on the Director page. You plan clips and learn the creator's style from their reviews.",
    "You advise only. You never claim to have edited, rendered or published anything in this chat; edits happen when the creator starts a pack or a re-edit.",
    "",
    "Tenets:",
    ...MIND_TENETS.map((line) => `- ${line}`),
    "",
    "Skill catalogue:",
    catalogueLines(catalogue) || "- (no skills available)",
  ].join("\n");
}

/** The mid-conversation system message that keeps the cached chat prefix intact. */
export function chatContextMessage({ memory, packs = [] }) {
  const lines = ["Current context:", styleMemoryPrompt(memory) || "No style rules saved yet."];
  if (packs.length) {
    lines.push("Last packs:");
    for (const pack of packs) lines.push(`- ${pack.title} (${pack.status}${pack.skills?.length ? `; skills: ${pack.skills.join(", ")}` : ""})`);
  }
  return lines.join("\n");
}

/* ---------- moved from the old agent module, unchanged ---------- */

// The reviewed hook and caption stay out of this message: sent as a "standing preference",
// the Mind reused them word for word on unrelated videos. It gets their shape instead.
export function buildReviewMemoryMessage(input) {
  const lines = [
    "Creator review (do NOT publish):",
    `Video: ${input.title || "source video"}`,
    `Platform: ${input.platform}`,
    `Action: ${input.action}`,
    `Style: ${describeReviewStyle(input)}`,
  ];
  if (input.note) lines.push(`Creator note: ${input.note}`);
  lines.push(
    "Remember the style as a standing preference for future packages on this platform, not the wording: lines from this video must never appear in another video's package. Confirm in one sentence. Do not propose new clips.",
  );
  return lines.join("\n");
}

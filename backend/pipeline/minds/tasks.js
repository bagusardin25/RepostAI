import { PLATFORM_SPECS } from "../../lib/constants.js";
import { extractJsonObject } from "../../lib/json.js";
import { fallbackArtifacts, normalizeArtifacts } from "../artifacts.js";
import { styleMemoryPrompt } from "../claude/memory.js";
import { normalizePackPlan } from "../claude/tasks.js";
import { describeReviewStyle, voiceMemoryPrompt } from "../voice.js";
import { askMind, HIGH, LOW, mindsConfigured } from "./client.js";

// The Director's tasks on Minds. One turn plans the pack: the three moments with their copy and skill, and the four
// drafts (as upstream RepostAI did). Reviews are told to the Mind so it learns the creator's style; follow-ups and the
// Director chat are Mind turns too. Edit plans stay with the skills' rules (Minds gets no frames or word indices).

// How long a pack waits for the Mind in total, queue included, before it falls back to the rules.
export const PROPOSAL_WAIT_MS = 120_000;
const TRANSCRIPT_CHARS = 12_000;

export function buildPackPrompt(input) {
  const limits = Object.entries(PLATFORM_SPECS)
    .map(([platform, spec]) => `${platform}: max ${spec.maxDuration}s, ${spec.aspectRatio}, caption <= ${spec.captionLimit} chars`)
    .join("\n");
  const catalogue = (input.catalogue ?? []).map((s) => `- ${s.id}: ${s.name} — ${s.description}${s.bestFor ? ` (best for: ${s.bestFor})` : ""}`).join("\n");
  const skillLine = input.skillId
    ? `The creator fixed the edit style: use "skillId": "${input.skillId}" for every clip.`
    : `Choose the edit style of each clip from these skills ("skillId"):\n${catalogue || "- clean-default: Clean minimal"}`;
  const style = styleMemoryPrompt(input.styleMemory);
  return `You are RepostAI, a persistent content-repurposing strategist for one creator.

Tenets:
- NEVER publish. Only propose packages for human review.
- NEVER change the creator's core claim. Adapt format and tone only.
- Prefer hook-first clips. Skip long intros unless the creator likes them.
- Ground every timestamp in the transcript. Do not invent moments.
- Earlier messages in this conversation are about other videos. Never reuse their hooks, captions, or reasons. Write hook and caption from THIS transcript only.

${input.voice ? voiceMemoryPrompt(input.voice) : ""}
${style ? `\n${style}\n` : ""}
Source title: ${input.title}
Duration seconds: ${input.durationSec ?? "unknown"}

Platform limits:
${limits}

Transcript (timestamped):
${String(input.transcript ?? "").slice(0, TRANSCRIPT_CHARS)}

${skillLine}

Return ONLY JSON with this shape:
{
  "sourceKind": "talking_head" | "podcast" | "interview" | "screen_recording" | "presentation" | "vlog" | "other",
  "clips": [
    {
      "platform": "tiktok" | "instagram" | "x",
      "startSec": number,
      "endSec": number,
      "aspectRatio": "9:16",
      "reason": "why this moment fits the platform",
      "hook": "on-screen first line",
      "titleCard": "the title burned on screen, at most 7 words",
      "caption": "platform copy",
      "hashtags": ["#example"],
      "skillId": "one of the skills above",
      "skillReason": "why this edit style fits"
    }
  ],
  "artifacts": {
    "tiktokScript": { "lines": ["spoken line"], "onScreenText": "short overlay", "cta": "follow prompt" },
    "instagramCarousel": { "slides": [{ "title": "slide title", "body": "slide copy" }] },
    "xThread": { "tweets": ["tweet 1", "tweet 2"] },
    "linkedinPost": { "text": "professional post" }
  }
}

Produce exactly one clip per platform (tiktok, instagram, and x). Timestamps must exist in the transcript window.
Each platform MUST use a different time window (different startSec and endSec). Do not return the same slice three times.
- tiktok: 12–45s. Caption is one or two short spoken lines.
- instagram: 15–50s. Caption states the rule, then the one line that supports it.
- x: 8–25s. Caption is a single sentence under 220 characters.
Start the window on the claim itself. Do not start on a false start, "excuse me", or a broken fragment.
hook = the first intelligible sentence spoken inside that window. Do not paraphrase it into a different claim.
reason = the clock range (m:ss–m:ss) and why that spoken line fits the platform. Never say "second zero" unless startSec is 0.
caption = post text for that platform only. No hashtags in the caption. No "full breakdown" line.
hashtags = words that appear in that clip. tiktok 3–4, instagram 4–5, x 1–2. Do not use #fyp, #repostai, or #creators.
Also produce the four text artifacts. Tweets <= 280 chars. Carousel 4-6 slides. LinkedIn stays professional.`;
}

function hasClips(text) {
  try {
    const root = extractJsonObject(text);
    return Array.isArray(root?.clips) && root.clips.length > 0;
  } catch {
    return false;
  }
}

// planPack and writeDrafts run side by side; both read the same Mind turn.
const turnsByJob = new Map();

function packTurn(input) {
  const key = input.jobId ?? buildPackPrompt(input);
  if (!turnsByJob.has(key)) {
    const turn = askMind(buildPackPrompt(input), {
      priority: HIGH,
      timeoutMs: 180_000,
      waitMs: PROPOSAL_WAIT_MS,
      reuseSaved: Boolean(input.reuseSaved),
      accept: hasClips,
    }).then((answer) => {
      if (!answer) throw new Error(`the Mind did not reply with clip packages within ${PROPOSAL_WAIT_MS / 1000}s`);
      return { data: extractJsonObject(answer.text), saved: answer.saved };
    });
    turnsByJob.set(key, turn);
    turn.catch(() => {}).finally(() => setTimeout(() => turnsByJob.delete(key), 60_000).unref?.());
  }
  return turnsByJob.get(key);
}

/** Same result shape as the Claude planPack, with planner "minds" or "minds_saved". Throws when the Mind fails. */
export async function mindsPlanPack(input) {
  const { data, saved } = await packTurn(input);
  const { missing, ...plan } = normalizePackPlan(data, input);
  const note = missing.length ? `The Mind gave no clip for ${missing.join(", ")}, so the rule-based pick was used there.` : null;
  return { plan, planner: saved ? "minds_saved" : "minds", note };
}

/** The four drafts from the same turn; falls back to the transcript drafts when the turn had none. */
export async function mindsWriteDrafts(input) {
  const { data, saved } = await packTurn(input);
  if (!data?.artifacts) return { artifacts: fallbackArtifacts(input.transcript), planner: "fallback", note: null };
  return { artifacts: normalizeArtifacts(data.artifacts, input.transcript), planner: saved ? "minds_saved" : "minds", note: null };
}

/* ---------- follow-up, reviews, chat ---------- */

export function fallbackFollowUp(title) {
  return {
    reminder: `Packages for "${title}" are ready. Nothing ships until you review them.`,
    nextMove: "Approve, edit, or reject each clip so I remember your voice on the next job.",
  };
}

export function parseFollowUp(text, fallback) {
  try {
    const root = extractJsonObject(text);
    const reminder = String(root.reminder ?? root.message ?? "").trim();
    const nextMove = String(root.nextMove ?? root.next_move ?? root.cta ?? "").trim();
    if (!reminder && !nextMove) return fallback;
    return { reminder: reminder || fallback.reminder, nextMove: nextMove || fallback.nextMove };
  } catch {
    const trimmed = String(text ?? "").trim();
    return trimmed ? { reminder: trimmed.slice(0, 280), nextMove: fallback.nextMove } : fallback;
  }
}

/** `{ followUp, planner }`. Sandbox packs keep test chatter out of the Mind's conversation. */
export async function mindsFollowUp({ title, platforms = [], sandbox = false, reuseSaved = false }) {
  const fallback = fallbackFollowUp(title);
  if (!mindsConfigured() || sandbox) return { followUp: fallback, planner: "fallback" };
  const prompt = `The clip packages for "${title}" are ready for human review. Do not publish.

Platforms: ${platforms.join(", ") || "tiktok, instagram, x"}

Write a short autonomous follow-up as JSON only:
{
  "reminder": "one sentence on how you adapted from learned voice",
  "nextMove": "what the creator should do next"
}`;
  try {
    const answer = await askMind(prompt, {
      priority: LOW,
      timeoutMs: 60_000,
      reuseSaved,
      accept: (text) => {
        try {
          const root = extractJsonObject(text);
          return Boolean(root.reminder || root.nextMove || root.next_move);
        } catch {
          return false;
        }
      },
    });
    return answer ? { followUp: parseFollowUp(answer.text, fallback), planner: "minds" } : { followUp: fallback, planner: "fallback" };
  } catch (error) {
    console.warn(`Minds follow-up fell back: ${String(error?.message ?? error).slice(0, 160)}`);
    return { followUp: fallback, planner: "fallback" };
  }
}

// The reviewed hook and caption stay out of this message: sent as a "standing preference", the Mind reused them
// word for word on unrelated videos. It gets their shape instead.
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

export function buildSessionRecapMessage({ title, clips = [] }) {
  const rows = clips
    .map((clip) => {
      const style = clip.status === "edited"
        ? describeReviewStyle({ action: "edit", originalHook: clip.hook, editedHook: clip.editedHook, originalCaption: clip.caption, editedCaption: clip.editedCaption })
        : "";
      return `- ${clip.platform}: ${clip.status}${clip.reviewNote ? ` — ${clip.reviewNote}` : ""}${style ? ` → ${style}` : ""}`;
    })
    .join("\n");
  return `All packages for "${title}" were reviewed. Do NOT publish.

${rows}

Reply with 3 short bullets of what you will do differently on the next job. Describe style, not lines from this video. No new clip JSON.`;
}

/** Tells the Mind about one review (queued, low priority). Never throws. */
export async function mindsRememberReview(input) {
  if (!mindsConfigured() || input.sandbox) return { sent: false };
  try {
    await askMind(buildReviewMemoryMessage(input), { priority: LOW, timeoutMs: 45_000 });
    return { sent: true };
  } catch (error) {
    console.warn(`Minds review memory failed: ${String(error?.message ?? error).slice(0, 160)}`);
    return { sent: false };
  }
}

/** When a pack is fully reviewed: the recap, and the Mind's three bullets back. Never throws. */
export async function mindsRecapSession(input) {
  if (!mindsConfigured() || input.sandbox) return null;
  try {
    const answer = await askMind(buildSessionRecapMessage(input), { priority: LOW, timeoutMs: 60_000 });
    return answer?.text ?? null;
  } catch (error) {
    console.warn(`Minds recap failed: ${String(error?.message ?? error).slice(0, 160)}`);
    return null;
  }
}

/** One chat turn on the Director page: the Mind's plain-text reply. Throws when the Mind does not answer. */
export async function mindsChatReply(text) {
  const answer = await askMind(String(text ?? "").trim(), { priority: LOW, timeoutMs: 90_000 });
  if (!answer?.text) throw new Error("the Mind did not answer within 90s");
  return { text: answer.text, model: "minds" };
}

// The Minds platform was removed (the Director on the Claude API replaces it). This shim keeps the old export
// names answering "not configured" so process.js, http/mind.js, http/health.js and http/clip-review.js keep
// working until runner 3 rewires them and deletes this file.
import { buildReviewMemoryMessage } from "./claude/prompts.js";
import { fallbackFollowUp } from "./claude/fallback-plan.js";

export { buildReviewMemoryMessage };

const ALIAS = "main";

export function mindsConfigured() {
  return false;
}

export function conversationAlias() {
  return ALIAS;
}

export async function mindsHealth() {
  return { configured: false, ok: false };
}

export async function proposeClipsWithMinds() {
  return null;
}

export async function rememberCreatorDecision() {
  return { sent: false };
}

export async function rememberReviewSession() {
  return { sent: false };
}

// The old not-configured branch returned the plain follow-up text, so a finished pack still gets one.
export async function requestAutonomousFollowUp(input) {
  return fallbackFollowUp(input.title);
}

export async function sendMindMessage() {
  throw new Error("MINDS_BUILDER_API_KEY is not set");
}

export async function seedMindTenets() {
  return sendMindMessage();
}

export async function getMindHistory() {
  return [];
}

export async function getMindDesk() {
  return {
    configured: false,
    ok: false,
    alias: ALIAS,
    mind: null,
    circle: [],
    equippedSkills: [],
    bazaarSkills: [],
  };
}

export async function equipBazaarSkill() {
  throw new Error("Minds was removed");
}

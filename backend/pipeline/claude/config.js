// Claude Director settings. Pure: every call reads the environment again, so tests can change it.

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

export const TASK_NAMES = ["planPack", "writeDrafts", "planEdits", "distillStyle", "writeFollowUp", "chatReply", "planShort"];

const DEFAULT_MODEL = "claude-opus-5-5";
const DEFAULT_PARALLEL = 3;
const DEFAULT_TRANSCRIPT_MAX_CHARS = 400_000;

function effortFrom(value, fallback) {
  const clean = String(value ?? "").trim().toLowerCase();
  return EFFORTS.includes(clean) ? clean : fallback;
}

function positiveInt(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 1 ? Math.floor(number) : fallback;
}

/**
 * @param {Record<string, string | undefined>} env
 * @returns {{
 *   model: string, fallbacks: boolean, maxParallel: number, transcriptMaxChars: number,
 *   tasks: Record<string, { effort: string, maxTokens: number, timeoutMs: number, waitMs: number | null }>
 * }}
 */
export function claudeConfig(env = process.env) {
  const plan = effortFrom(env.CLAUDE_EFFORT_PLAN, "high");
  const model = String(env.CLAUDE_MODEL ?? "").trim() || DEFAULT_MODEL;
  return {
    model,
    fallbacks: String(env.CLAUDE_FALLBACKS ?? "on").trim().toLowerCase() !== "off",
    maxParallel: positiveInt(env.CLAUDE_MAX_PARALLEL, DEFAULT_PARALLEL),
    transcriptMaxChars: positiveInt(env.CLAUDE_TRANSCRIPT_MAX_CHARS, DEFAULT_TRANSCRIPT_MAX_CHARS),
    tasks: {
      planPack: { effort: plan, maxTokens: 32_000, timeoutMs: 240_000, waitMs: 300_000 },
      // Kept equal to planPack's effort (one setting for the pack plan and its drafts).
      writeDrafts: { effort: plan, maxTokens: 16_000, timeoutMs: 180_000, waitMs: 240_000 },
      planEdits: {
        effort: effortFrom(env.CLAUDE_EFFORT_EDIT, "high"),
        maxTokens: 32_000,
        timeoutMs: 240_000,
        waitMs: 300_000,
      },
      distillStyle: {
        effort: effortFrom(env.CLAUDE_EFFORT_DISTILL, "medium"),
        maxTokens: 8_000,
        timeoutMs: 120_000,
        waitMs: null,
      },
      writeFollowUp: {
        effort: effortFrom(env.CLAUDE_EFFORT_FOLLOWUP, "low"),
        maxTokens: 2_000,
        timeoutMs: 60_000,
        waitMs: 90_000,
      },
      chatReply: {
        effort: effortFrom(env.CLAUDE_EFFORT_CHAT, "medium"),
        maxTokens: 8_000,
        timeoutMs: 120_000,
        waitMs: null,
      },
      // Animated shorts (docs/animated-shorts/PLAN.md): script, scenes and post copy in one call.
      planShort: { effort: plan, maxTokens: 16_000, timeoutMs: 180_000, waitMs: 240_000 },
    },
  };
}

/** Efforts in the shape DirectorStatus (§H.3) wants. */
export function effortSummary(env = process.env) {
  const { tasks } = claudeConfig(env);
  return {
    plan: tasks.planPack.effort,
    edit: tasks.planEdits.effort,
    drafts: tasks.writeDrafts.effort,
    distill: tasks.distillStyle.effort,
    followUp: tasks.writeFollowUp.effort,
    chat: tasks.chatReply.effort,
  };
}

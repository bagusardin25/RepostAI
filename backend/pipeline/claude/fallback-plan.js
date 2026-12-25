import { fallbackClipRecipes, normalizeTitleCard } from "../recipes.js";

// The no-Claude path (spec B.6): same output shapes as Claude's normalized answers, chosen by rule.

export const FILLER_TOKENS = new Set("um uh uhm umm erm er ah hmm mm eh emm anu".split(" "));

export function defaultSkillId(env = process.env) {
  return String(env.DEFAULT_SKILL_ID ?? "").trim() || "clean-default";
}

/** Lowercased, with punctuation dropped, so "Um," and "um" compare equal. */
export function plainToken(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}']/gu, "");
}

/**
 * Three clips (one per platform) picked by rule.
 * Input: { title, durationSec, transcript, skillId (fixed by the creator, or null), recentSkills ({ platform: skillId }
 * from the creator's latest re-edits), skillIds (ids that exist; optional) }
 */
export function heuristicPackPlan(input) {
  const recipes = fallbackClipRecipes(input.transcript ?? "", input.durationSec, input.title ?? "");
  const known = input.skillIds ? new Set(input.skillIds) : null;
  const fallbackSkill = defaultSkillId();
  const recent = input.recentSkills ?? {};
  const clips = recipes.map((recipe) => {
    let skillId = fallbackSkill;
    let skillReason = "Clean minimal is the default edit when Claude is not choosing.";
    if (input.skillId) {
      skillId = input.skillId;
      skillReason = "The creator chose this skill for the pack.";
    } else if (recent[recipe.platform] && (!known || known.has(recent[recipe.platform]))) {
      skillId = recent[recipe.platform];
      skillReason = "Your latest re-edit of this platform used this skill.";
    }
    return {
      ...recipe,
      titleCard: normalizeTitleCard("", recipe.hook),
      skillId,
      skillReason,
    };
  });
  return { sourceKind: "other", clips };
}

/** Indices of the words to cut, grouped into inclusive ranges of one reason each. */
function removalRanges(words, { fillers, repetitions }) {
  const flagged = new Map();
  words.forEach((word, position) => {
    const token = plainToken(word.text);
    if (fillers && FILLER_TOKENS.has(token)) {
      flagged.set(word.i, "filler");
      return;
    }
    const next = words[position + 1];
    if (repetitions && token.length >= 2 && next && plainToken(next.text) === token && !flagged.has(word.i)) {
      flagged.set(word.i, "repetition");
    }
  });
  const ranges = [];
  for (const [index, reason] of [...flagged.entries()].sort((a, b) => a[0] - b[0])) {
    const last = ranges[ranges.length - 1];
    if (last && last.reason === reason && last.toWord === index - 1) last.toWord = index;
    else ranges.push({ fromWord: index, toWord: index, reason });
  }
  return ranges;
}

/**
 * The edit plan of one clip without Claude.
 * Input: { platform, hook, titleCard?, skill: { name, preset }, words, segments }
 */
export function heuristicEditPlan(clipInput) {
  const preset = clipInput.skill?.preset ?? {};
  const pacing = preset.pacing ?? {};
  const focus = preset.reframe?.defaultFocus ?? { cx: 0.5, cy: 0.42 };
  return {
    platform: clipInput.platform,
    removeWords: removalRanges(clipInput.words ?? [], {
      fillers: Boolean(pacing.removeFillers),
      repetitions: Boolean(pacing.removeRepetitions),
    }),
    reframe: (clipInput.segments ?? []).map((segment) => ({
      segment: segment.id,
      cx: focus.cx,
      cy: focus.cy,
      zoom: 1,
      panTo: null,
      subject: "the speaker",
    })),
    zooms: [],
    emphasis: [],
    transitions: [],
    sfx: [],
    titleCard: normalizeTitleCard(clipInput.titleCard, clipInput.hook),
    gradePreset: null,
    notes: `Edited by the ${clipInput.skill?.name ?? "default"} skill without Claude.`,
  };
}

export function fallbackFollowUp(title) {
  return {
    reminder: `Packages for "${title}" are ready. Nothing ships until you review them.`,
    nextMove: "Approve, edit, or reject each clip so I remember your voice on the next job.",
  };
}

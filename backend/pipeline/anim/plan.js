import fs from "node:fs";
import { callStructured, claudeConfigured, ClaudeError, toClaudeError } from "../claude/client.js";
import { cachedBlock } from "../claude/prompts.js";
import { wordWeight } from "../edit/words.js";
import {
  BACKDROPS, CHARACTER_NOTES, CHARACTERS, LIMITS, MUSIC_MOODS, PLATFORMS, POSES, PROPS, SHORT_SKILLS, TEMPLATE_NOTES, TEMPLATES,
} from "./library.js";

// Animated shorts, step 1 (docs/animated-shorts/PLAN.md): topic or script -> one structured Claude call (planShort)
// -> a normalized ShortSpec with scene times. Without Claude a script still works (rule-based plan); a bare topic does not.

let schema = null;
export function shortPlanSchema() {
  schema ??= JSON.parse(fs.readFileSync(new URL("../../schemas/claude/short-plan.schema.json", import.meta.url), "utf8"));
  return schema;
}

const r4 = (x) => Math.round(x * 10000) / 10000;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const oneOf = (value, list, fallback) => (list.includes(value) ? value : fallback);
const clean = (text) => String(text ?? "").replace(/\s+/g, " ").trim();

/** Cuts to `max` characters at a word boundary (no ellipsis: labels are short by design). */
export function cutText(text, max) {
  const t = clean(text);
  if (t.length <= max) return t;
  const cut = t.slice(0, max + 1);
  const at = cut.lastIndexOf(" ");
  return (at > max * 0.5 ? cut.slice(0, at) : t.slice(0, max)).replace(/[\s,;:.-]+$/, "");
}

const LOOSE_END = /^(a|an|the|and|or|but|of|for|to|in|on|at|by|with|from|is|are|your|my|our|their|its)$/i;

/** First `words` words (at most `chars` characters), never ending on a loose word such as "for a". */
export function trimWords(text, words, chars) {
  const list = cutText(clean(text).split(" ").slice(0, words).join(" "), chars).split(" ");
  while (list.length > 2 && LOOSE_END.test(list[list.length - 1].replace(/[^\p{L}]/gu, ""))) list.pop();
  return list.join(" ").replace(/[,;:]$/, "");
}

/** Seconds a caption line needs on screen: syllable weight at about 4.2 syllables a second, plus a breath. */
export function readingSec(line) {
  const units = clean(line).split(" ").filter(Boolean).reduce((n, token) => n + wordWeight(token), 0);
  return units / 4.2 + 0.8;
}

/* ---------- normalize ---------- */

function normalizeScene(raw, index, count) {
  const template = index === 0 ? "hook" : index === count - 1 ? "outro" : oneOf(raw?.template, TEMPLATES.filter((t) => t !== "hook" && t !== "outro"), "explain");
  const character = oneOf(raw?.character, CHARACTERS, index % 2 ? "juno" : "pip");
  const other = CHARACTERS.find((c) => c !== character);
  const poses = (Array.isArray(raw?.poses) ? raw.poses : []).filter((p) => POSES.includes(p)).slice(0, 3);
  const side = (s) => ({ label: cutText(s?.label, LIMITS.sideChars), prop: oneOf(s?.prop, PROPS, "none") });
  const items = template === "list"
    ? (Array.isArray(raw?.items) ? raw.items : [])
        .map((it) => ({ icon: oneOf(it?.icon, PROPS.filter((p) => p !== "none"), "check"), label: cutText(it?.label, LIMITS.itemChars) }))
        .filter((it) => it.label)
        .slice(0, 4)
    : [];
  return {
    id: `s${index + 1}`,
    template: template === "list" && items.length < 2 ? "explain" : template,
    line: cutText(raw?.line, LIMITS.lineChars),
    hintSec: Number(raw?.seconds) || null,
    character,
    partner: template === "compare" ? (oneOf(raw?.partner, CHARACTERS, other)) : null,
    backdrop: oneOf(raw?.backdrop, BACKDROPS, "studio"),
    poses: poses.length ? poses : [template === "outro" ? "wave" : template === "hook" ? "look" : "point"],
    prop: oneOf(raw?.prop, PROPS, "none"),
    text: cutText(raw?.text, LIMITS.textChars),
    items,
    left: template === "compare" ? side(raw?.left) : null,
    right: template === "compare" ? side(raw?.right) : null,
  };
}

/**
 * Lays scenes end to end: each gets max(its reading time, Claude's hint) clamped to 2-8 s, then the whole
 * is scaled into 20-30 s (each scene still clamped). Times are on the 1/30 s grid.
 */
export function timeScenes(scenes, { fps = 30 } = {}) {
  let lens = scenes.map((s) => clamp(Math.max(readingSec(s.line), s.hintSec ?? 0), LIMITS.minSceneSec, LIMITS.maxSceneSec));
  const total = lens.reduce((a, b) => a + b, 0);
  const target = clamp(total, LIMITS.minTotalSec, LIMITS.maxTotalSec);
  if (Math.abs(total - target) > 1e-6) {
    // scale, re-clamp, then spread what clamping left over on the scenes that still have room
    lens = lens.map((l) => clamp((l * target) / total, LIMITS.minSceneSec, LIMITS.maxSceneSec));
    for (let pass = 0; pass < 4; pass += 1) {
      const diff = target - lens.reduce((a, b) => a + b, 0);
      const open = lens.map((l, i) => i).filter((i) => (diff > 0 ? lens[i] < LIMITS.maxSceneSec : lens[i] > LIMITS.minSceneSec));
      if (Math.abs(diff) < 1e-6 || open.length === 0) break;
      for (const i of open) lens[i] = clamp(lens[i] + diff / open.length, LIMITS.minSceneSec, LIMITS.maxSceneSec);
    }
  }
  let cursor = 0;
  return scenes.map((s, i) => {
    const start = Math.round(cursor * fps) / fps;
    cursor += lens[i];
    const end = Math.round(cursor * fps) / fps;
    const { hintSec, ...rest } = s;
    return { ...rest, start: r4(start), end: r4(end) };
  });
}

function normalizeCopy(raw, title) {
  const out = {};
  for (const platform of PLATFORMS) {
    const c = raw?.[platform] ?? {};
    const tags = (Array.isArray(c.hashtags) ? c.hashtags : [])
      .map((t) => `#${String(t).replace(/^#+/, "").replace(/[^\p{L}\p{N}_]/gu, "")}`)
      .filter((t) => t.length > 1);
    const caption = clean(c.caption) || title;
    out[platform] = { caption: platform === "x" ? cutText(caption, 240) : cutText(caption, 2000), hashtags: [...new Set(tags)].slice(0, 5) };
  }
  return out;
}

/** Claude's (or the rules') raw plan -> ShortSpec: enums enforced, 4-7 scenes, 20-30 s, texts cut, times laid out. */
export function normalizeShortPlan(raw, { topic = "", planner = "claude" } = {}) {
  const list = (Array.isArray(raw?.scenes) ? raw.scenes : []).filter((s) => clean(s?.line));
  if (list.length < LIMITS.minScenes) throw new Error(`The plan has ${list.length} usable scenes; at least ${LIMITS.minScenes} are needed`);
  const picked = list.length > LIMITS.maxScenes ? [...list.slice(0, LIMITS.maxScenes - 1), list[list.length - 1]] : list;
  const scenes = timeScenes(picked.map((s, i) => normalizeScene(s, i, picked.length)));
  const title = cutText(raw?.title, 60) || trimWords(scenes[0].line, 8, 60);
  const titleCard = trimWords(raw?.titleCard || title, LIMITS.titleWords, LIMITS.titleChars);
  return {
    version: 1,
    renderer: "canvas",
    planner,
    topic: clean(topic),
    title,
    titleCard,
    skillId: oneOf(raw?.skillId, SHORT_SKILLS, "clean-default"),
    music: oneOf(raw?.music, MUSIC_MOODS, raw?.skillId === "hype-reel" ? "upbeat" : "calm"),
    durationSec: scenes[scenes.length - 1].end,
    scenes,
    post: normalizeCopy(raw?.post, title),
  };
}

/* ---------- rule-based plan (no Claude): a script, one sentence per scene ---------- */

const PROP_WORDS = [
  [/money|cash|pay|price|cost|save|budget|\$/i, "coin"], [/time|minute|hour|late|clock|fast|quick/i, "clock"],
  [/idea|think|smart|brain|learn|why|how/i, "lightbulb"], [/phone|app|scroll|screen|text/i, "phone"],
  [/love|like|heart|friend|happy/i, "heart"], [/book|read|study|school/i, "book"], [/coffee|tea|drink|cup/i, "cup"],
  [/launch|start|grow|rocket|boost/i, "rocket"], [/don't|never|stop|wrong|mistake|no\b/i, "cross"], [/yes|do this|right|win|best/i, "check"],
];
const propFor = (line) => PROP_WORDS.find(([re]) => re.test(line))?.[1] ?? "star";

export function splitScript(script) {
  return clean(script)
    .split(/(?<=[.!?])\s+(?=[\p{Lu}\p{N}"'“])/u)
    .map(clean)
    .filter(Boolean);
}

/** A ShortSpec from a written script, without Claude. Short scripts are padded to four scenes by splitting lines. */
export function heuristicShortPlan(script, { topic = "" } = {}) {
  let lines = splitScript(script);
  while (lines.length > 0 && lines.length < LIMITS.minScenes) {
    const longest = lines.reduce((best, l, i) => (l.split(" ").length > lines[best].split(" ").length ? i : best), 0);
    const words = lines[longest].split(" ");
    if (words.length < 6) break;
    const half = Math.ceil(words.length / 2);
    lines.splice(longest, 1, words.slice(0, half).join(" "), words.slice(half).join(" "));
  }
  if (lines.length < LIMITS.minScenes) throw new Error(`The script needs at least ${LIMITS.minScenes} sentences (or longer ones) for a short.`);
  if (lines.length > LIMITS.maxScenes) lines = [...lines.slice(0, LIMITS.maxScenes - 1), lines.slice(LIMITS.maxScenes - 1).join(" ")];
  const backdrops = ["studio", "room", "park", "city", "studio", "room", "studio"];
  const raw = {
    title: trimWords(lines[0], 8, 60),
    titleCard: trimWords(lines[0], LIMITS.titleWords, LIMITS.titleChars),
    skillId: "clean-default",
    music: "calm",
    scenes: lines.map((line, i) => ({
      template: i === 0 ? "hook" : i === lines.length - 1 ? "outro" : "explain",
      line,
      character: i % 2 ? "juno" : "pip",
      backdrop: backdrops[i % backdrops.length],
      poses: i === 0 ? ["look", "point"] : i === lines.length - 1 ? ["wave"] : [["point", "think"], ["shrug", "point"], ["think", "cheer"]][i % 3],
      prop: i === 0 ? "question" : propFor(line),
      text: i === lines.length - 1 ? "Follow for more!" : "",
    })),
    post: Object.fromEntries(PLATFORMS.map((p) => [p, { caption: lines[0], hashtags: ["#animation", "#shorts", "#explained"] }])),
  };
  return normalizeShortPlan(raw, { topic, planner: "fallback" });
}

/* ---------- Claude ---------- */

export function shortSystem() {
  return [
    "You are the RepostAI Director for animated shorts. You write one original 20-30 second vertical cartoon that a creator can post as is on TikTok, Instagram Reels and X, and you never publish anything yourself.",
    "",
    "How the short is made: you write the script line by line and give every line one scene from a fixed library. Code draws the scenes from your choices; you never describe drawings beyond the fields given. Captions show each line, and when the creator turns narration on a narrator reads the lines aloud, so write lines that read well and sound natural spoken.",
    "",
    "Rules:",
    "- Original work only. Use only the two library characters below. Never recreate or name-check existing shows, films, games, mascots, brands or their characters, looks or catchphrases. If the topic is about one, explain it with the library characters as original stand-ins and do not claim to be the show.",
    "- 4 to 7 scenes, 20-30 seconds in total. The first scene uses template hook and opens on the most surprising claim; the last uses template outro with a short follow line.",
    "- Lines: plain spoken English unless the topic is in another language, 6-22 words, one idea each, no emoji, no hashtags. Facts must be correct and not overstated; if a claim is uncertain, say so in the line.",
    "- Vary backdrops and poses so consecutive scenes look different; alternate the two characters when it helps the story. Pick props that match the line.",
    "- titleCard: at most 7 words, the reason to keep watching, not a summary.",
    `- music: the mood of the music bed (${MUSIC_MOODS.join(", ")}); the music is original, made for RepostAI.`,
    "- Post copy: tiktok casual, instagram a little longer with a question for comments, x at most 240 characters. 3-5 relevant hashtags each, no banned or spammy tags.",
    "",
    "Characters:",
    ...CHARACTERS.map((c) => `- ${CHARACTER_NOTES[c]}`),
    "",
    "Templates:",
    ...TEMPLATES.map((t) => `- ${t}: ${TEMPLATE_NOTES[t]}`),
    "",
    `Backdrops: ${BACKDROPS.join(", ")}. Poses: ${POSES.join(", ")}. Props: ${PROPS.join(", ")}.`,
    "Unused fields: text \"\", items [], partner \"none\", left and right { label: \"\", prop: \"none\" }.",
  ].join("\n");
}

export function shortTask({ topic = "", script = "", instructions = "" } = {}) {
  const parts = [];
  if (script) parts.push(`The creator wrote this script. Keep its words and order; split it into scenes (merge or split sentences only to fit 4-7 scenes) and choose the scenes, title card and post copy.\n\nScript:\n${clean(script)}`);
  else parts.push(`Topic from the creator: ${clean(topic)}\n\nWrite the script and plan the short.`);
  if (instructions) parts.push(`Extra instructions from the creator: ${clean(instructions)}`);
  return parts.join("\n\n");
}

export function shortRequest(input) {
  return {
    system: [cachedBlock(shortSystem())],
    messages: [{ role: "user", content: [{ type: "text", text: shortTask(input) }] }],
    schema: shortPlanSchema(),
  };
}

/**
 * Plans a short. `{ topic?, script?, instructions? }`. Claude when configured; else a script goes through the rules and a
 * bare topic throws. A failed Claude call with a script falls back to the rules (note says why); with a topic it throws.
 * Returns `{ short, note, usage }`.
 */
export async function planShort({ topic = "", script = "", instructions = "", onCall } = {}) {
  if (!clean(topic) && !clean(script)) throw new Error("Give a topic or a script.");
  if (!claudeConfigured()) {
    if (!clean(script)) throw new ClaudeError("not_configured", "A topic needs Claude to write the script. Set ANTHROPIC_API_KEY, or pass a script.");
    return { short: heuristicShortPlan(script, { topic }), note: "No Claude API key: scenes chosen by rule from the script.", usage: null };
  }
  try {
    const result = await callStructured("planShort", { ...shortRequest({ topic, script, instructions }), onCall });
    return { short: normalizeShortPlan(result.data, { topic: topic || script.slice(0, 80), planner: "claude" }), note: null, usage: result.usage, model: result.model };
  } catch (error) {
    const wrapped = toClaudeError(error);
    if (!clean(script)) throw wrapped;
    console.warn(`Director planShort fell back: ${wrapped.kind} ${wrapped.detail ?? ""}`.trim());
    return { short: heuristicShortPlan(script, { topic }), note: `Claude could not plan this short (${wrapped.kind}), so scenes were chosen by rule.`, usage: null };
  }
}

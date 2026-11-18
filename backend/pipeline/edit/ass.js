/** ASS (libass) subtitles and the hook title card, built only from the EDL (SPEC §E.5). */

const SCRIPT_HEADER = [
  "[Script Info]",
  "ScriptType: v4.00+",
  "PlayResX: 1080",
  "PlayResY: 1920",
  "WrapStyle: 0",
  "ScaledBorderAndShadow: yes",
  "YCbCr Matrix: TV.709",
  "",
  "[V4+ Styles]",
  "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
];

const EVENTS_HEADER = [
  "",
  "[Events]",
  "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
];

const HOOK_MAX_WIDTH = 900;
const FRAME_WIDTH = 1080;

function hex2(n) {
  return Math.max(0, Math.min(255, Math.round(n))).toString(16).toUpperCase().padStart(2, "0");
}

/** `#RRGGBB[AA]` (AA = opacity) → `&HTTBBGGRR` (TT = transparency = 255 − AA). */
export function assColour(hex) {
  const m = String(hex).match(/^#([0-9A-Fa-f]{2})([0-9A-Fa-f]{2})([0-9A-Fa-f]{2})([0-9A-Fa-f]{2})?$/);
  if (!m) return "&H00FFFFFF";
  const alpha = m[4] ? parseInt(m[4], 16) : 255;
  return `&H${hex2(255 - alpha)}${m[3].toUpperCase()}${m[2].toUpperCase()}${m[1].toUpperCase()}`;
}

/** Inline override colour `\1c&HBBGGRR&`. */
export function assInline(hex) {
  const full = assColour(hex);
  return `&H${full.slice(4)}&`;
}

/** Seconds → `H:MM:SS.cc` (centiseconds, rounded). */
export function assTime(seconds) {
  const cs = Math.max(0, Math.round(seconds * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs % 100).padStart(2, "0")}`;
}

/** `{`, `}` removed and `\` replaced by `/` so text can never open an override block. */
export function assSafe(text) {
  return String(text ?? "").replace(/[{}]/g, "").replace(/\\/g, "/");
}

/** Estimated glyph width: characters × font size × factor × scale. Calibrated against libass renders. */
export function textWidth(chars, fontSize, { uppercase = false, bold = true, scale = 100 } = {}) {
  const factor = uppercase && bold ? 0.62 : 0.56;
  return chars * fontSize * factor * (scale / 100);
}

/**
 * Estimated width of one display line. Only the longest word can carry the active or emphasis scale
 * (one word is highlighted at a time), so the extra width is counted for that word alone.
 */
export function lineWidth(line, fontSize, { uppercase = false, bold = true, scale = 100 } = {}) {
  const words = String(line).split(" ").filter(Boolean);
  const longest = Math.max(0, ...words.map((w) => w.length));
  const extra = scale > 100 ? longest * (scale / 100 - 1) : 0;
  return textWidth(String(line).length + extra, fontSize, { uppercase, bold });
}

/** Splits words into `lineCount` lines with the most even character counts. */
function balancedLines(words, lineCount) {
  const n = words.length;
  const L = Math.min(lineCount, n);
  if (L <= 1) return [words.join(" ")];
  const len = (a, b) => words.slice(a, b).join(" ").length;
  // best[l][i] = [max, sumSquares, cut] for the first i words in l lines
  const best = Array.from({ length: L + 1 }, () => Array(n + 1).fill(null));
  best[0][0] = { max: 0, sq: 0, cut: 0 };
  for (let l = 1; l <= L; l += 1) {
    for (let i = l; i <= n; i += 1) {
      for (let j = l - 1; j < i; j += 1) {
        const prev = best[l - 1][j];
        if (!prev) continue;
        const size = len(j, i);
        const cand = { max: Math.max(prev.max, size), sq: prev.sq + size * size, cut: j };
        const cur = best[l][i];
        if (!cur || cand.max < cur.max || (cand.max === cur.max && cand.sq < cur.sq)) best[l][i] = cand;
      }
    }
  }
  const out = [];
  let i = n;
  for (let l = L; l >= 1; l -= 1) {
    const { cut } = best[l][i];
    out.unshift(words.slice(cut, i).join(" "));
    i = cut;
  }
  return out;
}

/** Splits already-cased words into at most `maxLines` lines no longer than `maxChars` where possible. */
export function splitIntoLines(words, maxChars, maxLines) {
  const joined = words.join(" ");
  if (joined.length <= maxChars || words.length === 1) return [joined];
  for (let l = 2; l <= Math.min(maxLines, words.length); l += 1) {
    const lines = balancedLines(words, l);
    if (Math.max(...lines.map((x) => x.length)) <= maxChars) return lines;
  }
  return balancedLines(words, Math.min(maxLines, words.length));
}

/**
 * Wraps text into the fewest lines (≤ `maxLines`) that fit `maxWidthPx`; when even the most lines do not
 * fit, the font size is lowered (down to 70 %). Returns `{ lines, fontSize, fits }`.
 */
export function wrapText(text, { fontSize, maxWidthPx, uppercase = false, bold = true, scale = 100, maxLines = 3 } = {}) {
  const words = String(text ?? "").split(/\s+/).filter(Boolean);
  if (words.length === 0) return { lines: [], fontSize, fits: true };
  const floor = Math.ceil(fontSize * 0.7);
  let size = fontSize;
  for (;;) {
    for (let l = 1; l <= Math.min(maxLines, words.length); l += 1) {
      const lines = balancedLines(words, l);
      const widest = Math.max(...lines.map((x) => lineWidth(x, size, { uppercase, bold, scale })));
      if (widest <= maxWidthPx) return { lines, fontSize: size, fits: true };
    }
    if (size <= floor) break;
    size = Math.max(floor, size - 2);
  }
  return { lines: balancedLines(words, Math.min(maxLines, words.length)), fontSize: floor, fits: false };
}

/** Font size that makes the widest of `lines` fit; `fits` false when even 70 % does not. */
export function fitFontSize(lines, { fontSize, maxWidthPx, uppercase = false, bold = true, scale = 100 }) {
  const widest = (size) => Math.max(0, ...lines.map((l) => lineWidth(l, size, { uppercase, bold, scale })));
  if (widest(fontSize) <= maxWidthPx) return { fontSize, fits: true };
  const floor = Math.ceil(fontSize * 0.7);
  let size = fontSize;
  while (size > floor) {
    size = Math.max(floor, size - 2);
    if (widest(size) <= maxWidthPx) return { fontSize: size, fits: true };
  }
  return { fontSize: floor, fits: false };
}

function subStyleLine(sub) {
  const s = sub.style;
  const fill = sub.effect === "fill";
  const primary = fill ? s.highlightColour : s.primaryColour;
  const secondary = s.primaryColour;
  const box = s.box;
  const outlineColour = box ? s.backColour : s.outlineColour;
  const outline = box ? Math.max(s.outlineWidth, 12) : s.outlineWidth;
  const shadow = box ? 0 : s.shadowDepth;
  return (
    `Style: Sub,${s.font},${s.fontSize},${assColour(primary)},${assColour(secondary)},${assColour(outlineColour)},${assColour(s.backColour)},` +
    `${s.bold ? -1 : 0},0,0,0,100,100,0,0,${box ? 3 : 1},${outline},${shadow},${s.alignment},${s.marginL},${s.marginR},${s.marginV},1`
  );
}

function hookStyleLine(hook) {
  const s = hook.style;
  const box = s.boxStyle === "box";
  return (
    `Style: Hook,${s.font},${s.fontSize},${assColour(s.textColour)},${assColour(s.textColour)},${assColour(s.boxColour)},&H00000000,` +
    `-1,0,0,0,100,100,0,0,${box ? 3 : 1},${box ? 26 : 5},0,8,90,90,${s.marginV},1`
  );
}

function emphasisColour(style, level) {
  const colours = style.emphasisColours;
  if (level === "strong") return colours[1] ?? colours[0];
  return colours[0];
}

function dialogue(layer, start, end, styleName, text) {
  return `Dialogue: ${layer},${assTime(start)},${assTime(end)},${styleName},,0,0,0,,${text}`;
}

/** Builds the text of one subtitle event: the cue's words with the per-word overrides. */
function cueText(cue, style, { activeIndex = null, pop = null, kf = false, fontSize = null }) {
  const words = cue.words;
  let text = fontSize ? `{\\fs${fontSize}}` : "";
  let needPrefix = false;
  if (pop) {
    text += `{\\fscx${pop.from}\\fscy${pop.from}\\t(0,${pop.ms},\\fscx100\\fscy100)}`;
  }
  let prevLine = 0;
  let prevCs = cue.start;
  words.forEach((word, k) => {
    const lineBreak = k > 0 && word.line !== prevLine;
    const sep = k === 0 ? "" : lineBreak ? "\\N" : " ";
    prevLine = word.line;
    const active = activeIndex === k;
    const emphasised = word.emphasis !== "none";
    let colour = null;
    let scale = 100;
    if (active) {
      colour = style.highlightColour;
      scale = style.activeScale;
    }
    if (emphasised) {
      colour = emphasisColour(style, word.emphasis);
      scale = Math.max(scale, style.emphasisScale);
    }
    let tags = "";
    if (kf) {
      const cs = Math.max(0, Math.round((word.end - prevCs) * 100));
      prevCs = word.end;
      tags += `\\kf${cs}`;
    }
    const override = colour !== null || scale !== 100;
    if (override) {
      if (colour !== null) tags += `\\1c${assInline(colour)}`;
      if (scale !== 100 || pop) {
        if (pop) tags += `\\fscx${Math.round((pop.from * scale) / 100)}\\fscy${Math.round((pop.from * scale) / 100)}\\t(0,${pop.ms},\\fscx${scale}\\fscy${scale})`;
        else tags += `\\fscx${scale}\\fscy${scale}`;
      }
    }
    const display = assSafe(word.text);
    if (override) {
      text += `${sep}{${tags}}${display}{\\r}`;
      needPrefix = Boolean(pop);
    } else {
      if (needPrefix && pop) {
        text += `${sep}{\\fscx${pop.from}\\fscy${pop.from}\\t(0,${pop.ms},\\fscx100\\fscy100)}`;
        needPrefix = false;
        text += `${kf ? `{${tags}}` : ""}${display}`;
      } else {
        text += `${sep}${tags ? `{${tags}}` : ""}${display}`;
      }
    }
  });
  return text;
}

function subtitleEvents(edl) {
  const sub = edl.subtitles;
  const style = sub.style;
  const events = [];
  const hookEnd = edl.hook.enabled ? edl.hook.end : 0;
  const available = FRAME_WIDTH - style.marginL - style.marginR;
  for (const cue of sub.cues) {
    const emphScale = cue.words.some((w) => w.emphasis !== "none") ? style.emphasisScale : 100;
    const activeScale = sub.effect === "karaoke" || sub.effect === "pop" ? style.activeScale : 100;
    const fit = fitFontSize(cue.lines, {
      fontSize: style.fontSize,
      maxWidthPx: available,
      uppercase: style.uppercase,
      bold: style.bold,
      scale: Math.max(emphScale, activeScale),
    });
    const fontSize = fit.fontSize < style.fontSize ? fit.fontSize : null;
    const popMs = style.popInMs;
    const popFirst = popMs > 0 ? { from: style.popInFromScale, ms: popMs } : null;
    const push = (start, end, text) => {
      let s = start;
      if (style.alignment === 5 && hookEnd > 0) {
        if (end <= hookEnd) return;
        s = Math.max(s, hookEnd);
      }
      if (Math.round(end * 100) <= Math.round(s * 100)) return;
      events.push(dialogue(1, s, end, "Sub", text));
    };
    const n = cue.words.length;
    if (sub.effect === "karaoke") {
      cue.words.forEach((word, k) => {
        const start = k === 0 ? cue.start : word.start;
        const end = k + 1 < n ? cue.words[k + 1].start : cue.end;
        push(start, end, cueText(cue, style, { activeIndex: k, effect: "karaoke", pop: k === 0 ? popFirst : null, fontSize }));
      });
    } else if (sub.effect === "pop") {
      const ms = popMs > 0 ? popMs : 100;
      cue.words.forEach((word, k) => {
        const start = k === 0 ? cue.start : word.start;
        const end = k + 1 < n ? cue.words[k + 1].start : cue.end;
        const spoken = cue.words.slice(0, k + 1);
        // the newest word pops in; earlier words are plain (their emphasis colours stay)
        const newest = spoken[k];
        const plain = cueText({ ...cue, words: spoken.slice(0, k) }, style, { effect: "pop", fontSize });
        const sep = k === 0 ? "" : newest.line !== spoken[k - 1].line ? "\\N" : " ";
        const colour = newest.emphasis !== "none" ? emphasisColour(style, newest.emphasis) : null;
        const pre = `{${colour ? `\\1c${assInline(colour)}` : ""}\\fscx${style.popInFromScale}\\fscy${style.popInFromScale}\\t(0,${ms},\\fscx${Math.max(style.activeScale, newest.emphasis !== "none" ? style.emphasisScale : 100)}\\fscy${Math.max(style.activeScale, newest.emphasis !== "none" ? style.emphasisScale : 100)})\\t(${ms},${ms + 80},\\fscx100\\fscy100)}`;
        push(start, end, `${plain}${sep}${pre}${assSafe(newest.text)}{\\r}`);
      });
    } else if (sub.effect === "fill") {
      push(cue.start, cue.end, cueText(cue, style, { effect: "fill", kf: true, pop: popFirst, fontSize }));
    } else {
      push(cue.start, cue.end, `{\\fad(80,80)}${cueText(cue, style, { effect: "line", pop: popFirst, fontSize })}`);
    }
  }
  return events;
}

function hookEvent(edl) {
  const hook = edl.hook;
  if (!hook.enabled || hook.lines.length === 0 || hook.end <= hook.start) return null;
  const s = hook.style;
  const fit = fitFontSize(hook.lines, { fontSize: s.fontSize, maxWidthPx: HOOK_MAX_WIDTH, uppercase: s.uppercase, bold: true });
  let tags;
  if (s.animation === "bounce") tags = "{\\fad(120,200)\\fscx80\\fscy80\\t(0,180,\\fscx104\\fscy104)\\t(180,260,\\fscx100\\fscy100)}";
  else if (s.animation === "slide") tags = `{\\fad(150,200)\\move(540,${Math.max(0, s.marginV - 60)},540,${s.marginV},0,220)\\an8}`;
  else tags = "{\\fad(250,250)}";
  const fs = fit.fontSize < s.fontSize ? `{\\fs${fit.fontSize}}` : "";
  const text = hook.lines.map(assSafe).join("\\N");
  return dialogue(2, hook.start, hook.end, "Hook", `${tags}${fs}${text}`);
}

/**
 * The ASS file for one EDL: lower-third subtitles on layer 1 and the hook card on layer 2.
 * Returns null when there is nothing to burn.
 */
export function buildAss(edl) {
  const sub = edl.subtitles;
  const hasSubs = sub.enabled && sub.cues.length > 0;
  const hasHook = edl.hook.enabled && edl.hook.lines.length > 0 && edl.hook.end > edl.hook.start;
  if (!hasSubs && !hasHook) return null;
  const lines = [...SCRIPT_HEADER];
  if (hasSubs) lines.push(subStyleLine(sub));
  else lines.push(subStyleLine({ ...sub, style: { ...sub.style, box: false } }));
  lines.push(hookStyleLine(edl.hook));
  lines.push(...EVENTS_HEADER);
  const hook = hookEvent(edl);
  if (hook) lines.push(hook);
  if (hasSubs) lines.push(...subtitleEvents(edl));
  return `${lines.join("\n")}\n`;
}

/** Number of Dialogue events in an ASS text (the `subtitles.burned` check needs at least one). */
export function countAssEvents(ass) {
  return (String(ass ?? "").match(/^Dialogue:/gm) ?? []).length;
}

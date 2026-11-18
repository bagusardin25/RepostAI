import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MIN_CLIP_SEC, PLATFORM_SPECS } from "../../lib/constants.js";
import { dataRoot } from "../../lib/paths.js";
import * as defaultSafeZone from "../../lib/safe-zones.js";
import { splitIntoLines, wrapText } from "./ass.js";
import { autoKeywords } from "./keywords.js";
import { endsSentence, floorToGrid, roundToGrid } from "./segments.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BUILTIN_SKILLS_DIR = path.resolve(HERE, "../../skills");

const r3 = (x) => Math.round(x * 1000) / 1000;
const r4 = (x) => Math.round(x * 10000) / 10000;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const grid = (t, fps) => r4(roundToGrid(t, fps));

// ---------------------------------------------------------------------------------------------
// Dependencies from the skill registry (runner 2B). Until its file exists the local copies are used.

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function localPresetHash(preset) {
  return crypto.createHash("sha1").update(stableStringify(preset)).digest("hex").slice(0, 12);
}

function localResolveSkillAsset(skillOrDir, relPath) {
  const dir = typeof skillOrDir === "string" ? skillOrDir : skillOrDir?.dir;
  if (!dir) throw new Error("Skill folder unknown");
  const full = path.resolve(dir, relPath);
  const root = path.resolve(dir);
  if (full !== root && !full.startsWith(root + path.sep)) throw new Error("Asset path escapes the skill folder");
  return full;
}

/** Looks a LUT up by skill id and file the way the registry would: user folder first, then built-in. */
function localLutPath(skillId, file) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(String(skillId))) return null;
  const roots = [process.env.SKILLS_DIR || path.join(dataRoot(), "skills"), BUILTIN_SKILLS_DIR];
  for (const root of roots) {
    try {
      const full = localResolveSkillAsset(path.join(root, skillId), file);
      if (fs.existsSync(full)) return full;
    } catch {
      // escapes the folder: skip
    }
  }
  return null;
}

const registry = await import("../skills/registry.js").catch(() => null);

export const defaultDeps = {
  resolveSkillAsset: registry?.resolveSkillAsset ?? localResolveSkillAsset,
  presetHash: registry?.presetHash ?? localPresetHash,
  lutPath: localLutPath,
};

// ---------------------------------------------------------------------------------------------
// Geometry

/**
 * Pixel rectangle of the 9:16 crop of one segment in the source frame (SPEC §E.3).
 * `zoom` = the segment's static tightness (1 = the largest 9:16 window).
 */
export function cropRect(edl, segment) {
  const { width: W, height: H } = edl.source;
  const z = Math.max(1, segment?.crop?.zoom ?? 1);
  let cw;
  let ch;
  if (W / H >= 9 / 16) {
    ch = H / z;
    cw = (ch * 9) / 16;
  } else {
    cw = W / z;
    ch = (cw * 16) / 9;
  }
  cw = Math.max(2, Math.floor(cw / 2) * 2);
  ch = Math.max(2, Math.floor(ch / 2) * 2);
  const evenRound = (v) => Math.round(v / 2) * 2;
  const x = clamp(evenRound((segment?.crop?.cx ?? 0.5) * W - cw / 2), 0, Math.max(0, W - cw));
  const y = clamp(evenRound((segment?.crop?.cy ?? 0.5) * H - ch / 2), 0, Math.max(0, H - ch));
  return { x, y, w: cw, h: ch };
}

function maxCropZoom(source) {
  const base = cropRect({ source }, { crop: { cx: 0.5, cy: 0.5, zoom: 1 } });
  return Math.max(1, Math.min(2, base.h / 360));
}

function fmtTime(sec) {
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, "0")}`;
}

// ---------------------------------------------------------------------------------------------
// buildEdl

function collectAnchors(analysis, segments, words, pad) {
  const anchors = [];
  for (const pause of analysis?.pauses ?? []) {
    const len = pause.end - pause.start;
    const inset = Math.min(pad, len / 2);
    anchors.push({ t: pause.start, cut: pause.start + inset });
    anchors.push({ t: pause.end, cut: pause.end - inset });
  }
  for (const seg of segments) {
    anchors.push({ t: seg.srcStart, cut: seg.srcStart });
    anchors.push({ t: seg.srcEnd, cut: seg.srcEnd });
  }
  let lastCue = null;
  for (const word of words) {
    if (word.cue !== lastCue) anchors.push({ t: word.start, cut: word.start });
    lastCue = word.cue;
  }
  return anchors;
}

function nearestAnchor(anchors, t, within) {
  let best = null;
  for (const anchor of anchors) {
    const d = Math.abs(anchor.t - t);
    if (d <= within && (!best || d < best.d)) best = { ...anchor, d };
  }
  return best;
}

const REASON_FLAG = { filler: "removeFillers", false_start: "removeFalseStarts", tangent: "removeFalseStarts", repetition: "removeRepetitions" };
const REASON_LABEL = { filler: "filler", false_start: "false start", tangent: "tangent", repetition: "repetition" };

function letter(i) {
  return String.fromCharCode(97 + i);
}

/** Applies the plan's word removals by splitting candidate segments; returns the pieces and notes. */
/**
 * True when words from..to are one or more whole sentences. Captions without punctuation cannot say, so they pass;
 * the last word of the clip counts as a sentence end.
 */
export function wholeSentences(words, from, to) {
  if (!words.some(endsSentence)) return true;
  const startsLine = from === 0 || endsSentence(words[from - 1]);
  const endsLine = to === words.length - 1 || endsSentence(words[to]);
  return startsLine && endsLine;
}

function applyRemovals({ plan, preset, words, segments, analysis, fps, notes }) {
  let pieces = segments.map((s) => ({ parent: s.id, srcStart: s.srcStart, srcEnd: s.srcEnd }));
  const removals = [...(plan?.removeWords ?? [])].sort((a, b) => a.fromWord - b.fromWord);
  if (removals.length === 0) return pieces;
  const pad = preset.pacing.keepPaddingSec;
  const anchors = collectAnchors(analysis, segments, words, pad);
  const minHalf = preset.pacing.minSegmentSec / 2;
  const twoFrames = 2 / fps - 1e-6;
  for (const removal of removals) {
    const flag = REASON_FLAG[removal.reason];
    const label = REASON_LABEL[removal.reason] ?? removal.reason;
    const count = removal.toWord - removal.fromWord + 1;
    if (!flag || !preset.pacing[flag]) {
      notes.push(`Kept a ${label} (${count} word${count === 1 ? "" : "s"}): this skill does not remove those`);
      continue;
    }
    if (!(removal.fromWord >= 0 && removal.toWord < words.length && removal.fromWord <= removal.toWord)) {
      notes.push(`Kept a ${label} (${count} word${count === 1 ? "" : "s"}): the word numbers are out of range`);
      continue;
    }
    const first = words[removal.fromWord];
    const last = words[removal.toWord];
    if (removal.reason === "tangent" && !wholeSentences(words, removal.fromWord, removal.toWord)) {
      notes.push(`Kept a ${label} at ${fmtTime(first.start)} (${count} word${count === 1 ? "" : "s"}): it is not a whole sentence, so cutting it would chop a line`);
      continue;
    }
    const rawA = removal.fromWord > 0 ? words[removal.fromWord - 1].end : first.start;
    const rawB = removal.toWord + 1 < words.length ? words[removal.toWord + 1].start : last.end;
    const a = nearestAnchor(anchors, rawA, 0.25);
    const b = nearestAnchor(anchors, rawB, 0.25);
    if (!a || !b || b.cut - a.cut <= 0) {
      notes.push(`Kept a ${label} at ${fmtTime(first.start)} (${count} word${count === 1 ? "" : "s"}): no clear pause to cut on`);
      continue;
    }
    const cutA = a.cut;
    const cutB = b.cut;
    const next = [];
    let ok = true;
    let touched = false;
    for (const piece of pieces) {
      if (cutB <= piece.srcStart + 1e-6 || cutA >= piece.srcEnd - 1e-6) {
        next.push(piece);
        continue;
      }
      touched = true;
      const left = cutA > piece.srcStart ? { ...piece, srcEnd: grid(cutA, fps) } : null;
      const right = cutB < piece.srcEnd ? { ...piece, srcStart: grid(cutB, fps) } : null;
      for (const part of [left, right]) {
        if (!part) continue;
        const len = part.srcEnd - part.srcStart;
        if (len < twoFrames) continue;
        if (len < minHalf) ok = false;
        next.push(part);
      }
    }
    if (!touched) {
      notes.push(`Kept a ${label} at ${fmtTime(first.start)} (${count} word${count === 1 ? "" : "s"}): it lies outside the kept pieces`);
      continue;
    }
    const perParent = {};
    for (const piece of next) perParent[piece.parent] = (perParent[piece.parent] ?? 0) + 1;
    if (Object.values(perParent).some((n) => n > 26)) ok = false;
    if (!ok) {
      notes.push(`Kept a ${label} at ${fmtTime(first.start)} (${count} word${count === 1 ? "" : "s"}): the pieces left would be too short`);
      continue;
    }
    pieces = next;
  }
  return pieces;
}

function assignIds(pieces) {
  const total = {};
  for (const piece of pieces) total[piece.parent] = (total[piece.parent] ?? 0) + 1;
  const seen = {};
  return pieces.map((piece) => {
    if (total[piece.parent] === 1) return { ...piece, id: piece.parent };
    const k = seen[piece.parent] ?? 0;
    seen[piece.parent] = k + 1;
    return { ...piece, id: `${piece.parent}${letter(k)}` };
  });
}

function reframeFor(preset, planReframe, parentId, source, notes, seen) {
  const rf = preset.reframe;
  const focus = rf.defaultFocus;
  const entry = (planReframe ?? []).find((r) => r.segment === parentId) ?? null;
  const maxZ = maxCropZoom(source);
  let crop;
  if (rf.mode === "center" || !entry) crop = { cx: focus.cx, cy: focus.cy, zoom: 1 };
  else crop = { cx: entry.cx, cy: entry.cy, zoom: rf.mode === "fit-blur" ? 1 : entry.zoom ?? 1 };
  if (crop.zoom > maxZ + 1e-9) {
    if (!seen.zoomClamped) notes.push(`Crop zoom limited to ${maxZ.toFixed(2)} so the picture stays sharp`);
    seen.zoomClamped = true;
    crop.zoom = maxZ;
  }
  return { entry, crop: { cx: r3(clamp(crop.cx, 0, 1)), cy: r3(clamp(crop.cy, 0, 1)), zoom: r3(Math.max(1, crop.zoom)) } };
}

function panFor(preset, entry, crop, lenSec) {
  const rf = preset.reframe;
  if (rf.mode !== "subject" || !rf.allowPan || !entry?.panTo || lenSec < 2 || rf.maxPanPerSec <= 0) return null;
  const dx = entry.panTo.cx - crop.cx;
  const dy = entry.panTo.cy - crop.cy;
  const biggest = Math.max(Math.abs(dx), Math.abs(dy));
  if (biggest < 0.005) return null;
  const factor = Math.min(1, (rf.maxPanPerSec * lenSec) / biggest);
  return { cx: r3(clamp(crop.cx + dx * factor, 0, 1)), cy: r3(clamp(crop.cy + dy * factor, 0, 1)) };
}

// Share of a word that must be heard in the video before it gets a subtitle.
const MIN_KEPT_SHARE = 0.6;

/**
 * Maps source words onto output time. A word cut by a boundary is subtitled only when most of it is kept
 * (at least 60 % and 0.06 s), so a cut never leaves a caption for a word the viewer does not hear.
 */
export function mapWords(words, segments) {
  const kept = [];
  for (const word of words) {
    let best = null;
    segments.forEach((seg, index) => {
      const a = Math.max(word.start, seg.srcStart);
      const b = Math.min(word.end, seg.srcEnd);
      const overlap = b - a;
      if (overlap <= 0) return;
      const length = word.end - word.start;
      const whole = overlap >= length - 1e-6;
      if (!whole && (overlap < 0.06 || overlap < length * MIN_KEPT_SHARE)) return;
      if (!best || overlap > best.overlap) best = { overlap, index, a, b, seg };
    });
    if (!best) continue;
    kept.push({
      i: word.i,
      text: word.text,
      start: r4(best.seg.outStart + (best.a - best.seg.srcStart)),
      end: r4(best.seg.outStart + (best.b - best.seg.srcStart)),
      seg: best.index,
    });
  }
  return kept;
}

function trimToChars(text, maxChars) {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  const cut = clean.slice(0, maxChars - 1);
  const lastSpace = cut.lastIndexOf(" ");
  const base = lastSpace > maxChars * 0.4 ? cut.slice(0, lastSpace) : cut;
  return `${base.replace(/[\s,;:.!?-]+$/, "")}…`;
}

function displayWord(text, uppercase) {
  let t = String(text ?? "").replace(/[{}]/g, "").replace(/\\/g, "/");
  t = t.replace(/^[^\p{L}\p{N}]+/u, "").replace(/[^\p{L}\p{N}?!]+$/u, "");
  return uppercase ? t.toLocaleUpperCase() : t;
}

const SENTENCE_END = /[.!?…]["')\]]*$/;

function buildCues({ kept, segments, transitionAfter, sub, planEmphasis, durationSec }) {
  const groups = [];
  let current = null;
  let previous = null;
  for (const word of kept) {
    const shown = displayWord(word.text, sub.uppercase);
    if (!shown) continue;
    const entry = { ...word, shown };
    if (current && previous) {
      const chars = current.words.reduce((n, w) => n + w.shown.length, 0) + current.words.length;
      const crossesTransition = previous.seg !== word.seg && transitionAfter.has(previous.seg);
      const startNew =
        current.words.length >= sub.maxWordsPerCue ||
        chars + shown.length > sub.maxCharsPerLine * sub.maxLines ||
        word.start - previous.end >= 0.5 ||
        crossesTransition ||
        SENTENCE_END.test(previous.text);
      if (startNew) {
        groups.push(current);
        current = null;
      }
    }
    if (!current) current = { words: [] };
    current.words.push(entry);
    previous = entry;
  }
  if (current) groups.push(current);
  // a cue that would last under 0.2 s joins its neighbour (the one before, or the one after for the first)
  const spanOf = (g) => g.words[g.words.length - 1].end - g.words[0].start;
  for (let i = 0; i < groups.length; i += 1) {
    if (groups.length < 2 || spanOf(groups[i]) >= 0.2 - 1e-6) continue;
    if (i > 0) {
      groups[i - 1].words.push(...groups[i].words);
      groups.splice(i, 1);
      i -= 1;
    } else {
      groups[1].words.unshift(...groups[0].words);
      groups.splice(0, 1);
      i -= 1;
    }
  }

  const hasPlanEmphasis = planEmphasis.size > 0;
  const cues = groups.map((group) => {
    const first = group.words[0];
    const lastWord = group.words[group.words.length - 1];
    const lines = splitIntoLines(group.words.map((w) => w.shown), sub.maxCharsPerLine, sub.maxLines);
    const counts = lines.map((l) => l.split(" ").length);
    let line = 0;
    let used = 0;
    const words = group.words.map((w) => {
      if (used >= counts[line]) {
        line += 1;
        used = 0;
      }
      used += 1;
      return { text: w.shown, start: w.start, end: w.end, line, emphasis: "none", index: w.i };
    });
    if (sub.emphasis.enabled && sub.emphasis.maxPerCue > 0) {
      let picks = [];
      if (hasPlanEmphasis) {
        picks = words
          .map((w, k) => ({ k, level: planEmphasis.get(w.index) }))
          .filter((p) => p.level)
          .sort((a, b) => (a.level === "strong" ? 0 : 1) - (b.level === "strong" ? 0 : 1) || a.k - b.k)
          .slice(0, sub.emphasis.maxPerCue);
      } else if (sub.emphasis.autoKeywords) {
        picks = autoKeywords(words.map((w) => ({ text: w.text })), sub.emphasis.maxPerCue).map((p) => ({ k: p.index, level: p.level }));
      }
      for (const pick of picks) words[pick.k].emphasis = pick.level;
    }
    return {
      start: first.start,
      end: lastWord.end,
      text: group.words.map((w) => w.text).join(" "),
      lines,
      words: words.map(({ index, ...rest }) => rest),
    };
  });
  cues.forEach((cue, i) => {
    const next = cues[i + 1];
    let end = cue.end + 0.2;
    if (next) end = Math.min(end, next.start - 0.02);
    const wanted = cue.start + 0.4;
    end = Math.max(end, next ? Math.min(wanted, next.start - 0.02) : Math.min(wanted, durationSec));
    cue.end = r4(Math.max(end, cue.words[cue.words.length - 1].end));
    if (next && cue.end > next.start) cue.end = r4(next.start);
  });
  return cues;
}

function planZooms({ plan, preset, kept, outSegments, durationSec, fps, source, cropFor, notes }) {
  const z = preset.zoom;
  if (!z.enabled) return [];
  const focusFor = (t) => {
    if (preset.reframe.mode !== "fit-blur") return { cx: 0.5, cy: 0.42 };
    const seg = outSegments.find((s) => t >= s.outStart - 1e-6 && t < s.outEnd) ?? outSegments[outSegments.length - 1];
    const crop = cropFor(seg);
    const hFit = (1080 * source.height) / source.width;
    const y0 = (1920 - hFit) / 2;
    return { cx: r3(crop.cx), cy: r3((y0 + crop.cy * hFit) / 1920) };
  };
  const styleFor = (planned, k) => {
    if (z.style !== "mixed") return z.style;
    return planned ?? (k % 2 === 0 ? "punch" : "push");
  };
  const candidates = [];
  for (const item of plan?.zooms ?? []) {
    const inside = kept.filter((w) => w.i >= item.fromWord && w.i <= item.toWord);
    if (inside.length === 0) {
      notes.push("A planned zoom was dropped: its words are not in the edit");
      continue;
    }
    const start = inside[0].start;
    const end = Math.min(inside[inside.length - 1].end + 0.2, start + 6);
    candidates.push({ start, end, scale: clamp(item.scale ?? z.scale, 1, z.maxScale), style: styleFor(item.style, candidates.length) });
  }
  if (candidates.length === 0 && z.autoEverySec > 0) {
    const boundaries = outSegments.map((s) => s.outEnd);
    let k = 1;
    for (let at = z.autoEverySec; at < durationSec - 0.5; at += z.autoEverySec) {
      const word = kept.find((w) => w.start >= at);
      if (!word) break;
      const nextBoundary = boundaries.find((b) => b > word.start + 1e-6) ?? durationSec;
      const end = Math.min(word.start + 2.0, nextBoundary - 0.2, durationSec - 0.1);
      if (end - word.start < 0.3) continue;
      candidates.push({ start: word.start, end, scale: z.scale, style: styleFor(null, k - 1) });
      k += 1;
    }
  }
  candidates.sort((a, b) => a.start - b.start);
  const out = [];
  for (const c of candidates) {
    const prev = out[out.length - 1];
    if (prev && c.start - prev.end < z.minGapSec) {
      notes.push("A zoom was dropped: too close to the one before");
      continue;
    }
    out.push({
      start: grid(c.start, fps),
      end: grid(c.end, fps),
      scale: r3(c.scale),
      style: c.style,
      ease: r3(z.punchEaseSec),
      focus: focusFor(c.start),
    });
  }
  return out;
}

/**
 * Plan + preset + analysis → EDL (SPEC §D.3). Pure: the same input gives the same EDL.
 * `deps` carries the skill registry helpers (`resolveSkillAsset`, `presetHash`) so tests need no registry.
 */
export function buildEdl(input, deps = defaultDeps) {
  const d = { ...defaultDeps, ...(deps ?? {}) };
  const {
    clipId = null, platform, planner, window, plan = null, preset, skill, words = [], segments, analysis = {},
    source, hookText = "", safeZone = defaultSafeZone,
  } = input;
  const notes = [];
  const fps = preset.output.fps;
  const output = {
    width: 1080,
    height: 1920,
    fps,
    crf: preset.output.crf,
    x264Preset: preset.output.x264Preset,
    audioBitrateK: preset.output.audioBitrateK,
  };
  const reframe = { mode: preset.reframe.mode, blurSigma: preset.reframe.blurSigma };
  const srcInfo = { width: source.width, height: source.height, fps: source.fps, durationSec: source.durationSec, hasAudio: Boolean(source.hasAudio) };

  // 2. word removals → pieces
  const pieces = assignIds(applyRemovals({ plan, preset, words, segments, analysis, fps, notes }));

  // 3. reframe, 4. output times
  const seen = {};
  let cursor = 0;
  const edlSegments = pieces.map((piece) => {
    const { entry, crop } = reframeFor(preset, plan?.reframe, piece.parent, srcInfo, notes, seen);
    const len = r4(piece.srcEnd - piece.srcStart);
    const outStart = r4(cursor);
    cursor = r4(cursor + len);
    return {
      id: piece.id,
      srcStart: r4(piece.srcStart),
      srcEnd: r4(piece.srcEnd),
      outStart,
      outEnd: cursor,
      crop,
      panTo: panFor(preset, entry, crop, len),
    };
  });
  const durationSec = cursor;

  // 5. words in output time
  const kept = mapWords(words, edlSegments);
  const keptByIndex = new Map(kept.map((w) => [w.i, w]));

  // 7. transitions (before cues, which break at them)
  const tr = preset.transitions;
  const plannedTransitions = new Map((plan?.transitions ?? []).map((t) => [t.afterSegment, t.type]));
  const transitions = [];
  const transitionAfter = new Set();
  edlSegments.forEach((seg, index) => {
    const next = edlSegments[index + 1];
    if (!next) return;
    const parent = pieces[index].parent;
    if (pieces[index + 1].parent === parent) return; // made by a word removal: always a cut
    const wanted = plannedTransitions.get(parent);
    const type = wanted && tr.allowed.includes(wanted) ? wanted : tr.default;
    if (wanted && !tr.allowed.includes(wanted)) notes.push(`Transition "${wanted}" after ${parent} is not allowed by this skill; used "${tr.default}"`);
    if (type === "cut") return;
    transitions.push({ afterSegment: seg.id, at: seg.outEnd, type, durationSec: r3(tr.durationSec) });
    transitionAfter.add(index);
  });
  const intro = tr.intro === "fade" ? { type: "fade", durationSec: r3(tr.fadeSec) } : { type: "none", durationSec: 0 };
  const outro = tr.outro === "fade" ? { type: "fade", durationSec: r3(tr.fadeSec) } : { type: "none", durationSec: 0 };

  // 6. zooms
  const cropFor = (seg) => seg.crop;
  const zooms = planZooms({ plan, preset, kept, outSegments: edlSegments, durationSec, fps, source: srcInfo, cropFor, notes });

  // 8. subtitles
  const sp = preset.subtitles;
  const margins = safeZone.subtitleMargins(platform, sp.position);
  const subStyle = {
    font: sp.font,
    bold: sp.bold,
    fontSize: sp.fontSize,
    uppercase: sp.uppercase,
    primaryColour: sp.primaryColour,
    highlightColour: sp.highlightColour,
    outlineColour: sp.outlineColour,
    outlineWidth: sp.outlineWidth,
    shadowDepth: sp.shadowDepth,
    backColour: sp.backColour,
    box: sp.box,
    alignment: margins.alignment,
    marginL: margins.marginL,
    marginR: margins.marginR,
    marginV: margins.marginV,
    popInMs: sp.popInMs,
    popInFromScale: sp.popInFromScale,
    activeScale: sp.activeScale,
    emphasisColours: [...sp.emphasis.colours],
    emphasisScale: sp.emphasis.scale,
  };
  const planEmphasis = new Map((plan?.emphasis ?? []).map((e) => [e.word, e.level]));
  const cues = sp.enabled
    ? buildCues({ kept, segments: edlSegments, transitionAfter, sub: sp, planEmphasis, durationSec })
    : [];
  const subtitles = { enabled: sp.enabled, effect: sp.effect, style: subStyle, cues };

  // 9. hook
  const hp = preset.hook;
  let hookString = String(plan?.titleCard || hookText || "").trim();
  if (hp.uppercase) hookString = hookString.toLocaleUpperCase();
  hookString = trimToChars(hookString, hp.maxChars);
  const hookOn = hp.enabled && hp.style !== "none" && hookString.length > 0;
  const hookLines = hookOn
    ? wrapText(hookString, { fontSize: hp.fontSize, maxWidthPx: 900, uppercase: hp.uppercase, bold: true, maxLines: 3 }).lines
    : [];
  const hook = {
    enabled: hookOn,
    text: hookOn ? hookString : "",
    lines: hookLines,
    start: 0,
    end: hookOn ? r4(Math.min(hp.durationSec, durationSec)) : 0,
    style: {
      boxStyle: hp.style === "plain" ? "plain" : "box",
      font: hp.font,
      fontSize: hp.fontSize,
      uppercase: hp.uppercase,
      textColour: hp.textColour,
      boxColour: hp.boxColour,
      animation: hp.animation,
      marginV: safeZone.hookMarginV(platform),
    },
  };

  // 10. grade
  const g = preset.grade;
  const gradePreset = plan?.gradePreset && g.allowedPresets.includes(plan.gradePreset) ? plan.gradePreset : g.preset;
  let lut = null;
  if (g.lut) {
    try {
      lut = { skillId: skill.id, file: g.lut, path: d.resolveSkillAsset(skill, g.lut), strength: g.lutStrength };
    } catch (error) {
      notes.push(`The colour look ${g.lut} could not be found (${error.message}); it was skipped`);
    }
  }
  const grade = { preset: gradePreset, lut, vignette: g.vignette, grain: g.grain, sharpen: g.sharpen };

  // 11. audio
  const a = preset.audio;
  const sfx = [];
  if (a.sfx.enabled) {
    const cands = [];
    for (const item of plan?.sfx ?? []) {
      const word = keptByIndex.get(item.atWord);
      if (!word) continue;
      if (!a.sfx.allowed.includes(item.sound)) {
        notes.push(`Sound ${item.sound} is not allowed by this skill and was dropped`);
        continue;
      }
      cands.push({ id: item.sound, at: word.start, origin: "plan", rank: 0 });
    }
    if (hookOn && a.sfx.onHook) cands.push({ id: a.sfx.onHook, at: 0, origin: "hook", rank: 1 });
    if (a.sfx.onTransition) {
      for (const t of transitions) cands.push({ id: a.sfx.onTransition, at: Math.max(0, t.at - 0.15), origin: "transition", rank: 2 });
    }
    if (a.sfx.onZoom) {
      for (const zm of zooms) if (zm.style === "punch") cands.push({ id: a.sfx.onZoom, at: zm.start, origin: "zoom", rank: 3 });
    }
    const accepted = [];
    for (const rank of [0, 1, 2, 3]) {
      for (const cand of cands.filter((c) => c.rank === rank).sort((x, y) => x.at - y.at)) {
        if (accepted.length >= a.sfx.maxPerClip) break;
        if (accepted.some((o) => Math.abs(o.at - cand.at) < 0.8)) continue;
        accepted.push(cand);
      }
    }
    accepted.sort((x, y) => x.at - y.at);
    for (const item of accepted) sfx.push({ id: item.id, at: r3(item.at), gainDb: a.sfx.gainDb, origin: item.origin });
  }
  const music = a.music.enabled
    ? { id: a.music.sound, gainDb: a.music.gainDb, duckDb: a.music.duckDb, fadeInSec: a.music.fadeInSec, fadeOutSec: a.music.fadeOutSec }
    : null;
  const audio = {
    loudness: { i: a.loudnessLufs, tp: a.truePeakDb, lra: a.lra },
    highpassHz: a.highpassHz,
    compressor: a.compressor,
    denoise: a.denoise,
    sfx,
    music,
  };

  return {
    schemaVersion: 1,
    clipId,
    platform,
    planner,
    skill: { id: skill.id, name: skill.name, version: skill.version, source: skill.source, presetHash: d.presetHash(preset) },
    source: srcInfo,
    window: { startSec: window.startSec, endSec: window.endSec },
    output,
    reframe,
    segments: edlSegments,
    zooms,
    transitions,
    intro,
    outro,
    subtitles,
    hook,
    grade,
    audio,
    plan,
    durationSec,
    notes,
  };
}

// ---------------------------------------------------------------------------------------------
// validateEdl

/**
 * Clamps an EDL to what can be rendered and records a note for each change (SPEC §D.5).
 * Returns a deep copy; validating its own output changes nothing.
 * `errors` non-empty means the clip cannot be rendered.
 */
export function validateEdl(input, { sourceDurationSec = null, platform = null } = {}, deps = defaultDeps) {
  const d = { ...defaultDeps, ...(deps ?? {}) };
  const edl = structuredClone(input);
  const notes = [];
  const errors = [];
  const fps = edl.output.fps;
  const frame = 1 / fps;
  const maxDuration = PLATFORM_SPECS[platform ?? edl.platform]?.maxDuration ?? Infinity;
  const srcLimit = sourceDurationSec ?? edl.source.durationSec ?? Infinity;

  // 1. window and segments
  const w = edl.window;
  const startBefore = w.startSec;
  const endBefore = w.endSec;
  w.startSec = r4(clamp(w.startSec, 0, srcLimit));
  w.endSec = r4(clamp(w.endSec, w.startSec, srcLimit));
  if (w.startSec !== startBefore || w.endSec !== endBefore) notes.push("The window was moved inside the source video");

  let snapped = 0;
  for (const seg of edl.segments) {
    const a = grid(seg.srcStart, fps);
    const b = grid(seg.srcEnd, fps);
    if (Math.abs(a - seg.srcStart) > 1e-3 || Math.abs(b - seg.srcEnd) > 1e-3) snapped += 1;
    seg.srcStart = a;
    seg.srcEnd = b;
  }
  if (snapped > 0) notes.push(`Snapped ${snapped} segment time${snapped === 1 ? "" : "s"} to the frame grid`);

  const ordered = [...edl.segments].sort((x, y) => x.srcStart - y.srcStart);
  const kept = [];
  let changed = ordered.some((seg, i) => seg !== edl.segments[i]);
  if (changed) notes.push("Segments were put in order");
  for (const seg of ordered) {
    const origStart = seg.srcStart;
    const origEnd = seg.srcEnd;
    seg.srcStart = Math.max(seg.srcStart, w.startSec);
    seg.srcEnd = Math.min(seg.srcEnd, w.endSec);
    const prev = kept[kept.length - 1];
    if (prev && seg.srcStart < prev.srcEnd) seg.srcStart = prev.srcEnd;
    seg.srcStart = r4(seg.srcStart);
    seg.srcEnd = r4(seg.srcEnd);
    if (seg.srcEnd - seg.srcStart < 2 * frame - 1e-6) {
      notes.push(`Segment ${seg.id} was dropped: shorter than 2 frames`);
      continue;
    }
    if (seg.srcStart !== origStart || seg.srcEnd !== origEnd) notes.push(`Segment ${seg.id} was trimmed to fit the window`);
    kept.push(seg);
  }
  edl.segments = kept;
  if (edl.segments.length === 0) {
    errors.push("Empty edit");
    return { edl, notes, errors };
  }

  const recompute = () => {
    let cursor = 0;
    for (const seg of edl.segments) {
      seg.outStart = r4(cursor);
      cursor = r4(cursor + r4(seg.srcEnd - seg.srcStart));
      seg.outEnd = cursor;
    }
    edl.durationSec = cursor;
  };
  recompute();

  // 3. platform maximum
  if (edl.durationSec > maxDuration + 1e-6) {
    notes.push(`The edit was shortened to the ${maxDuration} s limit`);
    while (edl.segments.length > 1 && edl.segments[edl.segments.length - 1].outStart >= maxDuration - 2 * frame) edl.segments.pop();
    const last = edl.segments[edl.segments.length - 1];
    const allowed = maxDuration - last.outStart;
    if (last.outEnd > maxDuration + 1e-6) last.srcEnd = r4(floorToGrid(last.srcStart + allowed, fps));
    recompute();
  }
  // 4. minimum
  if (edl.durationSec < MIN_CLIP_SEC) notes.push(`The edit is ${edl.durationSec.toFixed(1)} s, shorter than the ${MIN_CLIP_SEC} s minimum`);
  const dur = edl.durationSec;

  // 10. crops
  for (const seg of edl.segments) {
    const c = seg.crop;
    c.cx = r3(clamp(c.cx, 0, 1));
    c.cy = r3(clamp(c.cy, 0, 1));
    c.zoom = r3(clamp(c.zoom, 1, 2));
    if (seg.panTo) seg.panTo = { cx: r3(clamp(seg.panTo.cx, 0, 1)), cy: r3(clamp(seg.panTo.cy, 0, 1)) };
  }

  // 5. zooms
  const zooms = [];
  for (const zoom of [...edl.zooms].sort((a, b) => a.start - b.start)) {
    const start = grid(clamp(zoom.start, 0, dur), fps);
    const end = grid(clamp(zoom.end, 0, dur), fps);
    if (end - start < 2 * frame - 1e-6) {
      notes.push("A zoom was dropped: shorter than 2 frames");
      continue;
    }
    const prev = zooms[zooms.length - 1];
    if (prev && start < prev.end - 1e-6) {
      notes.push("A zoom was dropped: it overlapped the one before");
      continue;
    }
    zooms.push({ ...zoom, start, end, scale: r3(clamp(zoom.scale, 1, 1.6)), focus: { cx: r3(clamp(zoom.focus.cx, 0, 1)), cy: r3(clamp(zoom.focus.cy, 0, 1)) } });
  }
  edl.zooms = zooms;

  // 6. transitions
  const trs = [];
  const used = new Set();
  for (const t of edl.transitions) {
    const index = edl.segments.findIndex((s) => s.id === t.afterSegment);
    if (t.type === "cut") continue;
    if (index < 0 || index >= edl.segments.length - 1 || used.has(index)) {
      notes.push(`A ${t.type} transition after ${t.afterSegment} was dropped: no such boundary`);
      continue;
    }
    used.add(index);
    const left = edl.segments[index];
    const right = edl.segments[index + 1];
    const shorter = Math.min(left.outEnd - left.outStart, right.outEnd - right.outStart);
    const limit = Math.min(0.6, shorter / 2);
    const durationSec = r3(Math.min(t.durationSec, limit));
    if (durationSec < t.durationSec - 1e-6) notes.push(`A ${t.type} transition was shortened to fit its neighbours`);
    trs.push({ afterSegment: left.id, at: left.outEnd, type: t.type, durationSec });
  }
  edl.transitions = trs.sort((a, b) => a.at - b.at);

  // 7. cues
  const cues = [];
  for (const cue of [...edl.subtitles.cues].sort((a, b) => a.start - b.start)) {
    let start = grid(clamp(cue.start, 0, dur), fps);
    let end = grid(clamp(cue.end, 0, dur), fps);
    if (end <= start) {
      notes.push("A subtitle was dropped: it falls outside the edit");
      continue;
    }
    const words = cue.words.map((word) => ({ ...word }));
    const prev = cues[cues.length - 1];
    if (end - start < 0.2 - 1e-6 && prev) {
      prev.text = `${prev.text} ${cue.text}`;
      const lastLine = prev.lines.length - 1;
      prev.lines[lastLine] = `${prev.lines[lastLine]} ${cue.lines.join(" ")}`;
      for (const word of words) prev.words.push({ ...word, line: lastLine });
      prev.end = Math.max(prev.end, end);
      notes.push("A very short subtitle was merged into the one before");
      continue;
    }
    if (prev && start < prev.end) prev.end = Math.max(prev.start + frame, start);
    cues.push({ ...cue, start, end, words });
  }
  for (const cue of cues) {
    for (const word of cue.words) {
      word.start = grid(clamp(word.start, cue.start, cue.end - frame), fps);
      word.end = grid(clamp(word.end, word.start + frame, cue.end), fps);
    }
    cue.start = r4(cue.start);
    cue.end = r4(cue.end);
  }
  edl.subtitles.cues = cues;

  // 8. hook
  const hook = edl.hook;
  if (hook.enabled) {
    hook.start = grid(clamp(hook.start, 0, dur), fps);
    hook.end = grid(clamp(hook.end, 0, dur), fps);
    if (dur < 1 || hook.end <= hook.start) {
      hook.enabled = false;
      hook.lines = [];
      hook.text = "";
      hook.end = hook.start;
      notes.push("The title card was turned off: the clip is too short");
    }
  }

  // 9. sfx
  const sfx = [];
  for (const item of [...edl.audio.sfx].sort((a, b) => a.at - b.at)) {
    if (item.at < 0 || item.at > dur - 0.05) {
      notes.push(`Sound ${item.id} was dropped: it falls outside the edit`);
      continue;
    }
    sfx.push({ ...item, at: r3(item.at) });
  }
  edl.audio.sfx = sfx;

  // 11. LUT
  const lut = edl.grade.lut;
  if (lut && !(lut.path && fs.existsSync(lut.path))) {
    const found = d.lutPath ? d.lutPath(lut.skillId, lut.file) : null;
    if (found) lut.path = found;
    else {
      edl.grade.lut = null;
      notes.push("The colour look file is missing, so the clip uses the plain grade");
    }
  }

  return { edl, notes, errors };
}

// ---------------------------------------------------------------------------------------------
// Summaries and mapping

/** The summary shown on a clip card (SPEC §H.3 EditSummary). */
export function summarizeEdl(edl) {
  const windowSec = r3(Math.max(0, edl.window.endSec - edl.window.startSec));
  const transitions = {};
  for (const t of edl.transitions) transitions[t.type] = (transitions[t.type] ?? 0) + 1;
  const planned = (edl.plan?.removeWords ?? []).reduce((n, r) => n + (r.toWord - r.fromWord + 1), 0);
  let refused = 0;
  for (const note of edl.notes ?? []) {
    const m = note.match(/^Kept a [a-z ]+(?: at [0-9:.]+)? \((\d+) words?\)/);
    if (m) refused += Number(m[1]);
  }
  let emphasisWords = 0;
  for (const cue of edl.subtitles.cues) for (const word of cue.words) if (word.emphasis !== "none") emphasisWords += 1;
  return {
    durationSec: edl.durationSec,
    windowSec,
    removedSec: r3(Math.max(0, windowSec - edl.durationSec)),
    cuts: Math.max(0, edl.segments.length - 1),
    wordsRemoved: Math.max(0, planned - refused),
    reframeMode: edl.reframe.mode,
    zooms: edl.zooms.length,
    transitions,
    subtitleEffect: edl.subtitles.enabled ? edl.subtitles.effect : null,
    emphasisWords,
    hook: edl.hook.enabled === true,
    grade: edl.grade.preset,
    lut: Boolean(edl.grade.lut),
    sfx: edl.audio.sfx.length,
    music: edl.audio.music ? edl.audio.music.id : null,
    loudnessLufs: edl.audio.loudness.i,
    notes: [...(edl.notes ?? [])],
  };
}

/** Output seconds of a source time, or null when that moment was cut. */
export function mapSourceToOutput(edl, srcSec) {
  const segs = edl.segments;
  for (let i = 0; i < segs.length; i += 1) {
    const seg = segs[i];
    const lastOne = i === segs.length - 1;
    if (srcSec >= seg.srcStart - 1e-9 && (srcSec < seg.srcEnd - 1e-9 || (lastOne && srcSec <= seg.srcEnd + 1e-9))) {
      return r4(seg.outStart + (srcSec - seg.srcStart));
    }
  }
  return null;
}


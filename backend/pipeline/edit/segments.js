import { PLATFORM_SPECS } from "../../lib/constants.js";

/** Snaps to the 1/fps grid. A tiny epsilon keeps values already on the grid from stepping a frame. */
export function floorToGrid(t, fps) {
  return Math.floor(t * fps + 1e-6) / fps;
}
export function ceilToGrid(t, fps) {
  return Math.ceil(t * fps - 1e-6) / fps;
}
export function roundToGrid(t, fps) {
  return Math.round(t * fps) / fps;
}

function r4(x) {
  return Math.round(x * 10000) / 10000;
}

/** `r4`-rounded grid time, so sums of grid times stay stable in JSON. */
export function gridTime(t, fps, mode = "round") {
  const f = mode === "floor" ? floorToGrid : mode === "ceil" ? ceilToGrid : roundToGrid;
  return r4(f(t, fps));
}

const SENTENCE_END = /[.!?…]["')\]]*$/;

export function endsSentence(word) {
  return SENTENCE_END.test(String(word?.text ?? ""));
}

// How far a window edge may move to reach a sentence edge, and how much of the planned speech must stay.
const SNAP_BACK_END_SEC = 4;
const SNAP_FORWARD_END_SEC = 2.5;
const SNAP_FORWARD_START_SEC = 3;
const SNAP_BACK_START_SEC = 1.5;
const SNAP_KEEP_SHARE = 0.6;

/**
 * Moves the first and last word of a window onto sentence edges, so a clip never opens on the tail of the
 * previous sentence ("…trend. What OpenAI…") or closes on the first words of the next one ("…territory. I'll give
 * you"). Dropping the stray words wins over adding words the plan did not choose; the clip only grows when no
 * sentence edge lies inside it within reach. Captions without punctuation are left as they are.
 * @returns {{ firstIdx: number, lastIdx: number }}
 */
export function snapToSentences(list, firstIdx, lastIdx, { maxDuration = Infinity } = {}) {
  if (!list.some(endsSentence)) return { firstIdx, lastIdx };
  const startsSentence = (i) => i === 0 || endsSentence(list[i - 1]);
  const span = list[lastIdx].end - list[firstIdx].start;
  const minKeep = span * SNAP_KEEP_SHARE;

  let first = firstIdx;
  if (!startsSentence(firstIdx)) {
    const options = [];
    for (let j = firstIdx + 1; j <= lastIdx; j += 1) {
      const moved = list[j].start - list[firstIdx].start;
      if (moved > SNAP_FORWARD_START_SEC) break;
      if (startsSentence(j) && list[lastIdx].end - list[j].start >= minKeep) {
        options.push({ j, cost: moved, shorter: true });
        break;
      }
    }
    for (let j = firstIdx - 1; j >= 0; j -= 1) {
      const moved = list[firstIdx].start - list[j].start;
      if (moved > SNAP_BACK_START_SEC) break;
      if (startsSentence(j) && list[lastIdx].end - list[j].start <= maxDuration) {
        options.push({ j, cost: moved, shorter: false });
        break;
      }
    }
    const best = pickEdge(options);
    if (best) first = best.j;
  }

  let last = lastIdx;
  if (!endsSentence(list[lastIdx])) {
    const options = [];
    for (let j = lastIdx - 1; j >= first; j -= 1) {
      const moved = list[lastIdx].end - list[j].end;
      if (moved > SNAP_BACK_END_SEC) break;
      if (endsSentence(list[j]) && list[j].end - list[first].start >= minKeep) {
        options.push({ j, cost: moved, shorter: true });
        break;
      }
    }
    for (let j = lastIdx + 1; j < list.length; j += 1) {
      const moved = list[j].end - list[lastIdx].end;
      if (moved > SNAP_FORWARD_END_SEC) break;
      if (endsSentence(list[j]) && list[j].end - list[first].start <= maxDuration) {
        options.push({ j, cost: moved, shorter: false });
        break;
      }
    }
    const best = pickEdge(options);
    if (best) last = best.j;
  }
  return { firstIdx: first, lastIdx: last };
}

function pickEdge(options) {
  return [...options].sort((a, b) => Number(b.shorter) - Number(a.shorter) || a.cost - b.cost)[0] ?? null;
}

/**
 * Tightens the planned window onto the speech: starts just before the first word, ends just after the last,
 * both on sentence edges when the captions have punctuation, never longer than the platform allows (SPEC §D.2).
 * @returns {{ startSec: number, endSec: number, words: object[] }} `words` = the words of `words` inside the window
 */
export function refineWindow(w, words, analysis, p, { platform, fps, sourceDurationSec } = {}) {
  const pad = p?.pacing?.keepPaddingSec ?? 0.1;
  const maxDuration = PLATFORM_SPECS[platform]?.maxDuration ?? Infinity;
  const srcEnd = sourceDurationSec ?? Infinity;
  const list = words ?? [];

  const firstIdx = list.findIndex((word) => word.start >= w.startSec - 0.3);
  let lastIdx = -1;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i].end <= w.endSec + 0.6) {
      lastIdx = i;
      break;
    }
  }
  if (firstIdx < 0 || lastIdx < firstIdx) {
    return { startSec: snapStart(w.startSec, fps), endSec: Math.min(srcEnd, snapEnd(w.endSec, fps)), words: [] };
  }

  const startFor = (idx) => {
    const prevEnd = idx > 0 ? list[idx - 1].end : 0;
    return Math.max(0, prevEnd, list[idx].start - pad);
  };
  const endFor = (idx) => {
    const nextStart = idx + 1 < list.length ? list[idx + 1].start - 0.02 : Infinity;
    return Math.min(srcEnd, nextStart, list[idx].end + pad);
  };

  const snapped = snapToSentences(list, firstIdx, lastIdx, { maxDuration });
  const first = snapped.firstIdx;
  const start = startFor(first);
  let last = snapped.lastIdx;
  let end = endFor(last);

  if (end - start > maxDuration) {
    let cut = last;
    while (cut > first && endFor(cut) - start > maxDuration) cut -= 1;
    // prefer a sentence end inside the last 25 % of the window
    const limit = endFor(cut);
    const from = start + (limit - start) * 0.75;
    for (let i = cut; i > first && endFor(i) >= from; i -= 1) {
      if (SENTENCE_END.test(list[i].text)) {
        cut = i;
        break;
      }
    }
    last = cut;
    end = endFor(last);
  }

  const startSec = snapStart(start, fps);
  let endSec = snapEnd(end, fps);
  if (endSec - startSec > maxDuration) endSec = floorToGrid(startSec + maxDuration, fps);
  endSec = Math.min(endSec, srcEnd);
  return { startSec, endSec, words: list.slice(first, last + 1) };
}

function snapStart(t, fps) {
  return gridTime(Math.max(0, t), fps, "floor");
}
function snapEnd(t, fps) {
  return gridTime(t, fps, "ceil");
}

// A jump cut inside a sentence breaks the line, so there it needs real dead air; and a cut that saves less than
// a quarter second shows a jump in the picture for no gain.
const MID_SENTENCE_MIN_SILENCE_SEC = 1.0;
const MIN_CUT_GAIN_SEC = 0.25;

/**
 * True when a silence sits between two sentences: the last word before its middle ends a sentence. Captions
 * without punctuation (or no words) cannot say, so every silence counts as a boundary there.
 */
export function silenceBetweenSentences(silence, words = []) {
  if (!words.length || !words.some(endsSentence)) return true;
  const mid = (silence.start + silence.end) / 2;
  let before = null;
  for (const word of words) {
    if ((word.start + word.end) / 2 < mid) before = word;
    else break;
  }
  return before === null || endsSentence(before);
}

/**
 * Splits the window at dead air: every silence of at least `minSilenceSec` between sentences, or of at least
 * 1 s inside one, loses its middle (a little padding stays on both sides); a cut that would save under 0.25 s is
 * skipped. Pieces shorter than `minSegmentSec` merge back by undoing the shorter adjacent cut.
 * `words` (source times, in order) tell sentence edges apart; without them every silence counts as one.
 * @returns {{ id: string, srcStart: number, srcEnd: number }[]}
 */
export function candidateSegments({ window, silences = [], preset, fps, words = [] }) {
  const pacing = preset?.pacing ?? {};
  const start = gridTime(window.startSec, fps);
  const end = gridTime(window.endSec, fps);
  if (!pacing.jumpCuts) return [{ id: "s1", srcStart: start, srcEnd: end }];

  const pad = pacing.keepPaddingSec ?? 0.1;
  const minSilence = pacing.minSilenceSec ?? 0.6;
  const minSegment = pacing.minSegmentSec ?? 1;
  const twoFrames = 2 / fps;

  const cuts = [];
  let first = start;
  let last = end;
  for (const silence of [...silences].sort((a, b) => a.start - b.start)) {
    if (silence.end - silence.start < minSilence) continue;
    if (silence.end <= start || silence.start >= end) continue;
    const a = gridTime(Math.max(silence.start, start) + pad, fps);
    const b = gridTime(Math.min(silence.end, end) - pad, fps);
    if (b - a < twoFrames - 1e-6) continue;
    if (silence.start <= start + 1e-6) {
      first = Math.max(first, b);
      continue;
    }
    if (silence.end >= end - 1e-6) {
      last = Math.min(last, a);
      continue;
    }
    if (b - a < MIN_CUT_GAIN_SEC - 1e-6) continue;
    if (silence.end - silence.start < MID_SENTENCE_MIN_SILENCE_SEC && !silenceBetweenSentences(silence, words)) continue;
    const prev = cuts[cuts.length - 1];
    if (prev && a < prev.b) continue;
    cuts.push({ a, b });
  }

  // pieces between the cuts
  let pieces = [];
  let cursor = first;
  for (const cut of cuts) {
    pieces.push({ s: cursor, e: cut.a });
    cursor = cut.b;
  }
  pieces.push({ s: cursor, e: last });
  pieces = pieces.filter((p) => p.e - p.s > 1e-6);
  if (pieces.length === 0) pieces.push({ s: start, e: end });
  // cut i sits between pieces[i] and pieces[i+1]
  let gaps = cuts.map((cut) => cut.b - cut.a);

  const mergeAt = (i) => {
    // undo the cut between piece i and i+1
    pieces.splice(i, 2, { s: pieces[i].s, e: pieces[i + 1].e });
    gaps.splice(i, 1);
  };
  for (;;) {
    if (pieces.length === 1) break;
    const short = pieces.findIndex((p) => p.e - p.s < minSegment - 1e-6);
    if (short < 0) break;
    const left = short > 0 ? gaps[short - 1] : Infinity;
    const right = short < gaps.length ? gaps[short] : Infinity;
    mergeAt(left <= right ? short - 1 : short);
  }
  while (pieces.length > 200) {
    let smallest = 0;
    gaps.forEach((g, i) => {
      if (g < gaps[smallest]) smallest = i;
    });
    mergeAt(smallest);
  }
  return pieces.map((p, i) => ({ id: `s${i + 1}`, srcStart: r4(p.s), srcEnd: r4(p.e) }));
}

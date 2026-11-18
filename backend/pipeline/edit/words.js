const MIN_WORD_SEC = 0.08;
const MIN_PAUSE_SEC = 0.12;

/** Syllable-like weight of a token (SPEC §D.2 step 2). */
export function wordWeight(token) {
  const text = String(token ?? "");
  const digits = (text.match(/\d/g) ?? []).length;
  if (digits > 0) return clamp(digits, 1, 8);
  const folded = text.normalize("NFD").replace(/\p{M}/gu, "");
  const groups = folded.match(/[aeiouy]+/gi);
  if (groups) return clamp(groups.length, 1, 8);
  const letters = (folded.match(/\p{L}/gu) ?? []).length;
  if (letters > 0) return clamp(Math.ceil(text.length / 3), 1, 8);
  return 1;
}

/** Relative pause after a token, in weight units (SPEC §D.2 step 2). */
export function pauseAfter(token) {
  const text = String(token ?? "");
  if (/[.!?…]["')\]]*$/.test(text)) return 1.0;
  if (/[,;:—–]["')\]]*$/.test(text)) return 0.5;
  return 0;
}

function clamp(x, lo, hi) {
  return Math.min(hi, Math.max(lo, x));
}

function tokensOf(text) {
  return String(text ?? "").split(/\s+/).filter(Boolean);
}

/** `[start, end]` minus every pause longer than 0.12 s that overlaps it → ordered speech intervals. */
function speechIntervals(start, end, pauses) {
  let spans = [{ start, end }];
  for (const pause of pauses) {
    if (pause.end - pause.start <= MIN_PAUSE_SEC) continue;
    if (pause.end <= start || pause.start >= end) continue;
    const next = [];
    for (const span of spans) {
      if (pause.end <= span.start || pause.start >= span.end) {
        next.push(span);
        continue;
      }
      if (pause.start > span.start) next.push({ start: span.start, end: pause.start });
      if (pause.end < span.end) next.push({ start: pause.end, end: span.end });
    }
    spans = next;
  }
  const kept = spans.filter((s) => s.end - s.start > 1e-6);
  return kept.length > 0 ? kept : [{ start, end }];
}

/** Maps a position in "speech time" (0..total) onto the real timeline through the speech intervals. */
function mapSpeech(position, intervals) {
  let left = position;
  for (const span of intervals) {
    const len = span.end - span.start;
    if (left <= len + 1e-9) return span.start + Math.max(0, left);
    left -= len;
  }
  return intervals[intervals.length - 1].end;
}

/**
 * Captions are segment-level with whole-second starts, so word times are estimated (accuracy about 0.3 s):
 * each cue's span is shared out by syllable weight, skipping the pauses the audio analysis found.
 *
 * @param {{ startSec: number, text: string }[]} cues from parseTranscriptCues
 * @returns {{ i: number, text: string, start: number, end: number, cue: number }[]} source seconds
 */
export function estimateWordTimings(cues, { startSec, endSec, durationSec = null, pauses = [] } = {}) {
  const sorted = [...(cues ?? [])]
    .map((cue, index) => ({ ...cue, index, tokens: tokensOf(cue.text) }))
    .filter((cue) => cue.tokens.length > 0)
    .sort((a, b) => a.startSec - b.startSec || a.index - b.index);
  if (sorted.length === 0) return [];

  // cues sharing a start second form one group that shares the span up to the next later start
  const groups = [];
  for (const cue of sorted) {
    const last = groups[groups.length - 1];
    if (last && last.start === cue.startSec) last.cues.push(cue);
    else groups.push({ start: cue.startSec, cues: [cue] });
  }
  const lo = startSec ?? -Infinity;
  const hi = endSec ?? Infinity;
  const ordered = [...(pauses ?? [])].sort((a, b) => a.start - b.start);
  const words = [];

  groups.forEach((group, gi) => {
    const next = groups[gi + 1];
    const totalWords = group.cues.reduce((n, c) => n + c.tokens.length, 0);
    const groupEnd = next
      ? next.start
      : Math.min(durationSec ?? Infinity, group.start + Math.max(1.5, totalWords * 0.42));
    if (!(group.start < hi && groupEnd > lo)) return;
    if (groupEnd <= group.start) return;

    const unitsOf = (cue) =>
      cue.tokens.reduce((sum, token, ti) => sum + wordWeight(token) + (ti < cue.tokens.length - 1 ? pauseAfter(token) : 0), 0);
    const groupUnits = group.cues.reduce((sum, c) => sum + unitsOf(c), 0);
    let cursor = group.start;
    for (const cue of group.cues) {
      const share = (groupEnd - group.start) * (unitsOf(cue) / groupUnits);
      const cs = cursor;
      const ce = cursor + share;
      cursor = ce;
      const intervals = speechIntervals(cs, ce, ordered);
      const speechTotal = intervals.reduce((n, s) => n + (s.end - s.start), 0);
      const totalUnits = unitsOf(cue);
      const perUnit = speechTotal / totalUnits;
      let units = 0;
      const local = [];
      cue.tokens.forEach((token, ti) => {
        const weight = wordWeight(token);
        const start = mapSpeech(units * perUnit, intervals);
        const end = mapSpeech((units + weight) * perUnit, intervals);
        local.push({ text: token, start, end, cue: cue.index });
        units += weight + (ti < cue.tokens.length - 1 ? pauseAfter(token) : 0);
      });
      // a word shorter than 0.08 s is lengthened; its neighbours give way
      let prevEnd = -Infinity;
      for (const word of local) {
        word.start = Math.max(word.start, prevEnd);
        word.end = Math.max(word.end, word.start + MIN_WORD_SEC);
        prevEnd = word.end;
      }
      words.push(...local);
    }
  });

  const result = words
    .filter((w) => w.end > lo && w.start < hi)
    .map((w, i) => ({ i, text: w.text, start: round3(w.start), end: round3(w.end), cue: w.cue }));
  return result;
}

function round3(x) {
  return Math.round(x * 1000) / 1000;
}

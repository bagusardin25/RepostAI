import { parseTranscriptCues } from "./recipes.js";

// How much transcript one propose prompt carries. Prompts of about 16,000 characters in total
// have been answered; the limit of a Minds message is not documented.
export const PROMPT_TRANSCRIPT_CHARS = 12_000;

// Auto-captions arrive as short cues, each with its own timestamp. Joining them into blocks of
// about this long keeps every timestamp the Mind can pick while spending fewer characters on them.
const BLOCK_SEC = 10;
const BLOCK_CHARS = 240;
const SECTIONS = 6;

function clock(totalSec) {
  const sec = Math.max(0, Math.floor(totalSec));
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(Math.floor(sec / 3600))}:${pad(Math.floor((sec % 3600) / 60))}:${pad(sec % 60)}`;
}

/** Joins consecutive cues into blocks of up to BLOCK_SEC seconds or BLOCK_CHARS characters. */
export function mergeCues(cues, { blockSec = BLOCK_SEC, blockChars = BLOCK_CHARS } = {}) {
  const blocks = [];
  let block = null;
  for (const cue of cues) {
    const text = cue.text.trim();
    if (!text) continue;
    if (block && cue.startSec - block.startSec < blockSec && block.text.length + text.length + 1 <= blockChars) {
      block.text = `${block.text} ${text}`;
    } else {
      block = { startSec: cue.startSec, text };
      blocks.push(block);
    }
  }
  return blocks;
}

function line(block) {
  return `[${clock(block.startSec)}] ${block.text}`;
}

/**
 * The transcript as the propose prompt shows it. A transcript within `budget` goes unchanged.
 * A longer one is joined into blocks, and if that is still too long, the Mind gets an excerpt
 * from each of `sections` equal parts of the video, in order, instead of only its opening
 * minutes. Every timestamp it shows is one the transcript has.
 */
export function promptTranscript(transcript, { budget = PROMPT_TRANSCRIPT_CHARS, sections = SECTIONS } = {}) {
  const raw = String(transcript ?? "");
  if (raw.length <= budget) return { text: raw, excerpted: false };

  const blocks = mergeCues(parseTranscriptCues(raw));
  if (blocks.length === 0) return { text: raw.slice(0, budget), excerpted: true };

  const merged = blocks.map(line).join("\n");
  if (merged.length <= budget) return { text: merged, excerpted: false };

  const first = blocks[0].startSec;
  const last = blocks[blocks.length - 1].startSec;
  const span = Math.max(1, last - first + 1);
  const gapNote = (fromSec, toSec) => `… (${clock(fromSec)} to ${clock(toSec)} not shown) …`;
  // Room for the notes between excerpts, so the whole text stays within budget.
  const perSection = Math.floor((budget - (sections + 1) * gapNote(0, 0).length) / sections);

  const parts = [];
  let shownUntil = first;
  for (let index = 0; index < sections; index += 1) {
    const from = first + (span * index) / sections;
    const to = first + (span * (index + 1)) / sections;
    const inSection = blocks.filter((block) => block.startSec >= from && block.startSec < to);
    const lines = [];
    let used = 0;
    for (const block of inSection) {
      const next = line(block);
      if (used + next.length + 1 > perSection) break;
      lines.push(next);
      used += next.length + 1;
    }
    if (lines.length === 0) continue;
    const startSec = inSection[0].startSec;
    if (startSec > shownUntil) parts.push(gapNote(shownUntil, startSec));
    parts.push(lines.join("\n"));
    shownUntil = inSection[lines.length]?.startSec ?? to;
  }
  if (shownUntil <= last) parts.push(gapNote(shownUntil, last));

  return { text: parts.join("\n"), excerpted: true };
}

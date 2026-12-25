/** `HH:MM:SS,mmm` for SubRip. */
export function srtTime(seconds) {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const pad = (n, w = 2) => String(n).padStart(w, "0");
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms % 1000, 3)}`;
}

/** SubRip text from the EDL's cues (original spoken text, output time), or null when there are none. */
export function buildSrt(edl) {
  const cues = edl?.subtitles?.cues ?? [];
  if (cues.length === 0) return null;
  const blocks = cues.map((cue, i) => `${i + 1}\n${srtTime(cue.start)} --> ${srtTime(cue.end)}\n${cue.text}\n`);
  return `${blocks.join("\n")}`;
}

import type { Analyzer } from "@frontend/lib/api";
import { analyzerLabel } from "@frontend/lib/format";

const EXPLANATION: Record<NonNullable<Analyzer>, string> = {
  claude:
    "The Director (Claude) read the transcript and looked at frames from the video, picked one moment for each platform, chose an edit style for each clip and wrote its hook and caption, following the style memory it keeps from your reviews.",
  claude_saved:
    "The Director already answered this demo sample with the same style memory, so that answer was reused instead of asking Claude again.",
  fallback:
    "The Director was not used for this pack, so the clips come from fixed parts of the video: the opening for TikTok, the middle for Instagram and the end for X. Each hook and caption is a line spoken in that clip, and each clip was still edited with the chosen skill.",
  minds:
    "Your Mind (Minds) read the transcript, picked one moment for each platform, chose an edit style and wrote the hook and caption, remembering your earlier reviews in its own conversation. Each clip was then edited with its skill. Packs made before the edit engine existed were cut, not edited.",
  minds_saved:
    "The Mind already answered this demo sample, so that saved answer was reused instead of asking it again. Each clip was edited with its skill.",
};

const CHOOSING = new Set(["queued", "fetching_source", "analyzing"]);

/** Says whether the Director or alternative processing picked this pack's moments. */
export function SelectionMethod({
  analyzer,
  analyzerNote,
  status,
}: {
  analyzer: Analyzer;
  analyzerNote?: string | null;
  status: string;
}) {
  const [title, detail] = analyzer
    ? [analyzerLabel(analyzer), EXPLANATION[analyzer]]
    : CHOOSING.has(status)
      ? ["Still choosing", "Once the moments are chosen, this says whether the Director or alternative processing picked them."]
      : status === "failed"
        ? ["Not chosen", "This pack stopped before its moments were chosen."]
        : ["Not recorded", "This pack does not record how its moments were picked."];

  return (
    <section className="cell p-4 space-y-1.5">
      <p className="timecode text-[11px] text-[var(--fg-muted)]">How the moments were picked</p>
      <h2 className="section-title">{title}</h2>
      <p className="text-xs text-[var(--fg-muted)] leading-relaxed max-w-2xl">{detail}</p>
      {analyzerNote ? (
        <p className="text-xs text-[var(--fg)] leading-relaxed max-w-2xl">
          <span className="font-semibold">Note: </span>
          {analyzerNote}
        </p>
      ) : null}
    </section>
  );
}

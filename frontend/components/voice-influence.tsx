"use client";

import Link from "next/link";
import type { JobLineage, VoiceApplied } from "@frontend/lib/api";
import { platformLabel } from "@frontend/lib/format";

export function VoiceInfluence({
  steered,
  voiceApplied,
  lineage,
  currentJobId,
  usedForPicks = true,
}: {
  steered: boolean;
  voiceApplied: VoiceApplied | null;
  lineage: JobLineage | null;
  currentJobId?: string;
  /** False when alternative processing picked the clips, so the saved style was not applied. */
  usedForPicks?: boolean;
}) {
  const rejects = voiceApplied?.rejectedReasons ?? [];
  const notes = (voiceApplied?.notes ?? []).slice(0, 4);
  const skipped = steered && !usedForPicks;

  return (
    <section className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          <p className="timecode text-[11px] text-[var(--fg-muted)]">
            {skipped ? "Your saved style" : "Your style used here"}
          </p>
          <h2 className="section-title">
            {skipped
              ? "Saved style not used for these clips"
              : steered
                ? "Prior reviews steered these clips"
                : "No saved style yet"}
          </h2>
          <p className="text-xs text-[var(--fg-muted)] leading-relaxed max-w-2xl">
            {skipped
              ? "Alternative processing picked these clips, so these notes were not applied. The next pack the Director plans will use them."
              : steered
                ? "These notes were used before the moments were chosen."
                : "Approve, edit, or reject these clips. The next pack will follow what you keep."}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {lineage?.previousJobId && currentJobId ? (
            <Link
              href={`/jobs/compare?a=${lineage.previousJobId}&b=${currentJobId}`}
              className="btn btn-ghost btn-xs"
            >
              Compare jobs
            </Link>
          ) : null}
          <Link href="/voice" className="btn btn-ghost btn-xs">
            Saved style
          </Link>
        </div>
      </div>

      {steered && (rejects.length > 0 || notes.length > 0) && (
        <ul className="grid gap-2 sm:grid-cols-2 text-xs">
          {rejects.slice(0, 4).map((reason) => (
            <li key={reason} className="cell p-3 text-[var(--fg)]">
              <span className="timecode text-[10px] text-bad block mb-1">Avoid</span>
              {reason}
            </li>
          ))}
          {notes.map((note) => (
            <li key={note} className="cell p-3 text-[var(--fg-muted)]">
              {note}
            </li>
          ))}
        </ul>
      )}

      {lineage && !lineage.firstJob && lineage.platforms.length > 0 && (
        <div className="space-y-2 pt-2 border-t border-[var(--border)]">
          <p className="text-xs text-[var(--fg-muted)]">
            Compared with{" "}
            {lineage.previousJobId ? (
              <Link
                href={`/jobs/compare?a=${lineage.previousJobId}&b=${encodeURIComponent(currentJobId ?? "")}`}
                className="underline underline-offset-4 hover:text-[var(--fg)]"
              >
                {lineage.previousTitle || "previous job"}
              </Link>
            ) : (
              "previous job"
            )}
          </p>
          <div className="grid gap-2 sm:grid-cols-3">
            {lineage.platforms.map((row) => (
              <article key={row.platform} className="cell p-3 space-y-1.5">
                <p className="timecode text-[10px] text-[var(--fg-muted)]">{platformLabel(row.platform)}</p>
                {row.first ? (
                  <p className="text-xs text-[var(--fg-muted)]">No earlier clip on this platform.</p>
                ) : (
                  <>
                    <p className="text-xs text-[var(--fg)] leading-relaxed">{row.currentHook}</p>
                    <p className="text-[11px] text-[var(--fg-muted)] leading-relaxed">
                      Last time: {row.previousHook}
                      {row.previousStatus === "rejected" ? " (rejected)" : ""}
                      {row.previousNote ? `. Note: ${row.previousNote}` : ""}
                    </p>
                    {row.changed ? (
                      <p className="timecode text-[10px] text-tally">Hook changed</p>
                    ) : null}
                  </>
                )}
              </article>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

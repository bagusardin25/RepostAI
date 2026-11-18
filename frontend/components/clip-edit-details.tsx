"use client";

import { useId, useState } from "react";
import type { ClipPackage } from "@frontend/lib/api";
import { checksLabel, editChips, renderModeWarning } from "@frontend/lib/edit-summary";
import { plannerLabel } from "@frontend/lib/format";

const CHECK_TONE: Record<string, string> = {
  pass: "pill-ok",
  warn: "pill-warn",
  fail: "pill-bad",
  skipped: "",
};

const CHECK_WORD: Record<string, string> = {
  pass: "Pass",
  warn: "Warning",
  fail: "Failed",
  skipped: "Skipped",
};

function tileTime(t: number) {
  const minutes = Math.floor(t / 60);
  const seconds = (t - minutes * 60).toFixed(1).padStart(4, "0");
  return `${minutes}:${seconds}`;
}

/** Skill, planner, what the edit did, its checks and its storyboard. */
export function ClipEditDetails({ clip, storyboardSrc }: { clip: ClipPackage; storyboardSrc: string | null }) {
  const reasonId = useId();
  const checksId = useId();
  const [checksOpen, setChecksOpen] = useState(false);
  const chips = editChips(clip.edit);
  const planner = plannerLabel(clip.planner);
  const checks = clip.checks;
  const modeWarning = renderModeWarning(checks);
  const notes = clip.edit?.notes ?? [];

  return (
    <div className="text-xs cell p-2.5 space-y-2.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        {clip.skillName ? (
          <span className="group relative inline-flex">
            <button
              type="button"
              className="pill pill-tally max-w-full min-h-6 cursor-help"
              aria-describedby={clip.skillReason ? reasonId : undefined}
            >
              <span className="truncate">{clip.skillName}</span>
            </button>
            {clip.skillReason ? (
              <span
                id={reasonId}
                role="tooltip"
                className="pointer-events-none invisible absolute left-0 top-full z-30 mt-1.5 w-64 max-w-[calc(100vw-3rem)] rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-2.5 text-[11px] leading-relaxed text-[var(--fg)] opacity-0 shadow-lg transition-opacity group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100"
              >
                <span className="block font-semibold mb-0.5">Why this skill</span>
                {clip.skillReason}
              </span>
            ) : null}
          </span>
        ) : null}
        {planner ? (
          <span className="text-[11px] text-[var(--fg-muted)]">
            Planned by <span className="text-[var(--fg)]">{planner}</span>
          </span>
        ) : null}
        {clip.renderRev > 1 ? (
          <span className="timecode text-[11px] text-[var(--fg-muted)]">Version {clip.renderRev}</span>
        ) : null}
        {checks ? (
          <button
            type="button"
            className={`pill ${CHECK_TONE[checks.status]} min-h-6 ml-auto`}
            aria-expanded={checksOpen}
            aria-controls={checksId}
            onClick={() => setChecksOpen((open) => !open)}
          >
            {checksLabel(checks)}
          </button>
        ) : null}
      </div>

      {modeWarning ? (
        <p className="alert py-2 px-2.5 text-[11px] text-[var(--warn)] bg-[var(--warn-bg)]" role="note">
          {modeWarning}
        </p>
      ) : null}

      {checks && checksOpen ? (
        <ul id={checksId} className="space-y-1.5 border-t border-[var(--border)] pt-2" aria-label="Checks">
          {checks.items.map((item) => (
            <li key={item.id} className="flex items-start gap-2 leading-relaxed">
              <span className={`pill ${CHECK_TONE[item.status] ?? ""} shrink-0 !min-h-5 !px-1.5 text-[10px]`}>
                {CHECK_WORD[item.status] ?? item.status}
              </span>
              <span className="text-[var(--fg)] min-w-0 break-words">{item.message}</span>
            </li>
          ))}
        </ul>
      ) : null}

      {chips.length > 0 ? (
        <ul className="flex flex-wrap gap-1" aria-label="What the edit did">
          {chips.map((chip) => (
            <li key={chip} className="timecode text-[11px] px-2 py-0.5 rounded-md glass-chip text-[var(--fg-muted)]">
              {chip}
            </li>
          ))}
        </ul>
      ) : null}

      {notes.length > 0 ? (
        <details className="group/notes">
          <summary className="inline-flex min-h-6 cursor-pointer items-center text-[11px] text-[var(--fg-muted)] hover:text-[var(--fg)]">
            Edit notes ({notes.length})
          </summary>
          <ul className="mt-1 list-disc pl-4 space-y-1 text-[11px] leading-relaxed text-[var(--fg-muted)]">
            {notes.map((note, index) => (
              <li key={`${index}-${note}`}>{note}</li>
            ))}
          </ul>
        </details>
      ) : null}

      {storyboardSrc ? <StoryboardThumb src={storyboardSrc} tiles={clip.storyboardTiles} /> : null}
    </div>
  );
}

/**
 * The storyboard image, opening full size. The board is a grid of 270x480 tiles with 6 px gaps and
 * margins (cols = min(4, n)); each tile gets a hover label with its segment and time.
 */
export function StoryboardThumb({
  src,
  tiles,
  large = false,
}: {
  src: string;
  tiles: ClipPackage["storyboardTiles"];
  large?: boolean;
}) {
  const list = tiles ?? [];
  const n = list.length;
  const cols = Math.max(1, Math.min(4, n));
  const rows = Math.max(1, Math.ceil(n / cols));
  const width = 12 + cols * 270 + (cols - 1) * 6;
  const height = 12 + rows * 480 + (rows - 1) * 6;

  return (
    <div className="space-y-1">
      <a
        href={src}
        target="_blank"
        rel="noreferrer"
        className="relative block overflow-hidden rounded-md border border-[var(--border)] bg-black"
        aria-label={`Open the storyboard${n ? ` (${n} frames)` : ""} full size`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={src}
          alt=""
          loading="lazy"
          className={`block w-full object-contain ${large ? "max-h-[min(48vh,380px)]" : "max-h-48"}`}
          style={n ? { aspectRatio: `${width} / ${height}` } : undefined}
        />
        {n > 0 ? (
          <span className="absolute inset-0" aria-hidden="true">
            {list.map((tile, index) => {
              const col = index % cols;
              const row = Math.floor(index / cols);
              return (
                <span
                  key={`${tile.segment}-${tile.t}`}
                  title={`${tile.segment} · ${tileTime(tile.t)}`}
                  className="absolute"
                  style={{
                    left: `${((6 + col * 276) / width) * 100}%`,
                    top: `${((6 + row * 486) / height) * 100}%`,
                    width: `${(270 / width) * 100}%`,
                    height: `${(480 / height) * 100}%`,
                  }}
                />
              );
            })}
          </span>
        ) : null}
      </a>
      <p className={`text-[11px] ${large ? "text-zinc-400" : "text-[var(--fg-muted)]"}`}>
        Storyboard{n ? ` · ${n} frames` : ""}. Opens full size.
      </p>
      {n > 0 ? (
        <ol className="sr-only">
          {list.map((tile) => (
            <li key={`${tile.segment}-${tile.t}-sr`}>
              {tile.segment} at {tileTime(tile.t)}
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

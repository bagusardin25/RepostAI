"use client";

import { useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import type { Health, SkillLoadError } from "@frontend/lib/api";
import { loadHealth } from "@frontend/lib/use-health";
import {
  IconXMark,
  IconRefresh,
} from "@frontend/components/icons";

function skillErrorText(error: SkillLoadError) {
  if (typeof error === "string") return error;
  const folder = error.dir ? error.dir.split(/[\\/]/).filter(Boolean).pop() : null;
  return folder ? `${folder}: ${error.error}` : error.error;
}

/** Header chip that opens the system status dialog, on the landing page and inside the app. */
export function SystemStatusButton() {
  const titleId = useId();
  // undefined while checking, null when the API did not answer.
  const [health, setHealth] = useState<Health | null | undefined>(undefined);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    void loadHealth().then(setHealth);
  }, []);


  useEffect(() => {
    if (!open) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [open]);

  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className="hidden sm:flex h-8 items-center gap-2 rounded-lg border border-[var(--border-strong)] px-2.5 text-[0.8125rem] text-[var(--fg-muted)] hover:text-[var(--fg-bright)] transition-colors"
      >
        <SystemStatus health={health} />
      </button>

      {/* Rendered at the body, so a blurred or transformed header can never trap the fixed overlay. */}
      {open &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-backdrop-in text-[var(--fg)]"
            onClick={() => setOpen(false)}
          >
            <div
              className="glass-strong relative w-full max-w-md max-h-[calc(100vh-2rem)] overflow-y-auto p-6 space-y-4 animate-scale-in shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between border-b border-[var(--border)] pb-3">
                <h3 id={titleId} className="font-semibold text-sm text-[var(--fg)]">System status</h3>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="text-[var(--fg-muted)] hover:text-[var(--fg)] active:scale-90 transition-transform"
                  aria-label="Close"
                >
                  <IconXMark className="h-4 w-4" />
                </button>
              </div>

              <ul className="space-y-2.5 text-xs">
                <StatusRow
                  label="Claude (Director)"
                  ok={health === undefined ? undefined : Boolean(health?.claude.configured && health.claude.ok)}
                  offLabel={health?.claude.configured ? "Error" : "Not configured"}
                  detail={
                    health === undefined
                      ? null
                      : !health
                        ? null
                        : health.claude.configured
                          ? health.claude.error ?? `${health.claude.model}${health.claude.fallbacks ? " · fallbacks on" : ""}`
                          : "Clips are still edited by a skill, without AI. Set ANTHROPIC_API_KEY on the server to use the Director."
                  }
                />
                <StatusRow
                  label="Video editor (ffmpeg)"
                  ok={health === undefined ? undefined : Boolean(health?.ffmpeg.available)}
                  detail={
                    health?.ffmpeg.available
                      ? [
                          health.ffmpeg.version ? `Version ${health.ffmpeg.version}` : null,
                          health.ffmpeg.missing && health.ffmpeg.missing.length > 0
                            ? `Missing filters: ${health.ffmpeg.missing.join(", ")}`
                            : "All filters found",
                          health.ffmpeg.note ?? null,
                        ]
                          .filter(Boolean)
                          .join(" · ")
                      : null
                  }
                />
                <StatusRow
                  label="video-kit checks"
                  ok={health === undefined ? undefined : Boolean(health?.videoKit.configured && health.videoKit.ok)}
                  offLabel="Not set up"
                  detail={health ? (health.videoKit.configured ? health.videoKit.dir : "Optional. The built-in checks still run.") : null}
                />
                <StatusRow
                  label="Edit skills"
                  ok={health === undefined ? undefined : Boolean(health && health.skills.count > 0 && health.skills.errors.length === 0)}
                  offLabel={health && health.skills.count > 0 ? "Errors" : "Offline"}
                  detail={
                    health
                      ? `${health.skills.count} loaded (${health.skills.builtin} built-in, ${health.skills.user} yours)${
                          health.skills.errors.length > 0
                            ? ` · ${health.skills.errors.length} could not load: ${health.skills.errors.map(skillErrorText).join("; ")}`
                            : ""
                        }`
                      : null
                  }
                />
                <StatusRow label="Saved projects" ok={health === undefined ? undefined : Boolean(health?.db)} />
              </ul>

              <div className="pt-2 flex justify-between items-center text-[11px] text-[var(--fg-muted)] border-t border-[var(--border)]">
                <span>If a part is offline, wait a moment and check again.</span>
                <button
                  type="button"
                  onClick={() => {
                    setHealth(undefined);
                    void loadHealth(true).then(setHealth);
                  }}
                  className="btn btn-ghost btn-xs"
                >
                  <IconRefresh className="h-3 w-3" />
                  <span>Check again</span>
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

function SystemStatus({ health }: { health: Health | null | undefined }) {
  const processingOk = health?.ffmpeg.available === true && health?.db === true;
  const claudeOk = Boolean(health?.claude.configured && health.claude.ok);
  const label =
    health === undefined
      ? "Checking…"
      : !processingOk
        ? "Something's offline"
        : claudeOk
          ? "Ready"
          : "Ready, no Claude";
  const tone = health === undefined ? "bg-[var(--warn)]" : processingOk ? "bg-[var(--ok)]" : "bg-[var(--bad)]";

  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={`h-[7px] w-[7px] rounded-full transition-all duration-300 ${tone}`} aria-hidden />
      <span>{label}</span>
    </span>
  );
}

function StatusRow({
  label,
  ok,
  offLabel = "Offline",
  detail = null,
}: {
  label: string;
  ok: boolean | undefined;
  offLabel?: string;
  detail?: string | null;
}) {
  return (
    <li className="p-2.5 cell space-y-1">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[var(--fg)]">{label}</span>
        <StatusBadge ok={ok} offLabel={offLabel} />
      </div>
      {detail ? <p className="text-[11px] leading-relaxed text-[var(--fg-muted)] break-words">{detail}</p> : null}
    </li>
  );
}

function StatusBadge({ ok, offLabel = "Offline" }: { ok: boolean | undefined; offLabel?: string }) {
  if (ok === undefined) {
    return <span className="timecode text-[10px] text-[var(--fg-muted)]">Checking…</span>;
  }
  if (ok) {
    return <span className="timecode text-[10px] text-ok font-medium">Online</span>;
  }
  return <span className="timecode text-[10px] text-[var(--fg-muted)]">{offLabel}</span>;
}

"use client";

import { useEffect, useId, useImperativeHandle, useMemo, useState, type Ref } from "react";
import { formatTimecode, reEditClip, reviewClip, type ClipPackage } from "@frontend/lib/api";
import { captionLimit, reviewBlockedBy } from "@frontend/lib/caption-limit";
import { clipDownloadUrl, clipFileName, formatHashtags, isClipReady } from "@frontend/lib/content-pack";
import { isPlatform, platformLabel } from "@frontend/lib/format";
import { COVERED_AREAS, hookTop } from "@frontend/lib/safe-zones";
import { clipLines, formatSrt, transcriptText } from "@frontend/lib/transcript";
import { clipEditSignature, isEditedClip, shortHash } from "@frontend/lib/edit-summary";
import { ClipEditDetails, StoryboardThumb } from "@frontend/components/clip-edit-details";
import { ReEditPanel } from "@frontend/components/re-edit-panel";
import { PlatformMark } from "@frontend/components/platform-mark";
import { StatusPill } from "@frontend/components/status-pill";
import { useToast } from "@frontend/components/toast";
import {
  IconCopy,
  IconCheck,
  IconDownload,
  IconClock,
  IconChevronRight,
  IconRefresh,
} from "@frontend/components/icons";

// How long the hook stays on the preview once the clip plays, like on-screen text in the first seconds.
const HOOK_SECONDS = 3;

/** What the pack page's review shortcuts can do to a card. */
export type ClipCardHandle = {
  approve: () => Promise<void>;
  reject: () => Promise<void>;
  copyPost: () => Promise<void>;
};

export function ClipCard({
  clip,
  transcript = "",
  onChange,
  previousHook,
  previousNote,
  claudeConfigured = false,
  approvalMode = false,
  reEditPending = false,
  onReEditStarted,
  ref,
}: {
  clip: ClipPackage;
  /** The whole pack transcript; the card shows the part spoken inside this clip. */
  transcript?: string;
  onChange: (clip: ClipPackage) => void;
  previousHook?: string | null;
  previousNote?: string | null;
  /** Claude is configured on the server: the re-edit form offers free-text instructions. */
  claudeConfigured?: boolean;
  /** The pack waits for storyboard approval: the card shows the storyboard instead of a video. */
  approvalMode?: boolean;
  /** A re-edit of this clip is still running (in approval mode the render status does not show it). */
  reEditPending?: boolean;
  onReEditStarted?: (clip: ClipPackage) => void;
  ref?: Ref<ClipCardHandle>;
}) {
  const toast = useToast();
  const hookId = useId();
  const captionId = useId();
  const noteId = useId();

  const [caption, setCaption] = useState(clip.displayCaption);
  const [hook, setHook] = useState(clip.displayHook);
  const [note, setNote] = useState(clip.reviewNote ?? "");
  // The post text last copied: the card reads "Copied" until the hook or caption changes.
  const [copiedPost, setCopiedPost] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [justApproved, setJustApproved] = useState(false);
  const [reasonOpen, setReasonOpen] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [pastHook, setPastHook] = useState(false);
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const [transcriptCopied, setTranscriptCopied] = useState(false);
  const [showCovered, setShowCovered] = useState(false);
  const [reEditOpen, setReEditOpen] = useState(false);
  const covered = isPlatform(clip.platform) ? COVERED_AREAS[clip.platform] : [];
  const hookTopShare = isPlatform(clip.platform) ? hookTop(clip.platform) : 0.12;

  const spoken = useMemo(
    () => clipLines(clip, transcript),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [transcript, clip.startSec, clip.endSec, clip.transcriptCues],
  );
  const edited = isEditedClip(clip);
  // An edited clip has its own .srt: jump cuts move every timestamp, so a frontend-built file would drift.
  // Only clips cut by the old pipeline fall back to one built from the pack transcript.
  const srtHref = useMemo(
    () =>
      clip.assets?.srtUrl ??
      (!edited && spoken.length > 0 ? `data:text/plain;charset=utf-8,${encodeURIComponent(formatSrt(spoken))}` : null),
    [clip.assets?.srtUrl, edited, spoken],
  );
  const rendering = clip.renderStatus === "rendering" || reEditPending;
  // A storyboard redrawn in approval mode keeps its file name, so its URL carries the edit's fingerprint.
  const storyboardSrc = clip.assets?.storyboardUrl
    ? `${clip.assets.storyboardUrl}?v=${shortHash(clipEditSignature(clip))}`
    : null;
  const showStoryboardOnly = clip.renderStatus === "storyboard" || (approvalMode && !clip.videoUrl);
  const [titleBusy, setTitleBusy] = useState(false);
  const titleOutdated =
    clip.hookBurned &&
    Boolean(clip.editedHook?.trim()) &&
    clip.editedHook!.trim() !== (clip.titleCard ?? "").trim();

  useEffect(() => {
    setCaption(clip.displayCaption);
    setHook(clip.displayHook);
    setNote(clip.reviewNote ?? "");
  }, [clip.displayCaption, clip.displayHook, clip.reviewNote]);

  const dirty = caption !== clip.displayCaption || hook !== clip.displayHook;
  const limit = captionLimit(clip.platform);
  const charCount = caption.length;
  const overLimit = charCount > limit;
  const ready = isClipReady(clip.status);

  function captionWithHashtags() {
    const tags = formatHashtags(clip.hashtags);
    return [caption.trim(), tags].filter(Boolean).join("\n\n");
  }

  const postText = `${hook}\n\n${captionWithHashtags()}`.trim();
  const postCopied = copiedPost === postText;
  // A burned title is already in the picture: drawing it again would double it.
  const hookOnScreen = !clip.hookBurned && hook.trim() && (!playing || !pastHook) ? hook.trim() : null;

  async function reEditTitle() {
    const text = clip.editedHook?.trim();
    if (!text) return;
    setTitleBusy(true);
    try {
      const { clip: next } = await reEditClip(clip.id, { hook: text.slice(0, 120) });
      onChange(next);
      onReEditStarted?.(next);
      toast.info(approvalMode ? "Making a new storyboard with this title…" : "Rendering the clip with the new title…");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "The re-edit could not start");
    } finally {
      setTitleBusy(false);
    }
  }

  async function copyPost() {
    try {
      await navigator.clipboard.writeText(postText);
      setCopiedPost(postText);
      toast.success("Copied post");
    } catch {
      toast.error("Could not copy to clipboard");
    }
  }

  async function copyTranscript() {
    try {
      await navigator.clipboard.writeText(transcriptText(spoken));
      setTranscriptCopied(true);
      toast.success("Copied transcript");
    } catch {
      toast.error("Could not copy to clipboard");
    }
  }

  async function act(action: "approve" | "reject" | "edit") {
    const blocked = reviewBlockedBy(action, clip.platform, caption);
    if (blocked) {
      setError(blocked);
      toast.error(blocked);
      return;
    }

    setBusy(action);
    setError(null);
    try {
      if (action === "approve" && dirty) {
        await reviewClip(clip.id, {
          action: "edit",
          caption,
          hook,
          note: note.trim() || undefined,
        });
      }

      const { clip: next } = await reviewClip(clip.id, {
        action,
        caption: action === "edit" ? caption : undefined,
        hook: action === "edit" ? hook : undefined,
        note: note.trim() || undefined,
      });

      onChange(next);

      if (action === "approve") {
        setJustApproved(true);
        setTimeout(() => setJustApproved(false), 1400);
        toast.success(`Approved ${clip.platform}. We'll keep this style.`);
      } else if (action === "reject") {
        toast.showToast("Rejected. The next pack will avoid this.", "error");
      } else {
        toast.success("Saved your edit");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Review action failed";
      setError(msg);
      toast.error(msg);
    } finally {
      setBusy(null);
    }
  }

  useImperativeHandle(ref, () => ({
    approve: () => act("approve"),
    reject: () => act("reject"),
    copyPost,
  }));

  const primaryLabel = busy === "approve"
    ? "Saving…"
    : dirty
      ? "Save & approve"
      : ready
        ? "Ready"
        : "Approve";

  return (
    <article
      id={`clip-${clip.id}`}
      data-clip-id={clip.id}
      tabIndex={-1}
      aria-label={`${platformLabel(clip.platform)} clip`}
      className={`panel clip-card flex flex-col overflow-hidden transition-all duration-300 scroll-mt-28 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--tally)] ${
        ready ? "clip-accent-ready" : clip.status === "rejected" ? "clip-accent-rejected" : "clip-accent-review"
      } ${justApproved ? "card-approved-flash" : ""}`}
    >
      <header className="flex items-center justify-between gap-3 border-b border-[var(--border)] px-4 py-3">
        <PlatformMark platform={clip.platform} />
        <StatusPill value={clip.status} />
      </header>

      <div className="bg-black p-3 flex flex-col items-center">
        {showStoryboardOnly && storyboardSrc ? (
          <div className="relative w-full">
            <StoryboardThumb src={storyboardSrc} tiles={clip.storyboardTiles} large />
            {rendering ? <RenderingBadge label="Drawing a new storyboard…" /> : null}
          </div>
        ) : clip.videoUrl ? (
          // A phone-shaped 9:16 frame, so the shaded UI areas line up with the picture.
          <div className="relative h-[min(48vh,380px)] aspect-[9/16] max-w-full overflow-hidden rounded-[1.4rem] border-[5px] border-zinc-800 bg-black shadow-[0_0_0_1px_rgba(255,255,255,0.08)] flex items-center justify-center">
            <span
              aria-hidden="true"
              className="pointer-events-none absolute left-1/2 top-1 z-20 h-1 w-10 -translate-x-1/2 rounded-full bg-zinc-800"
            />
            {rendering ? <RenderingBadge label={`Rendering version ${clip.renderRev + 1}…`} /> : null}
            <video
              key={clip.videoUrl}
              aria-label={`${platformLabel(clip.platform)} clip, ${formatTimecode(clip.startSec)} to ${formatTimecode(clip.endSec)}`}
              className="h-full w-full object-contain"
              src={clip.videoUrl}
              controls
              playsInline
              preload="metadata"
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onEnded={() => setPlaying(false)}
              onTimeUpdate={(e) => setPastHook(e.currentTarget.currentTime >= HOOK_SECONDS)}
            />
            {/* The hook as viewers would see it on screen; the field below stays the source of truth. */}
            {hookOnScreen && (
              <p
                aria-hidden="true"
                data-testid="hook-overlay"
                style={{ top: `${hookTopShare * 100}%` }}
                className="pointer-events-none absolute inset-x-3 line-clamp-3 text-center text-[15px] font-semibold leading-snug text-white"
              >
                <span className="rounded bg-black/60 px-1.5 py-0.5 [box-decoration-break:clone] [-webkit-box-decoration-break:clone] [text-shadow:0_1px_2px_rgba(0,0,0,0.8)]">
                  {hookOnScreen}
                </span>
              </p>
            )}
            {showCovered && (
              <div aria-hidden="true" data-testid="covered-areas" className="pointer-events-none absolute inset-0 z-10">
                {covered.map((area) => (
                  <div
                    key={area.label}
                    className="absolute border border-dashed border-white/60"
                    style={{
                      left: `${area.x * 100}%`,
                      top: `${area.y * 100}%`,
                      width: `${area.w * 100}%`,
                      height: `${area.h * 100}%`,
                      backgroundImage:
                        "repeating-linear-gradient(135deg, rgba(255,255,255,0.16) 0 6px, transparent 6px 12px)",
                    }}
                  >
                    <span
                      className={`absolute top-0.5 whitespace-nowrap rounded bg-black/75 px-1 text-[9px] font-medium text-white ${
                        area.x > 0 ? "right-0.5" : "left-0.5"
                      }`}
                    >
                      {area.label}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="w-full max-w-[260px] aspect-[9/16] max-h-[min(48vh,380px)] rounded-lg flex flex-col items-center justify-center p-4 text-center text-xs text-zinc-400 space-y-2 bg-zinc-900 border border-white/10">
            {rendering ? (
              <>
                <IconRefresh className="h-4 w-4 animate-spin text-white" aria-hidden="true" />
                <p className="font-medium text-white" role="status">
                  {clip.renderStatus === "storyboard" || approvalMode ? "Drawing the storyboard…" : "Rendering this clip…"}
                </p>
              </>
            ) : clip.renderStatus === "failed" ? (
              <>
                <p className="font-medium text-white">This clip could not be rendered</p>
                <p className="text-[11px] text-zinc-300 leading-relaxed break-words">
                  {clip.renderError ?? "The edit failed."} Try a re-edit, for example with another skill.
                </p>
              </>
            ) : (
              <>
                <p className="font-medium text-white">No MP4 for this clip</p>
                <p className="text-[11px] text-zinc-400 leading-relaxed">
                  The window is ready, but the source file was not downloaded so the clip could not be edited. Copy the caption, or retry.
                </p>
              </>
            )}
          </div>
        )}

        <div className="w-full flex items-center justify-between pt-2 px-1 text-xs text-zinc-400">
          <div className="flex items-center gap-1 timecode text-[11px]">
            <IconClock className="h-3 w-3" />
            <span>
              {formatTimecode(clip.startSec)}–{formatTimecode(clip.endSec)}
              {clip.edit ? ` · ${clip.edit.durationSec.toFixed(1)}s edited` : ` (${clip.durationSec}s)`}
            </span>
          </div>

          {clip.videoUrl && (
            <div className="flex items-center gap-3">
              {covered.length > 0 && (
                <button
                  type="button"
                  aria-pressed={showCovered}
                  onClick={() => setShowCovered((current) => !current)}
                  title={`Shade where ${platformLabel(clip.platform)} draws its own UI over the video (approximate)`}
                  className={`inline-flex min-h-6 items-center gap-1 text-[11px] transition-colors ${
                    showCovered ? "text-white" : "text-zinc-300 hover:text-white"
                  }`}
                >
                  <span aria-hidden="true" className="h-2.5 w-2.5 rounded-[3px] border border-dashed border-current" />
                  <span>Safe zones</span>
                </button>
              )}
            </div>
          )}
        </div>

        {showCovered && (
          <p className="w-full px-1 pt-1 text-[10px] leading-relaxed text-zinc-400">
            Shaded: roughly where {platformLabel(clip.platform)} puts its own buttons and text. Keep the subject
            and on-screen text clear of it. Approximate; the apps move these around.
          </p>
        )}
      </div>

      <div className="flex flex-1 flex-col gap-3.5 p-4">
        {edited && (clip.skillName || clip.edit || clip.checks || storyboardSrc) ? (
          <ClipEditDetails clip={clip} storyboardSrc={showStoryboardOnly ? null : storyboardSrc} />
        ) : null}

        <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]" aria-label={`${platformLabel(clip.platform)} downloads`}>
          {clip.videoUrl ? (
            <DownloadLink
              href={clipDownloadUrl(clip) ?? clip.videoUrl}
              download={clipFileName(clip)}
              label="MP4"
              description={`Download ${platformLabel(clip.platform)} MP4`}
            />
          ) : null}
          {srtHref ? (
            <DownloadLink
              href={srtHref}
              download={clipFileName(clip).replace(/\.mp4$/, ".srt")}
              label=".srt"
              description={`Download ${platformLabel(clip.platform)} subtitles (.srt)`}
            />
          ) : null}
          {clip.assets?.assUrl ? (
            <DownloadLink
              href={clip.assets.assUrl}
              download={clipFileName(clip).replace(/\.mp4$/, ".ass")}
              label=".ass"
              description={`Download ${platformLabel(clip.platform)} styled subtitles (.ass)`}
            />
          ) : null}
          {clip.assets?.creditsUrl ? (
            <DownloadLink
              href={clip.assets.creditsUrl}
              download={clipFileName(clip).replace(/\.mp4$/, "-credits.md")}
              label="Credits"
              description={`Download ${platformLabel(clip.platform)} sound credits`}
            />
          ) : null}
        </ul>

        {clip.reason && (
          <div className="text-xs cell p-2.5 space-y-1">
            <button
              type="button"
              className="flex min-h-6 w-full items-center justify-between gap-2 text-left"
              aria-expanded={reasonOpen}
              onClick={() => setReasonOpen((current) => !current)}
            >
              <p className="timecode text-[10px] text-[var(--fg-muted)]">Why this clip</p>
              <span className="timecode text-[10px] text-[var(--fg-subtle)]">{reasonOpen ? "Hide" : "Show"}</span>
            </button>
            {reasonOpen && <p className="text-[var(--fg)] leading-relaxed">{clip.reason}</p>}
            {!reasonOpen && (
              <p className="text-[var(--fg-muted)] leading-relaxed line-clamp-2">{clip.reason}</p>
            )}
          </div>
        )}

        {spoken.length > 0 && (
          <div className="text-xs cell p-2.5 space-y-1.5">
            <button
              type="button"
              className="flex min-h-6 w-full items-center justify-between gap-2 text-left"
              aria-expanded={transcriptOpen}
              onClick={() => setTranscriptOpen((current) => !current)}
            >
              <p className="timecode text-[10px] text-[var(--fg-muted)]">Transcript · {spoken.length} lines</p>
              <span className="timecode text-[10px] text-[var(--fg-subtle)]">{transcriptOpen ? "Hide" : "Show"}</span>
            </button>
            <ol className="space-y-1">
              {(transcriptOpen ? spoken : spoken.slice(0, 2)).map((line) => (
                <li key={`${line.startSec}-${line.text}`} className="flex gap-2 leading-relaxed">
                  <span className="timecode shrink-0 pt-px text-[10px] text-[var(--fg-subtle)]">
                    {formatTimecode(line.startSec)}
                  </span>
                  <span className={transcriptOpen ? "text-[var(--fg)]" : "text-[var(--fg-muted)] line-clamp-2"}>
                    {line.text}
                  </span>
                </li>
              ))}
            </ol>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-0.5">
              <button
                type="button"
                onClick={() => void copyTranscript()}
                className={`inline-flex min-h-6 items-center gap-1 text-[11px] ${
                  transcriptCopied ? "text-ok" : "text-[var(--fg-muted)] hover:text-[var(--fg)]"
                }`}
              >
                {transcriptCopied ? <IconCheck className="h-3 w-3" /> : <IconCopy className="h-3 w-3" />}
                <span>{transcriptCopied ? "Copied" : "Copy transcript"}</span>
              </button>
            </div>
          </div>
        )}

        {previousHook && previousHook !== clip.displayHook && (
          <p className="text-[11px] text-[var(--fg-muted)] leading-relaxed">
            Last pack: {previousHook}
            {previousNote ? `. Note: ${previousNote}` : ""}
          </p>
        )}

        <div className="space-y-1">
          <label className="text-xs font-medium text-[var(--fg)]" htmlFor={hookId}>
            Hook
          </label>
          <textarea
            id={hookId}
            value={hook}
            onChange={(e) => setHook(e.target.value)}
            rows={2}
            className="field text-xs leading-relaxed"
            placeholder="Opening line on screen..."
          />
          <p className="text-[11px] text-[var(--fg-subtle)] leading-relaxed">
            {clip.hookBurned
              ? "The opening line of the post. The title burned into the video is changed with Re-edit."
              : `On screen for the first ${HOOK_SECONDS} seconds, as previewed on the video. Not the post.`}
          </p>
          {titleOutdated ? (
            <div className="alert py-2 px-2.5 bg-[var(--warn-bg)] flex-wrap items-center justify-between gap-2 text-[11px]" role="note">
              <span className="text-[var(--fg)]">The video still shows the old title.</span>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                disabled={titleBusy || rendering}
                onClick={() => void reEditTitle()}
              >
                {titleBusy ? "Starting…" : rendering ? "Re-editing…" : "Put this title in the video"}
              </button>
            </div>
          ) : null}
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <label className="text-xs font-medium text-[var(--fg)]" htmlFor={captionId}>
              Caption
            </label>
            <span className={`timecode text-[11px] ${overLimit ? "text-bad font-bold" : "text-[var(--fg-muted)]"}`}>
              {charCount}/{limit}
            </span>
          </div>
          <textarea
            id={captionId}
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
            rows={4}
            aria-invalid={overLimit}
            className={`field text-xs leading-relaxed ${
              overLimit ? "border-[var(--bad)]" : ""
            }`}
            placeholder="Platform caption..."
          />
          <p className="text-[11px] text-[var(--fg-subtle)] leading-relaxed">
            The post you paste under the video.
          </p>
        </div>

        {clip.hashtags.length > 0 && (
          <ul className="flex flex-wrap gap-1" aria-label="Hashtags">
            {clip.hashtags.map((tag) => (
              <li key={tag}>
                <span className="timecode text-[11px] px-2 py-0.5 rounded-md glass-chip text-[var(--fg-muted)]">
                  {tag.startsWith("#") ? tag : `#${tag}`}
                </span>
              </li>
            ))}
          </ul>
        )}

        {edited ? (
          <details className="disclosure text-xs cell" open={reEditOpen} onToggle={(event) => setReEditOpen(event.currentTarget.open)}>
            <summary className="min-h-9 px-2.5 py-1.5 !justify-start !gap-2">
              <IconChevronRight className="disclosure-chevron h-3 w-3 shrink-0 text-[var(--fg-muted)]" aria-hidden="true" />
              <span className="font-medium text-[var(--fg)]">Re-edit</span>
              <span className="ml-auto text-[11px] text-[var(--fg-muted)]">skill, look, zooms, title</span>
            </summary>
            <div className="px-2.5 pb-2.5">
              {reEditOpen ? (
                <ReEditPanel
                  clip={clip}
                  claudeConfigured={claudeConfigured}
                  approvalMode={approvalMode}
                  busy={rendering}
                  onStarted={(next) => {
                    onChange(next);
                    onReEditStarted?.(next);
                  }}
                />
              ) : null}
            </div>
          </details>
        ) : null}

        <div className="space-y-1 pt-1 border-t border-[var(--border)]">
          <label className="text-[11px] text-[var(--fg-muted)]" htmlFor={noteId}>
            Note for future clips
          </label>
          <input
            id={noteId}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="e.g. Shorter hook, skip intro"
            className="field h-8 text-xs"
          />
        </div>

        {error && <p className="text-xs text-bad" role="alert">{error}</p>}

        <div className="mt-auto pt-2 border-t border-[var(--border)] space-y-1.5">
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void act("approve")}
            className="btn btn-primary min-h-9 w-full text-xs"
          >
            {primaryLabel}
          </button>

          <div className="flex items-center justify-between gap-2 text-xs">
            <button
              type="button"
              onClick={() => void copyPost()}
              className={`btn btn-ghost btn-xs flex-1 ${
                postCopied ? "text-ok" : "text-[var(--fg-muted)] hover:text-[var(--fg)]"
              }`}
            >
              {postCopied ? <IconCheck className="h-3 w-3" /> : <IconCopy className="h-3 w-3" />}
              <span>{postCopied ? "Copied" : "Copy post"}</span>
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void act("reject")}
              className="btn btn-danger btn-xs"
            >
              Reject
            </button>
          </div>
        </div>
      </div>
    </article>
  );
}

function DownloadLink({
  href,
  download,
  label,
  description,
}: {
  href: string;
  download: string;
  label: string;
  description: string;
}) {
  return (
    <li>
      <a
        href={href}
        download={download}
        aria-label={description}
        className="inline-flex min-h-6 items-center gap-1 text-[var(--fg-muted)] hover:text-[var(--fg)] underline-offset-4 hover:underline"
      >
        <IconDownload className="h-3 w-3" aria-hidden="true" />
        <span>{label}</span>
      </a>
    </li>
  );
}

/** A small label over the player while a new version renders; the current version stays playable. */
function RenderingBadge({ label }: { label: string }) {
  return (
    <span
      role="status"
      className="pointer-events-none absolute left-2 right-2 top-3 z-30 inline-flex items-center justify-center gap-1.5 rounded-md bg-black/75 px-2 py-1 text-[11px] font-medium text-white"
    >
      <IconRefresh className="h-3 w-3 animate-spin" aria-hidden="true" />
      {label}
    </span>
  );
}

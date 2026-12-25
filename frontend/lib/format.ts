import { PLATFORM_SPECS, type Platform } from "@frontend/lib/constants";

export const PLATFORM_LABEL: Record<Platform, string> = {
  tiktok: "TikTok",
  instagram: "Instagram",
  x: "X",
};

export const PLATFORM_CODE: Record<Platform, string> = {
  tiktok: "TT",
  instagram: "IG",
  x: "X",
};

export const STATUS_LABEL: Record<string, string> = {
  queued: "Queued",
  fetching_source: "Reading source",
  analyzing: "Choosing moments",
  editing: "Editing",
  storyboard_review: "Storyboards ready",
  rendering: "Rendering",
  checking: "Checking",
  clipping: "Cutting clips",
  ready: "Ready to review",
  completed: "Completed",
  failed: "Failed",
  needs_review: "To review",
  approved: "Ready",
  edited: "Ready",
  rejected: "Rejected",
};

export function isPlatform(value: string): value is Platform {
  return value === "tiktok" || value === "instagram" || value === "x";
}

export function platformLabel(value: string) {
  return isPlatform(value) ? PLATFORM_LABEL[value] : value;
}

export function platformSpecLine(value: string) {
  if (!isPlatform(value)) return "";
  const spec = PLATFORM_SPECS[value];
  return `${spec.aspectRatio} · ${spec.maxDuration}s · ${spec.captionLimit} chars`;
}

export function formatClock(unixSec: number) {
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(unixSec * 1000));
}

export function formatRelative(unixSec: number) {
  const delta = Math.floor(Date.now() / 1000) - unixSec;
  if (delta < 45) return "just now";
  if (delta < 3600) return `${Math.floor(delta / 60)}m ago`;
  if (delta < 86400) return `${Math.floor(delta / 3600)}h ago`;
  if (delta < 604800) return `${Math.floor(delta / 86400)}d ago`;
  return formatClock(unixSec);
}

export function formatDuration(sec: number | null | undefined) {
  if (sec == null) return "—";
  const total = Math.max(0, Math.floor(sec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

export function formatBytes(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function sourceTypeLabel(value: string) {
  if (value === "youtube") return "YouTube";
  if (value === "fixture") return "Sample";
  if (value === "upload") return "Upload";
  if (value === "watch") return "Channel watch";
  return value;
}

export function statusLabel(value: string) {
  return STATUS_LABEL[value] ?? value.replaceAll("_", " ");
}

/** A ready pack with no clip left to review reads "Completed", not "Ready for review". */
export function packStatus(status: string, pendingReview: number, clipCount: number) {
  return status === "ready" && clipCount > 0 && pendingReview === 0 ? "completed" : status;
}

export function analyzerLabel(value: string | null | undefined) {
  if (value === "claude") return "Chosen by the Director (Claude)";
  if (value === "claude_saved") return "The Director's saved answer";
  if (value === "fallback") return "Alternative processing";
  if (value === "minds") return "Chosen by the Mind (Minds)";
  if (value === "minds_saved") return "The Mind's saved answer";
  return null;
}

/** Who planned a clip's edit, in a few words for the clip card. */
export function plannerLabel(value: string | null | undefined) {
  if (value === "claude") return "Director";
  if (value === "claude_saved") return "Saved answer";
  if (value === "fallback") return "Rule-based";
  if (value === "minds" || value === "minds_saved") return "Mind";
  return null;
}

export function formatElapsed(fromUnixSec: number, nowMs = Date.now()) {
  const sec = Math.max(0, Math.floor(nowMs / 1000) - fromUnixSec);
  if (sec < 60) return `${sec}s`;
  const minutes = Math.floor(sec / 60);
  const remain = sec % 60;
  return `${minutes}m ${String(remain).padStart(2, "0")}s`;
}

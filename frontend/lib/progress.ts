import { useEffect, useRef, useState } from "react";
import type { JobProgress } from "@frontend/lib/api";
import { platformLabel } from "@frontend/lib/format";

// Downloads and the progress line use the same platform names as the clip cards.
export function clipPlatformLabel(value: string) {
  return platformLabel(value);
}

/** Share of the whole bar each backend stage owns (spec A.3). */
export const PROGRESS_SPANS: Record<string, [number, number]> = {
  queued: [0, 0.04],
  fetching_source: [0.04, 0.22],
  analyzing: [0.22, 0.4],
  editing: [0.4, 0.52],
  storyboard_review: [0.52, 0.52],
  rendering: [0.52, 0.92],
  checking: [0.92, 0.99],
  // Old packs only: the earlier pipeline cut the clips in one stage.
  clipping: [0.4, 0.92],
  ready: [1, 1],
};

/** The part of the bar where the three clips are rendered (drives the three 9:16 frames). */
export const RENDER_SPAN = PROGRESS_SPANS.rendering;

/** Statuses in which the pack is still working on its own (the page polls). storyboard_review waits for the creator. */
export const ACTIVE_STATUSES = new Set([
  "queued",
  "fetching_source",
  "analyzing",
  "editing",
  "rendering",
  "checking",
  "clipping",
]);

export function isActiveStatus(status: string | null | undefined) {
  return Boolean(status && ACTIVE_STATUSES.has(status));
}

/** The steps shown under the bar, in order, with the job statuses each one covers. */
export const PROCESS_STAGES = [
  { key: "source", label: "Read source", statuses: ["queued", "fetching_source"] },
  { key: "moments", label: "Choose moments", statuses: ["analyzing"] },
  { key: "edits", label: "Plan edits", statuses: ["editing", "storyboard_review"] },
  { key: "render", label: "Render", statuses: ["rendering", "clipping"] },
  { key: "checks", label: "Check", statuses: ["checking"] },
  { key: "review", label: "Review", statuses: ["ready"] },
] as const;

/** Index into PROCESS_STAGES for a job status (unknown statuses count as the first step). */
export function stageIndex(status: string) {
  const index = PROCESS_STAGES.findIndex((stage) => (stage.statuses as readonly string[]).includes(status));
  return index < 0 ? 0 : index;
}

/** Approaches `cap` over time; used where the backend can't count steps. */
function settle(elapsedMs: number, tauMs: number, cap = 0.9) {
  return cap * (1 - Math.exp(-Math.max(0, elapsedMs) / tauMs));
}

export type ProgressSnapshot = {
  status: string;
  progress: JobProgress | null | undefined;
  /** client clock minus server clock, from the last poll */
  offsetMs: number;
  /** fallback stage start (ms, client clock) when the backend sent none */
  fallbackStartMs: number;
};

export function snapshotFrom(
  status: string,
  progress: JobProgress | null | undefined,
  updatedAtSec: number | undefined,
  now = Date.now(),
): ProgressSnapshot {
  return {
    status,
    progress,
    offsetMs: progress?.serverNow ? now - progress.serverNow : 0,
    fallbackStartMs: updatedAtSec ? updatedAtSec * 1000 : now,
  };
}

/** Counted clips of the current stage: done is clamped to total; null when the backend sent no count. */
function counted(p: JobProgress | null) {
  if (!p?.total) return null;
  return { done: Math.min(Math.max(0, p.done ?? 0), p.total), total: p.total };
}

/** Where the bar should be right now (0–1), from real stage data plus time. */
export function targetProgress(snap: ProgressSnapshot, nowMs = Date.now()) {
  const span = PROGRESS_SPANS[snap.status];
  if (!span) return 0;
  if (snap.status === "ready") return 1;
  const [lo, hi] = span;
  if (hi === lo) return lo;
  const p = snap.progress?.stage === snap.status ? snap.progress : null;
  const serverNow = nowMs - snap.offsetMs;
  const elapsed = p?.stageStartedAt ? serverNow - p.stageStartedAt : nowMs - snap.fallbackStartMs;
  const count = counted(p);

  let fraction: number;
  switch (snap.status) {
    case "queued":
      fraction = settle(elapsed, 1500);
      break;
    case "fetching_source":
      if (p?.step === "download") {
        const mb = (p.bytes ?? 0) / (1024 * 1024);
        fraction = 0.45 + 0.5 * (1 - Math.exp(-mb / 60));
      } else {
        fraction = settle(elapsed, 5000, 0.45);
      }
      break;
    case "analyzing":
      fraction = settle(elapsed, p?.step === "director" ? 15000 : 2500, 0.92);
      break;
    case "editing":
      // All clips are planned together, so time leads until the counts arrive.
      fraction = Math.max(settle(elapsed, 12000, 0.85), count ? count.done / count.total : 0);
      break;
    case "rendering":
    case "clipping":
      // Clips render side by side; a finished clip moves the bar at least to its share.
      fraction = count && count.done >= count.total ? 1 : Math.max(settle(elapsed, 30000, 0.9), count ? count.done / count.total : 0);
      break;
    case "checking":
      fraction = count ? Math.max(count.done / count.total, settle(elapsed, 800)) : settle(elapsed, 800);
      break;
    default:
      fraction = 0;
  }
  return lo + (hi - lo) * Math.min(1, Math.max(0, fraction));
}

/** One line on what is happening now, in creator words. */
export function stepHeadline(status: string, progress: JobProgress | null | undefined) {
  const p = progress?.stage === status ? progress : null;
  const count = counted(p);
  switch (status) {
    case "queued":
      return "Waiting to start…";
    case "fetching_source":
      if (p?.step === "download") {
        const mb = (p.bytes ?? 0) / (1024 * 1024);
        return mb >= 1 ? `Reading source · downloading ${mb.toFixed(0)} MB` : "Reading source · downloading the video";
      }
      return "Reading source";
    case "analyzing":
      return "Choosing moments";
    case "editing":
      return count ? `Planning edits (clip ${Math.min(count.done + 1, count.total)} of ${count.total})` : "Planning edits";
    case "storyboard_review":
      return "Storyboards ready";
    case "rendering":
    case "clipping":
      if (count) {
        if (count.done >= count.total) return "Rendering finished";
        return `Rendering clip ${count.done + 1} of ${count.total}`;
      }
      return "Rendering the clips";
    case "checking":
      return "Checking";
    case "ready":
      return "Ready to review";
    default:
      return "Working…";
  }
}

/** A short second line naming the step inside the stage, or null. */
export function stepDetail(status: string, progress: JobProgress | null | undefined) {
  const p = progress?.stage === status ? progress : null;
  switch (p?.step) {
    case "captions":
      return "Reading the captions";
    case "probe":
      return "Checking the video file";
    case "download":
      return "Downloading the video";
    case "frames":
      return "Looking at frames from the video";
    case "director":
      return "The Director is choosing three moments and a style for each";
    case "fallback_plan":
      return "Choosing three moments without AI";
    case "audio":
      return "Finding pauses, fillers and word timings";
    case "edit_plan":
      return "Choosing cuts, framing, zooms and captions";
    case "edl":
      return "Building the edit timelines";
    case "storyboard":
      return "Drawing a storyboard for each clip";
    case "render":
      return "Cutting, framing, captions, grade and sound";
    case "checks":
      return "Checking length, frames, loudness and captions";
    default:
      return null;
  }
}

function reducedMotion() {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Eases a displayed value toward `targetProgress` every frame. It never moves
 * backwards, and it keeps creeping between polls so the bar never stalls and
 * never jumps. `onFrame` gets the raw value for direct style writes; the
 * returned number only changes when the whole percent does.
 */
export function useSmoothProgress(snap: ProgressSnapshot, onFrame?: (value: number) => void) {
  const snapRef = useRef(snap);
  snapRef.current = snap;
  const frameRef = useRef(onFrame);
  frameRef.current = onFrame;
  const valueRef = useRef<number | null>(null);
  const [percent, setPercent] = useState(() => Math.round(targetProgress(snap) * 100));

  useEffect(() => {
    let raf = 0;
    let timer = 0;
    let last = performance.now();

    const apply = (value: number) => {
      valueRef.current = value;
      frameRef.current?.(value);
      const next = Math.round(value * 100);
      setPercent((current) => (current === next ? current : next));
    };

    if (reducedMotion()) {
      const step = () => {
        const target = targetProgress(snapRef.current);
        apply(Math.max(valueRef.current ?? 0, target));
      };
      step();
      timer = window.setInterval(step, 1000);
      return () => window.clearInterval(timer);
    }

    const tick = (time: number) => {
      const dt = Math.min(80, time - last);
      last = time;
      const target = targetProgress(snapRef.current);
      let value = valueRef.current ?? target * 0.9;
      if (target > value) {
        // Faster catch-up when finishing, gentle otherwise.
        const tau = target >= 1 ? 220 : 420;
        value += (target - value) * (1 - Math.exp(-dt / tau));
        if (target >= 1 && 1 - value < 0.002) value = 1;
      }
      apply(value);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  return percent;
}

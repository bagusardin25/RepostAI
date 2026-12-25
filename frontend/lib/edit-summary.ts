import type { ClipChecks, ClipPackage, EditSummary } from "@frontend/lib/api";

const EFFECT_LABEL: Record<NonNullable<EditSummary["subtitleEffect"]>, string> = {
  karaoke: "karaoke captions",
  pop: "pop-in captions",
  fill: "fill-sweep captions",
  line: "line captions",
};

const REFRAME_LABEL: Record<EditSummary["reframeMode"], string> = {
  subject: "framed on the subject",
  center: "centre crop",
  "fit-blur": "whole frame on blur",
};

function plural(count: number, one: string, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * Short chips that say what the edit did, in creator words:
 * "−4.2 s dead air · 9 cuts · 3 zooms · karaoke captions · punchy grade · 2 sounds".
 */
export function editChips(edit: EditSummary | null | undefined): string[] {
  if (!edit) return [];
  const chips: string[] = [];
  if (edit.removedSec >= 0.1) chips.push(`−${edit.removedSec.toFixed(1)} s dead air`);
  if (edit.cuts > 0) chips.push(plural(edit.cuts, "cut"));
  if (edit.zooms > 0) chips.push(plural(edit.zooms, "zoom"));
  const transitions = Object.values(edit.transitions ?? {}).reduce((sum, count) => sum + (count ?? 0), 0);
  if (transitions > 0) chips.push(plural(transitions, "transition"));
  chips.push(REFRAME_LABEL[edit.reframeMode] ?? edit.reframeMode);
  if (edit.subtitleEffect) chips.push(EFFECT_LABEL[edit.subtitleEffect] ?? `${edit.subtitleEffect} captions`);
  if (edit.grade) chips.push(`${edit.grade}${edit.lut ? " + LUT" : ""} grade`);
  if (edit.sfx > 0) chips.push(plural(edit.sfx, "sound"));
  if (edit.music) chips.push("music bed");
  return chips;
}

/** A plain sentence for the checks badge. */
export function checksLabel(checks: ClipChecks | null | undefined) {
  if (!checks) return null;
  const count = (status: string) => checks.items.filter((item) => item.status === status).length;
  if (checks.status === "fail") return `${plural(count("fail"), "check")} failed`;
  if (checks.status === "warn") return `${plural(count("warn"), "warning")}`;
  return "Checks passed";
}

/** A safe or plain render left effects out; the card says so as a warning. */
export function renderModeWarning(checks: ClipChecks | null | undefined) {
  if (!checks || checks.renderMode === "full") return null;
  return checks.renderMode === "safe"
    ? "Rendered in safe mode: some effects were left out so the clip could render."
    : "Rendered in plain mode: only cuts, framing and captions; the look and effects were left out.";
}

/** The clip was edited by the new engine (it has a burned title, captions and its own files). */
export function isEditedClip(clip: Pick<ClipPackage, "renderStatus">) {
  return clip.renderStatus !== "legacy" && clip.renderStatus !== "skipped";
}

/**
 * What changes when a re-edit finishes. A normal re-edit raises renderRev; one in storyboard
 * approval mode keeps revision 0, so the plan, skill, title and error are compared instead.
 */
export function clipEditSignature(
  clip: Pick<ClipPackage, "renderRev" | "renderStatus" | "renderError" | "skillId" | "titleCard" | "edit" | "assets">,
) {
  return JSON.stringify([
    clip.renderRev,
    clip.renderStatus,
    clip.renderError,
    clip.skillId,
    clip.titleCard,
    clip.edit,
    clip.assets?.storyboardUrl,
  ]);
}

/** A short stable token for cache-busting an image whose file name does not change. */
export function shortHash(text: string) {
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) hash = (hash * 31 + text.charCodeAt(index)) | 0;
  return (hash >>> 0).toString(36);
}

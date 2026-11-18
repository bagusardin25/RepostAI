import { randomUUID } from "node:crypto";
import { getClip, getJob, insertVoiceEdit, listClipsForJob, updateClipReview } from "../db/client.js";
import { defer, json } from "../lib/http.js";
import { captionOverLimit } from "../lib/caption-limit.js";
import { REVIEW_ACTIONS } from "../lib/constants.js";
import { maybeDistill, recordReview } from "../pipeline/claude/director.js";
import { publicClip, skillNameMap } from "./serialize.js";

export async function POST(request, params) {
  const clip = await getClip(params.id);
  if (!clip) return json({ error: "Clip not found" }, 404);

  const body = await request.json();
  const action = body.action;
  if (!action || !REVIEW_ACTIONS.includes(action)) {
    return json({ error: "action must be approve, reject, or edit" }, 400);
  }

  if (action === "edit" && !body.caption && !body.hook) {
    return json({ error: "edit requires caption and/or hook" }, 400);
  }

  const editedCaption = action === "edit" ? body.caption?.trim() || clip.caption : clip.editedCaption;
  const editedHook = action === "edit" ? body.hook?.trim() || clip.hook : clip.editedHook;
  const status = action === "approve" ? "approved" : action === "reject" ? "rejected" : "edited";
  const note = body.note?.trim() || null;

  // The clip card checks this too, but a caption over its platform's limit must never be saved or approved.
  const over = action === "reject" ? 0 : captionOverLimit(clip.platform, editedCaption ?? clip.caption);
  if (over > 0) {
    return json({ error: `Caption is ${over} characters over limit.` }, 422);
  }

  await updateClipReview(params.id, {
    status,
    editedCaption: editedCaption ?? null,
    editedHook: editedHook ?? null,
    reviewNote: note,
  });

  await insertVoiceEdit({
    id: randomUUID(),
    clipId: clip.id,
    jobId: clip.jobId,
    platform: clip.platform,
    action,
    originalCaption: clip.caption,
    editedCaption: action === "edit" ? editedCaption : null,
    originalHook: clip.hook,
    editedHook: action === "edit" ? editedHook : null,
    note,
  });

  defer(async () => {
    const job = await getJob(clip.jobId);
    if (!job) return;
    // Sandbox packs (pull request previews) are test runs: their reviews are recorded apart and never taught.
    await recordReview({
      job,
      clip,
      action,
      before: { hook: clip.hook, caption: clip.caption },
      after: action === "edit" ? { hook: editedHook, caption: editedCaption } : null,
      notes: note,
    });
    if (job.sandbox) return;
    const clips = await listClipsForJob(clip.jobId);
    if (clips.some((item) => item.status === "needs_review")) return;
    await maybeDistill({ jobId: clip.jobId, sandbox: false });
  });

  const updated = await getClip(params.id);
  return json({ clip: updated ? publicClip(updated, { skillNames: await skillNameMap() }) : null });
}

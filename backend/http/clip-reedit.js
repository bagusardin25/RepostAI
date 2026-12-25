import { getClip, getJob } from "../db/client.js";
import { defer, json } from "../lib/http.js";
import { beginReEdit, prepareReEdit, runReEdit } from "../pipeline/reedit.js";
import { publicClip, skillNameMap } from "./serialize.js";

// POST /api/clips/:id/re-edit (spec G.2)
export async function POST(request, params) {
  const clip = await getClip(params.id);
  if (!clip) return json({ error: "Clip not found" }, 404);
  const job = await getJob(clip.jobId);
  if (!job) return json({ error: "Job not found" }, 404);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  const prepared = await prepareReEdit(clip, job, body);
  if (!prepared.ok) return json(prepared.body, prepared.status);

  const updated = await beginReEdit(clip, job, prepared.value);
  defer(() => runReEdit(clip.id, prepared.value));
  return json({ clip: publicClip(updated, { skillNames: await skillNameMap() }) }, 202);
}

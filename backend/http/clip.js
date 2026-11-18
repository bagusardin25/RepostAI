import { getClip, getJob } from "../db/client.js";
import { summarizeEdl } from "../pipeline/edit/edl.js";
import { publicClip, publicJob, skillNameMap } from "./serialize.js";
import { json } from "../lib/http.js";

export async function GET(request, params) {
  const clip = await getClip(params.id);
  if (!clip) return json({ error: "Clip not found" }, 404);
  const job = await getJob(clip.jobId);

  // /api/clips/:id/edl -> the timeline the clip was rendered from, and its summary
  if (new URL(request.url).pathname.replace(/\/$/, "").endsWith("/edl")) {
    if (!clip.edl) return json({ error: "This clip has no edit timeline" }, 404);
    return json({ edl: clip.edl, summary: summarizeEdl(clip.edl) });
  }

  return json({
    clip: publicClip(clip, { skillNames: await skillNameMap() }),
    job: job ? publicJob(job) : null,
  });
}

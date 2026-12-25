// First, so the .env values are in place before any module reads them when it loads.
import "./lib/load-env.js";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { GET as getClip } from "./http/clip.js";
import { POST as reviewClip } from "./http/clip-review.js";
import { POST as reEditClip } from "./http/clip-reedit.js";
import { DELETE as deleteDirector, GET as getDirector, POST as postDirector } from "./http/director.js";
import { GET as getSounds } from "./http/sounds.js";
import { DELETE as deleteSkill, GET as getSkills, POST as postSkill } from "./http/skills.js";
import { GET as getHealth } from "./http/health.js";
import { GET as compareJobs } from "./http/compare.js";
import { GET as getJob, POST as retryJob, DELETE as deleteJobRoute } from "./http/job.js";
import { GET as listJobs, POST as createJob } from "./http/jobs.js";

import { GET as getMedia } from "./http/media.js";
import { GET as getVoice } from "./http/voice.js";
import { GET as getWatch, POST as postWatch } from "./http/watch.js";
import { failInterruptedJobs, failInterruptedRenders, listClipEdits } from "./db/client.js";
import { setDirectorSources } from "./pipeline/claude/director.js";
import { sweepTempDirs } from "./pipeline/edit/tmp.js";
import { startWatchLoop } from "./pipeline/watch.js";
import { corsHeaders, json } from "./lib/http.js";
import {
  assertDistinctPorts,
  BACKEND_PORT,
  FRONTEND_PORT,
  HOST,
  frontendOrigin,
} from "./lib/ports.js";
import { installCrashGuard } from "./lib/process-guard.js";

// The Anthropic SDK reads its responses with fetch; this guard keeps the Windows libuv/undici assertion from
// ending the process in the middle of a pack.
installCrashGuard();
assertDistinctPorts();
setDirectorSources({ listClipEdits });

// Runs before the server accepts requests, so no new job can be caught by it.
try {
  const interrupted = await failInterruptedJobs(
    "Processing was interrupted by a server restart. Retry this pack.",
  );
  if (interrupted > 0) console.log(`marked ${interrupted} interrupted pack(s) as failed`);
  const renders = await failInterruptedRenders("Interrupted by a server restart. Re-edit to render again.");
  if (renders > 0) console.log(`marked ${renders} interrupted render(s) as failed`);
} catch (error) {
  console.error("Could not mark interrupted packs", error);
}
sweepTempDirs().catch((error) => console.warn("Temp sweep skipped", error));

const server = createServer((req, res) => {
  handle(req, res).catch((error) => {
    console.error(error);
    res.statusCode = 500;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ error: "Internal server error" }));
  });
});

server.on("error", (error) => {
  if (error.code === "EADDRINUSE") {
    console.error(
      `Backend port ${BACKEND_PORT} is already in use. Frontend is ${FRONTEND_PORT}. Pick another BACKEND_PORT.`,
    );
    process.exit(1);
  }
  throw error;
});

server.listen(BACKEND_PORT, HOST, () => {
  console.log(`backend  http://${HOST}:${BACKEND_PORT}`);
  console.log(`frontend  ${frontendOrigin()}  (CORS)`);
  startWatchLoop();
});

async function handle(req, res) {
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : "";
  if (req.method === "OPTIONS") {
    res.writeHead(204, corsHeaders(origin));
    res.end();
    return;
  }

  const request = await toWebRequest(req);
  const url = new URL(request.url);
  const response = (await route(request, url)) ?? json({ error: "Not found" }, 404);
  await writeResponse(res, response, origin);
}

async function route(request, url) {
  const method = request.method;
  const pathname = url.pathname.replace(/\/$/, "") || "/";

  if (pathname === "/" && method === "GET") {
    return json({ ok: true, service: "repostai-backend" });
  }
  if (pathname === "/api/health" && method === "GET") return getHealth();
  if (pathname === "/api/jobs" && method === "GET") return listJobs(request);
  if (pathname === "/api/jobs" && method === "POST") return createJob(request);
  if (pathname === "/api/jobs/compare" && method === "GET") return compareJobs(request);
  if (pathname === "/api/voice" && method === "GET") return getVoice(request);
  if (pathname === "/api/skills" && method === "GET") return getSkills(request);
  if (pathname === "/api/skills" && method === "POST") return postSkill(request);
  if (pathname === "/api/sounds" && method === "GET") return getSounds(request);
  if (pathname === "/api/director" && method === "GET") return getDirector(request);
  if (pathname === "/api/director/history" && method === "GET") return getDirector(request);
  if (pathname === "/api/director/memory" && method === "GET") return getDirector(request);
  if (pathname === "/api/director/calls" && method === "GET") return getDirector(request);
  if (pathname === "/api/director/messages" && method === "POST") return postDirector(request);
  if (pathname === "/api/director/rules" && method === "POST") return postDirector(request);
  if (pathname === "/api/watch/poll" && method === "POST") return postWatch(request);
  if (pathname === "/api/watch" && method === "GET") return getWatch();
  if (pathname === "/api/watch" && method === "POST") return postWatch(request);

  const skill = pathname.match(/^\/api\/skills\/([^/]+)$/);
  if (skill && method === "GET") return getSkills(request, { id: decodeURIComponent(skill[1]) });
  if (skill && method === "DELETE") return deleteSkill(request, { id: decodeURIComponent(skill[1]) });

  const rule = pathname.match(/^\/api\/director\/rules\/([^/]+)$/);
  if (rule && method === "DELETE") return deleteDirector(request, { id: decodeURIComponent(rule[1]) });

  const jobRender = pathname.match(/^\/api\/jobs\/([^/]+)\/render$/);
  if (jobRender && method === "POST") return retryJob(request, { id: jobRender[1] });

  const job = pathname.match(/^\/api\/jobs\/([^/]+)$/);
  if (job && method === "GET") return getJob(request, { id: job[1] });
  if (job && method === "POST") return retryJob(request, { id: job[1] });
  if (job && method === "DELETE") return deleteJobRoute(request, { id: job[1] });


  const clipReEdit = pathname.match(/^\/api\/clips\/([^/]+)\/re-edit$/);
  if (clipReEdit && method === "POST") return reEditClip(request, { id: clipReEdit[1] });

  const clipEdl = pathname.match(/^\/api\/clips\/([^/]+)\/edl$/);
  if (clipEdl && method === "GET") return getClip(request, { id: clipEdl[1] });

  const clipReview = pathname.match(/^\/api\/clips\/([^/]+)\/review$/);
  if (clipReview && method === "POST") return reviewClip(request, { id: clipReview[1] });

  const clip = pathname.match(/^\/api\/clips\/([^/]+)$/);
  if (clip && method === "GET") return getClip(request, { id: clip[1] });

  const media = pathname.match(/^\/api\/media\/([^/]+)\/([^/]+)$/);
  if (media && method === "GET") {
    return getMedia(request, { kind: media[1], filename: media[2] });
  }

  return null;
}

async function toWebRequest(req) {
  const host = req.headers.host ?? `127.0.0.1:${BACKEND_PORT}`;
  const url = `http://${host}${req.url ?? "/"}`;
  const method = req.method ?? "GET";
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (!value) continue;
    headers.set(key, Array.isArray(value) ? value.join(", ") : value);
  }

  const init = { method, headers };
  if (method !== "GET" && method !== "HEAD") {
    Object.assign(init, {
      body: Readable.toWeb(req),
      duplex: "half",
    });
  }
  return new Request(url, init);
}

async function writeResponse(res, response, origin = "") {
  res.statusCode = response.status;
  response.headers.forEach((value, key) => {
    res.setHeader(key, value);
  });
  for (const [key, value] of Object.entries(corsHeaders(origin))) {
    res.setHeader(key, value);
  }
  if (!response.body) {
    res.end();
    return;
  }
  Readable.fromWeb(response.body).pipe(res);
}

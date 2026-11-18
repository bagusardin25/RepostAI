import { json } from "../lib/http.js";
import { isPreviewRequest } from "../lib/sandbox.js";
import {
  addDirectorRule,
  deleteDirectorRule,
  directorCalls,
  directorHistory,
  directorMemoryView,
  directorStatus,
  sendDirectorMessage,
} from "../pipeline/claude/director.js";

function limitFrom(request, fallback, max = 200) {
  const value = Number(new URL(request.url).searchParams.get("limit"));
  return Number.isFinite(value) && value >= 1 ? Math.min(max, Math.floor(value)) : fallback;
}

// GET /api/director · /history · /memory · /calls
export async function GET(request) {
  const preview = isPreviewRequest(request);
  const path = new URL(request.url).pathname.replace(/\/$/, "");

  if (path.endsWith("/history")) {
    return json({ messages: await directorHistory({ limit: limitFrom(request, 40), includeSandbox: preview }) });
  }
  if (path.endsWith("/memory")) return json(await directorMemoryView({ includeSandbox: preview }));
  if (path.endsWith("/calls")) return json({ calls: await directorCalls({ limit: limitFrom(request, 20) }) });
  return json(await directorStatus({ includeSandbox: preview }));
}

async function readBody(request) {
  try {
    const body = await request.json();
    return body && typeof body === "object" && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

// POST /api/director/messages { text } · /rules { text, kind, platform, scope }
export async function POST(request) {
  const sandbox = isPreviewRequest(request);
  const path = new URL(request.url).pathname.replace(/\/$/, "");
  const body = await readBody(request);
  if (!body) return json({ error: "Invalid JSON body" }, 400);

  if (path.endsWith("/messages")) {
    try {
      const { messageId } = await sendDirectorMessage(body.text, { sandbox });
      return json({ ok: true, queued: true, messageId }, 202);
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : "Could not send the message" }, error?.status ?? 400);
    }
  }

  if (path.endsWith("/rules")) {
    try {
      const memory = await addDirectorRule(
        { text: body.text, kind: body.kind, platform: body.platform, scope: body.scope },
        { sandbox },
      );
      return json({ memory });
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : "Could not add the rule" }, error?.status ?? 400);
    }
  }

  return json({ error: "Not found" }, 404);
}

// DELETE /api/director/rules/:id
export async function DELETE(request, params) {
  const memory = await deleteDirectorRule(params.id, { sandbox: isPreviewRequest(request) });
  return json({ memory });
}

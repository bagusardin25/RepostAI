import { OPERATOR_ONLY, isOperator } from "../lib/access.js";
import { json } from "../lib/http.js";
import { getWatchState, pollWatch, saveWatchConfig } from "../pipeline/watch.js";

export async function GET() {
  return json({ watch: await getWatchState() });
}

// One channel watch serves the whole desk, and each new upload costs a Mind turn, so only the
// operator sets it or polls it.
export async function POST(request) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/$/, "") || "/";

  if (!isOperator(request)) return json({ error: OPERATOR_ONLY }, 403);

  if (path.endsWith("/poll")) {
    const result = await pollWatch({ force: true });
    return json({ watch: result });
  }

  let body = {};
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  try {
    const watch = await saveWatchConfig({
      channelUrl: body.channelUrl,
      enabled: body.enabled === true,
    });
    if (watch.enabled) {
      const polled = await pollWatch({ force: false });
      return json({ watch: polled });
    }
    return json({ watch });
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "Could not save watch config" }, 400);
  }
}

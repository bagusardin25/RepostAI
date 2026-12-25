import { getDb } from "../db/client.js";
import { json } from "../lib/http.js";
import { claudeConfigured, getLastAuthError } from "../pipeline/claude/client.js";
import { claudeConfig } from "../pipeline/claude/config.js";
import { directorProvider } from "../pipeline/claude/director.js";
import { mindsConfigured, mindsHealthCached } from "../pipeline/minds/client.js";
import { capabilitiesForHealth, ffmpegCapabilities } from "../pipeline/edit/probe.js";
import { videoKitConfigured } from "../pipeline/edit/videokit.js";
import { ffmpegPathInfo } from "../pipeline/ffmpeg.js";
import { skillsHealth } from "../pipeline/skills/registry.js";
import { BACKEND_PORT, FRONTEND_PORT } from "../lib/ports.js";

// Never calls the Claude API: it reports what is configured and the last authentication error seen.
export async function GET() {
  let db = false;
  try {
    await getDb();
    db = true;
  } catch {
    db = false;
  }

  const caps = await ffmpegCapabilities().catch(() => null);
  const ffmpeg = capabilitiesForHealth(caps);
  const binary = ffmpegPathInfo();
  const config = claudeConfig();
  const configured = claudeConfigured();
  const authError = getLastAuthError();
  const kitDir = process.env.VIDEO_KIT_DIR?.trim() || null;
  const skills = await skillsHealth().catch((error) => ({
    count: 0,
    builtin: 0,
    user: 0,
    errors: [String(error?.message ?? error)],
  }));

  return json({
    ok: db,
    db,
    ports: {
      frontend: FRONTEND_PORT,
      backend: BACKEND_PORT,
    },
    ffmpeg: {
      ...ffmpeg,
      // A FFMPEG_PATH that names no file is ignored; say so instead of silently using another binary.
      ...(binary.ignoredRequested ? { note: `FFMPEG_PATH points at no file, so ${binary.source ?? "no ffmpeg"} is used instead.` } : {}),
    },
    claude: {
      configured,
      ok: configured && !authError,
      model: config.model,
      fallbacks: config.fallbacks,
      error: authError ? authError.message : null,
    },
    director: { provider: directorProvider() },
    minds: mindsConfigured() ? await mindsHealthCached() : { configured: false, ok: false },
    videoKit: {
      configured: videoKitConfigured(),
      ok: videoKitConfigured(),
      dir: kitDir,
    },
    skills,
  });
}

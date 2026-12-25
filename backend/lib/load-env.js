import fs from "node:fs";
import path from "node:path";

// Reads .env files into process.env. server.js imports this module before every other module, so values such as
// DEFAULT_SKILL_ID or FFMPEG_THREADS, which other modules read once when they load, are already in place.
// A variable that is already set in the environment is never overwritten.
export function loadEnvFiles(cwd = process.cwd(), env = process.env) {
  const files = [
    path.join(cwd, ".env.local"),
    path.join(cwd, ".env"),
    path.join(cwd, "frontend", ".env.local"),
    path.join(cwd, "frontend", ".env"),
  ];
  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      const value = trimmed.slice(eq + 1).trim();
      if (!env[key]) env[key] = value;
    }
  }
}

loadEnvFiles();

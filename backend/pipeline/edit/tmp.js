import fs from "node:fs";
import path from "node:path";
import { dataRoot } from "../../lib/paths.js";

/** Where render and planning temp folders live: RENDER_TMP_DIR or <data>/tmp. */
export function tmpRoot() {
  return process.env.RENDER_TMP_DIR || path.join(dataRoot(), "tmp");
}

/** Makes one fresh temp folder (e.g. `render-<clip>-XXXXXX`) under the temp root. */
export function makeTempDir(prefix) {
  const root = tmpRoot();
  fs.mkdirSync(root, { recursive: true });
  const safe = String(prefix).replace(/[^A-Za-z0-9._-]+/g, "_");
  return fs.mkdtempSync(path.join(root, safe));
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Removes a folder; Windows may hold files for a moment (EBUSY), so it tries 3 times, 200 ms apart. Never throws. */
export async function removeTempDir(dir, { tries = 3, delayMs = 200 } = {}) {
  if (!dir) return true;
  for (let attempt = 1; attempt <= tries; attempt += 1) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return true;
    } catch {
      if (attempt < tries) await wait(delayMs);
    }
  }
  return !fs.existsSync(dir);
}

/** Removes `render-*` and `plan-*` folders older than `maxAgeMs` (default 1 h). Returns the names removed. */
export async function sweepTempDirs(maxAgeMs = 3_600_000, { now = Date.now() } = {}) {
  const root = tmpRoot();
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const removed = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^(render|plan)-/.test(entry.name)) continue;
    const full = path.join(root, entry.name);
    let age;
    try {
      age = now - fs.statSync(full).mtimeMs;
    } catch {
      continue;
    }
    if (age >= maxAgeMs && (await removeTempDir(full))) removed.push(entry.name);
  }
  return removed;
}

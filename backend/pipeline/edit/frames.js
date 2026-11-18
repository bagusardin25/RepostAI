import fs from "node:fs";
import path from "node:path";
import { ffmpegCapabilities, probeMedia } from "./probe.js";
import { runFfmpegIn } from "./run.js";

/** Even output size whose longest side is `longSide` (SPEC §B.4). */
export function frameSize(width, height, longSide) {
  const scale = longSide / Math.max(width, height);
  const even = (v) => Math.max(2, Math.round((v * scale) / 2) * 2);
  return { width: even(width), height: even(height) };
}

/** ffmpeg arguments for one frame: input seeking, one scaled JPEG, optional grid lines. */
export function frameArgs({ sourcePath, t, size, grid, outName }) {
  const filters = [`scale=${size.width}:${size.height}:flags=bicubic`];
  if (grid) filters.push("drawgrid=w=iw/4:h=ih/4:t=1:c=white@0.35");
  return ["-ss", String(Math.max(0, Math.round(t * 1000) / 1000)), "-i", sourcePath, "-frames:v", "1", "-vf", filters.join(","), "-q:v", "5", outName];
}

/**
 * Extracts still frames of the source for the Claude vision calls. One ffmpeg run per frame (input seeking),
 * all through the shared limiter. Frames land in `outDir` (a planning temp dir the caller deletes).
 * @returns {Promise<{ path: string, t: number, label: string, width: number, height: number }[]>}
 */
export async function extractFrames(sourcePath, times, { longSide = 512, grid = false, outDir, labelPrefix = "frame", source = null } = {}) {
  if (!outDir) throw new Error("extractFrames needs an output folder");
  fs.mkdirSync(outDir, { recursive: true });
  const caps = await ffmpegCapabilities();
  const info = source ?? (await probeMedia(sourcePath));
  const size = frameSize(info.width, info.height, longSide);
  const useGrid = Boolean(grid) && caps.filters.drawgrid === true;
  const jobs = times.map(async (t, k) => {
    const name = `${labelPrefix}-${String(k).padStart(2, "0")}.jpg`;
    await runFfmpegIn(outDir, frameArgs({ sourcePath: path.resolve(sourcePath), t, size, grid: useGrid, outName: name }), { timeoutMs: 60_000 });
    const full = path.join(outDir, name);
    if (!fs.existsSync(full)) throw new Error(`Frame at ${t}s could not be extracted`);
    return { path: full, t, label: `${labelPrefix} ${k + 1} at ${t.toFixed(1)} s`, width: size.width, height: size.height };
  });
  return Promise.all(jobs);
}

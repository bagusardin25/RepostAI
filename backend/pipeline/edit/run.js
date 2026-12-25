import { runFfmpeg } from "../ffmpeg.js";

function positiveInt(value, fallback) {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** Threads per ffmpeg run (same variable and default as pipeline/ffmpeg.js). */
export function ffmpegThreads() {
  return String(positiveInt(process.env.FFMPEG_THREADS, 2));
}

/** Flags every edit-engine run starts with. */
export function baseArgs() {
  return ["-hide_banner", "-nostdin", "-y", "-filter_threads", ffmpegThreads()];
}

/**
 * Arguments that hand a filter graph file to ffmpeg: `-/filter_complex <file>` from ffmpeg 7,
 * `-filter_complex_script <file>` before that (5.1 and 6.1 have no `-/` syntax).
 */
export function graphFlag(caps, file) {
  const major = Number(caps?.major ?? 0);
  return major >= 7 ? ["-/filter_complex", file] : ["-filter_complex_script", file];
}

/**
 * Runs ffmpeg with `cwd` as the working directory, through the shared limiter. Relative file names
 * inside filter graphs resolve against `cwd`, so graphs never hold absolute Windows paths.
 * By default a non-zero exit throws an Error carrying `stderr` and the last lines of it in the message.
 * `allowFail` returns `{ stdout, stderr, code }` instead (ffmpeg exits 1 for `-i file` with no output).
 * `plain` skips the standard flags (used by the version and filter probes).
 */
export async function runFfmpegIn(cwd, args, { timeoutMs = 120_000, allowFail = false, plain = false } = {}) {
  const full = plain ? args : [...baseArgs(), ...args];
  try {
    // child_process wants a whole number of milliseconds (a clip length like 12.4 s gave 210933.6)
    const { stdout, stderr } = await runFfmpeg(full, Math.ceil(timeoutMs), { cwd: cwd ?? undefined });
    return { stdout: String(stdout ?? ""), stderr: String(stderr ?? ""), code: 0 };
  } catch (error) {
    const stderr = String(error?.stderr ?? "");
    const stdout = String(error?.stdout ?? "");
    if (allowFail && !error?.killed && error?.code !== "ENOENT") {
      return { stdout, stderr, code: typeof error?.code === "number" ? error.code : 1 };
    }
    const tail = stderr.trim().split(/\r?\n/).slice(-6).join("\n");
    const wrapped = new Error(`ffmpeg failed${error?.killed ? " (timed out)" : ""}: ${tail || error?.message || "unknown error"}`);
    wrapped.stderr = stderr;
    wrapped.stdout = stdout;
    wrapped.code = error?.code;
    throw wrapped;
  }
}

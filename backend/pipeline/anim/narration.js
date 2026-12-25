import { elevenLabsConfig, speak } from "../../lib/elevenlabs.js";
import { FPS } from "./library.js";

// Animated shorts with a narrator (ElevenLabs). Each scene's line is spoken; the scene then lasts as long as its line
// plus a breath, the captions use the spoken word times, and the characters' mouths move only while their line plays.

export const LEAD_SEC = 0.3; // silence before a line starts in its scene
export const TAIL_SEC = 0.35; // after it ends
export const MIN_SCENE_SEC = 2;
export const MAX_SCENE_SEC = 12;

const r4 = (x) => Math.round(x * 10000) / 10000;
const grid = (t) => Math.round(t * FPS) / FPS;

/**
 * Lays the scenes over spoken lines. `spoken[i] = { file, words: [{ text, start, end }], durationSec }` for scene i.
 * Returns a new short with retimed scenes (each with `talk: [from, to]`), `durationSec` and `narration`. Pure.
 */
export function retimeForNarration(short, spoken, meta = {}) {
  let cursor = 0;
  const words = [];
  const lines = [];
  const scenes = short.scenes.map((scene, i) => {
    const line = spoken[i];
    const len = Math.min(MAX_SCENE_SEC, Math.max(MIN_SCENE_SEC, (line?.durationSec ?? 0) + LEAD_SEC + TAIL_SEC));
    const start = r4(grid(cursor));
    cursor += len;
    const end = r4(grid(cursor));
    const offset = r4(start + LEAD_SEC);
    if (line) {
      lines.push({ id: scene.id, file: line.file, offsetSec: offset, durationSec: line.durationSec });
      for (const w of line.words) {
        const a = r4(offset + w.start);
        const b = r4(Math.min(end - 0.02, offset + w.end));
        if (b > a) words.push({ i: words.length, text: w.text, start: a, end: b, cue: i });
      }
    }
    return { ...scene, start, end, talk: line ? [offset, r4(Math.min(end, offset + line.durationSec))] : null };
  });
  return {
    ...short,
    scenes,
    durationSec: scenes[scenes.length - 1].end,
    narration: { provider: "elevenlabs", voiceId: meta.voiceId ?? null, model: meta.model ?? null, characters: meta.characters ?? 0, lines, words },
  };
}

/** Speaks every line (cached lines cost nothing) and retimes the short. `speakImpl` is for tests. */
export async function narrateShort(short, { speakImpl = speak, env = process.env, log = () => {} } = {}) {
  const cfg = elevenLabsConfig(env);
  if (!cfg.configured && speakImpl === speak) throw new Error("Narration needs ElevenLabs: set ELEVENLABS_API_KEY.");
  const spoken = [];
  let characters = 0;
  for (const scene of short.scenes) {
    const result = await speakImpl(scene.line, { env });
    characters += result.characters ?? 0;
    spoken.push(result);
    log(`${scene.id}: ${result.durationSec.toFixed(1)} s${result.cached ? " (cached)" : ""}`);
  }
  return retimeForNarration(short, spoken, { voiceId: cfg.voiceId, model: cfg.model, characters });
}

/**
 * ffmpeg arguments that put the spoken lines, each at its offset, under the silent animation as its sound track
 * (video copied, not re-encoded). Run with cwd anywhere: paths are absolute input files. Pure.
 */
export function narrationMuxArgs(short, animPath, outPath) {
  const lines = short.narration?.lines ?? [];
  if (lines.length === 0) throw new Error("This short has no narration");
  const inputs = ["-i", animPath, ...lines.flatMap((l) => ["-i", l.file])];
  const parts = lines.map((l, k) => {
    const ms = Math.round(l.offsetSec * 1000);
    return `[${k + 1}:a]aformat=sample_rates=48000:channel_layouts=stereo,adelay=${ms}|${ms}[n${k}]`;
  });
  const mix = `${lines.map((_, k) => `[n${k}]`).join("")}amix=inputs=${lines.length}:normalize=0:dropout_transition=0,apad,atrim=end=${short.durationSec}[voice]`;
  return [...inputs, "-filter_complex", `${parts.join(";")};${mix}`, "-map", "0:v", "-map", "[voice]", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-t", String(short.durationSec), outPath];
}

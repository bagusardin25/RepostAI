import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dataRoot } from "./paths.js";

// ElevenLabs text to speech for RepostAI narration. The key comes from ELEVENLABS_API_KEY in the process
// environment only; it is never logged, stored or returned. Each line is cached by its text and voice settings,
// so a re-render spends no credits. `with-timestamps` gives character times, turned into word times for captions.

const BASE = "https://api.elevenlabs.io";
export const DEFAULT_VOICE_ID = "pqHfZKP75CvOlQylNhV4"; // "Bill", a premade voice (premade voices work on the free tier)
export const DEFAULT_MODEL = "eleven_multilingual_v2";

export function elevenLabsConfig(env = process.env) {
  return {
    configured: Boolean(env.ELEVENLABS_API_KEY),
    voiceId: String(env.ELEVENLABS_VOICE_ID ?? "").trim() || DEFAULT_VOICE_ID,
    model: String(env.ELEVENLABS_MODEL ?? "").trim() || DEFAULT_MODEL,
    language: String(env.ELEVENLABS_LANGUAGE ?? "").trim() || null,
    speed: Math.min(1.2, Math.max(0.7, Number(env.ELEVENLABS_SPEED) || 1)),
  };
}

export class ElevenLabsError extends Error {
  constructor(message, status = null) {
    super(message);
    this.name = "ElevenLabsError";
    this.status = status;
  }
}

function redact(text, key) {
  let out = String(text ?? "");
  if (key) out = out.split(key).join("<key>");
  return out.replace(/sk_[A-Za-z0-9]{20,}/g, "<key>");
}

async function request(pathname, { method = "GET", body = null, fetchImpl = globalThis.fetch, env = process.env, tries = 3 } = {}) {
  const key = env.ELEVENLABS_API_KEY;
  if (!key) throw new ElevenLabsError("ElevenLabs is not configured: set ELEVENLABS_API_KEY.");
  let last = null;
  for (let attempt = 0; attempt < tries; attempt += 1) {
    try {
      const res = await fetchImpl(`${BASE}${pathname}`, {
        method,
        headers: { "xi-api-key": key, "Content-Type": "application/json", Accept: "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      if (!res.ok) {
        // 4xx are final (bad voice, no credits, refused); 5xx and 429 are retried
        const error = new ElevenLabsError(`ElevenLabs ${res.status}: ${redact(text, key).slice(0, 300)}`, res.status);
        if (res.status < 500 && res.status !== 429) throw error;
        last = error;
      } else {
        return JSON.parse(text);
      }
    } catch (error) {
      if (error instanceof ElevenLabsError && error.status && error.status < 500 && error.status !== 429) throw error;
      last = error instanceof ElevenLabsError ? error : new ElevenLabsError(`ElevenLabs request failed: ${redact(error?.message, key).slice(0, 200)}`);
    }
    await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
  }
  throw last;
}

/** Credits used and left this month: `{ tier, used, limit, left, resetsAt }`. */
export async function elevenLabsCredits(opts = {}) {
  const s = await request("/v1/user/subscription", opts);
  const used = Number(s.character_count) || 0;
  const limit = Number(s.character_limit) || 0;
  return { tier: s.tier ?? null, used, limit, left: Math.max(0, limit - used), resetsAt: s.next_character_count_reset_unix ? new Date(s.next_character_count_reset_unix * 1000).toISOString() : null };
}

/**
 * Character alignment -> words `[{ text, start, end }]` (seconds). Spaces and line breaks split words; a word's
 * time runs from its first character's start to its last character's end.
 */
export function alignmentWords(alignment) {
  const chars = alignment?.characters ?? [];
  const starts = alignment?.character_start_times_seconds ?? [];
  const ends = alignment?.character_end_times_seconds ?? [];
  const words = [];
  let cur = null;
  chars.forEach((ch, i) => {
    if (/\s/.test(ch)) {
      if (cur) words.push(cur);
      cur = null;
      return;
    }
    if (!cur) cur = { text: "", start: Number(starts[i]) || 0, end: Number(ends[i]) || 0 };
    cur.text += ch;
    cur.end = Number(ends[i]) || cur.end;
  });
  if (cur) words.push(cur);
  return words.map((w) => ({ ...w, start: Math.round(w.start * 1000) / 1000, end: Math.round(w.end * 1000) / 1000 }));
}

export function voiceCacheDir() {
  return path.join(dataRoot(), "cache", "voice");
}

/** Cache key of one line: text and every setting that changes the audio. */
export function speechKey(text, cfg) {
  return crypto.createHash("sha256").update(JSON.stringify([text, cfg.voiceId, cfg.model, cfg.language, cfg.speed])).digest("hex").slice(0, 24);
}

/**
 * Speaks one line. Returns `{ file, words, durationSec, cached, characters }`; `file` is an mp3 in the voice cache.
 * `characters` is what the call cost (0 when cached).
 */
export async function speak(text, { env = process.env, fetchImpl, dir = voiceCacheDir() } = {}) {
  const cfg = elevenLabsConfig(env);
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!clean) throw new ElevenLabsError("Nothing to say");
  const key = speechKey(clean, cfg);
  const mp3 = path.join(dir, `${key}.mp3`);
  const meta = path.join(dir, `${key}.json`);
  if (fs.existsSync(mp3) && fs.existsSync(meta)) {
    const saved = JSON.parse(fs.readFileSync(meta, "utf8"));
    return { file: mp3, words: saved.words, durationSec: saved.durationSec, cached: true, characters: 0 };
  }
  const body = {
    text: clean,
    model_id: cfg.model,
    voice_settings: { stability: 0.5, similarity_boost: 0.75, style: 0, use_speaker_boost: true, speed: cfg.speed },
    ...(cfg.language ? { language_code: cfg.language } : {}),
  };
  const res = await request(`/v1/text-to-speech/${encodeURIComponent(cfg.voiceId)}/with-timestamps?output_format=mp3_44100_128`, { method: "POST", body, fetchImpl, env });
  if (!res?.audio_base64) throw new ElevenLabsError("ElevenLabs returned no audio");
  const words = alignmentWords(res.alignment ?? res.normalized_alignment);
  const durationSec = words.length ? words[words.length - 1].end : 0;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(mp3, Buffer.from(res.audio_base64, "base64"));
  fs.writeFileSync(meta, JSON.stringify({ text: clean, voiceId: cfg.voiceId, model: cfg.model, words, durationSec }, null, 1));
  return { file: mp3, words, durationSec, cached: false, characters: clean.length };
}

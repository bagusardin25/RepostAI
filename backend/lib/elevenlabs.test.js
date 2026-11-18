import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { alignmentWords, DEFAULT_MODEL, DEFAULT_VOICE_ID, elevenLabsConfig, elevenLabsCredits, speak, speechKey } from "./elevenlabs.js";

const KEY = "sk_testtesttesttesttesttest1234";
const ENV = { ELEVENLABS_API_KEY: KEY };

function alignmentOf(text, perChar = 0.06) {
  const chars = [...text];
  return { characters: chars, character_start_times_seconds: chars.map((_, i) => i * perChar), character_end_times_seconds: chars.map((_, i) => (i + 1) * perChar) };
}

function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    const { status = 200, body } = await handler(url, init, calls.length);
    return { ok: status < 300, status, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) };
  };
  fn.calls = calls;
  return fn;
}

describe("ElevenLabs", () => {
  it("reads its settings from the environment with safe defaults", () => {
    assert.deepEqual(elevenLabsConfig({}), { configured: false, voiceId: DEFAULT_VOICE_ID, model: DEFAULT_MODEL, language: null, speed: 1 });
    const cfg = elevenLabsConfig({ ...ENV, ELEVENLABS_VOICE_ID: "v1", ELEVENLABS_MODEL: "eleven_v4", ELEVENLABS_LANGUAGE: "zh", ELEVENLABS_SPEED: "3" });
    assert.equal(cfg.configured, true);
    assert.equal(cfg.voiceId, "v1");
    assert.equal(cfg.speed, 1.2);
  });

  it("turns character times into word times", () => {
    const words = alignmentWords(alignmentOf("Hi there, cat."));
    assert.deepEqual(words.map((w) => w.text), ["Hi", "there,", "cat."]);
    assert.equal(words[0].start, 0);
    assert.equal(words[0].end, 0.12);
    assert.equal(words[2].start, 0.6);
  });

  it("speaks a line with timestamps, caches it, and sends the key only in the header", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-voice-"));
    try {
      const fetchImpl = fakeFetch((url, init) => {
        const body = JSON.parse(init.body);
        return { body: { audio_base64: Buffer.from("ID3fake").toString("base64"), alignment: alignmentOf(body.text) } };
      });
      const first = await speak("Your cat is not rude.", { env: ENV, fetchImpl, dir });
      assert.equal(first.cached, false);
      assert.equal(first.characters, 21);
      assert.equal(first.words.length, 5);
      assert.ok(first.durationSec > 1);
      assert.equal(fs.readFileSync(first.file, "utf8"), "ID3fake");
      const call = fetchImpl.calls[0];
      assert.match(call.url, new RegExp(`/v1/text-to-speech/${DEFAULT_VOICE_ID}/with-timestamps\\?output_format=mp3_44100_128$`));
      assert.equal(call.init.headers["xi-api-key"], KEY);
      assert.equal(call.init.body.includes(KEY), false);
      assert.equal(JSON.parse(call.init.body).model_id, DEFAULT_MODEL);
      assert.equal(fs.readFileSync(first.file.replace(/\.mp3$/, ".json"), "utf8").includes(KEY), false);

      const again = await speak("Your  cat is not rude.", { env: ENV, fetchImpl, dir });
      assert.equal(again.cached, true);
      assert.equal(again.characters, 0);
      assert.equal(fetchImpl.calls.length, 1);
      assert.notEqual(speechKey("a", elevenLabsConfig(ENV)), speechKey("a", elevenLabsConfig({ ...ENV, ELEVENLABS_VOICE_ID: "other" })));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails clearly without a key, never retries a 4xx, and keeps the key out of errors", async () => {
    await assert.rejects(speak("hello", { env: {}, fetchImpl: fakeFetch(() => ({ body: {} })) }), /ELEVENLABS_API_KEY/);
    const fetchImpl = fakeFetch(() => ({ status: 401, body: `invalid key ${KEY}` }));
    await assert.rejects(speak("hello", { env: ENV, fetchImpl, dir: os.tmpdir() }), (error) => error.status === 401 && !error.message.includes(KEY) && error.message.includes("<key>"));
    assert.equal(fetchImpl.calls.length, 1);
  });

  it("retries a server error and reads the credits left", async () => {
    const fetchImpl = fakeFetch((url, init, n) => (n === 1 ? { status: 503, body: "busy" } : { body: { tier: "free", character_count: 1200, character_limit: 10000, next_character_count_reset_unix: 1767225600 } }));
    const credits = await elevenLabsCredits({ env: ENV, fetchImpl });
    assert.deepEqual(credits, { tier: "free", used: 1200, limit: 10000, left: 8800, resetsAt: "2026-01-01T00:00:00.000Z" });
    assert.equal(fetchImpl.calls.length, 2);
  });
});

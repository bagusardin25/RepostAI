import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { MUSIC_MOODS } from "../anim/library.js";
import { creditsMarkdown, listSounds, parseSoundId, resolveSound } from "../edit/sounds.js";
import { libraryEntry, mergeIndex, museScorePath, musicForMood, MUSIC_LICENCE } from "./library.js";
import { arrange, BARS, MOODS, trackMusicXml, trackSeconds, TRACKS } from "./score.js";

describe("music: scores", () => {
  it("has one original track per short mood", () => {
    assert.deepEqual([...MOODS].sort(), [...MUSIC_MOODS].sort());
    assert.equal(new Set(TRACKS.map((t) => t.id)).size, TRACKS.length);
  });

  for (const track of TRACKS) {
    it(`${track.id}: every bar of every part fills 4/4, and the score is deterministic`, () => {
      const parts = arrange(track);
      for (const { part, bars } of parts) {
        assert.equal(bars.length, BARS, part.name);
        bars.forEach((bar, b) => assert.equal(bar.reduce((n, e) => n + e.dur, 0), 16, `${part.name} bar ${b + 1}`));
        for (const e of bars.flat()) for (const p of e.pitches ?? []) assert.ok(p >= 28 && p <= 100, `${part.name} pitch ${p}`);
      }
      const xml = trackMusicXml(track);
      assert.equal(xml, trackMusicXml(track));
      assert.match(xml, /<score-partwise version="4.0">/);
      assert.equal((xml.match(/<part id=/g) ?? []).length, track.parts.length);
      assert.equal((xml.match(/<measure /g) ?? []).length, track.parts.length * BARS);
      assert.match(xml, new RegExp(`<sound tempo="${track.bpm}"/>`));
      for (const part of track.parts) assert.match(xml, new RegExp(`<midi-program>${part.program}</midi-program>`));
      assert.ok(trackSeconds(track) > 30, "longer than a short, so a short never loops");
    });
  }
});

describe("music: library", () => {
  const track = TRACKS[0];

  it("writes video-kit style entries with a free-to-use licence and merges by id", () => {
    const entry = libraryEntry(track, { file: `${track.id}.m4a`, length: 91.4 });
    assert.equal(entry.id, track.id);
    assert.equal(entry.attribution_required, false);
    assert.equal(entry.licence, MUSIC_LICENCE);
    assert.match(entry.licence, /MuseScore Studio/);
    const merged = mergeIndex({ sounds: [{ id: "mine", file: "mine.wav" }, { id: track.id, file: "old.wav" }] }, [entry]);
    assert.deepEqual(merged.sounds.map((s) => s.id), [track.id, "mine"].sort());
    assert.equal(merged.sounds.find((s) => s.id === track.id).file, `${track.id}.m4a`);
  });

  it("finds MuseScore from MUSESCORE_PATH first", () => {
    assert.equal(museScorePath({ MUSESCORE_PATH: "X:/ms/MuseScore4.exe" }), "X:/ms/MuseScore4.exe");
  });

  it("serves rendered tracks as ms: sounds, with credits, and only when the file is there", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-music-"));
    const before = process.env.MUSIC_DIR;
    process.env.MUSIC_DIR = dir;
    try {
      assert.equal(musicForMood(track.mood, dir), null);
      fs.writeFileSync(path.join(dir, `${track.id}.m4a`), "x");
      fs.writeFileSync(path.join(dir, "sounds.json"), JSON.stringify({ sounds: [libraryEntry(track, { file: `${track.id}.m4a`, length: 91.4 })] }));
      assert.equal(musicForMood(track.mood, dir), `ms:${track.id}`);
      assert.equal(musicForMood("nope", dir), null);
      assert.deepEqual(parseSoundId(`ms:${track.id}`), { prefix: "ms", name: track.id, region: null, full: `ms:${track.id}` });
      const info = await resolveSound(`ms:${track.id}`);
      assert.equal(info.origin, "musescore");
      assert.equal(info.path, path.join(dir, `${track.id}.m4a`));
      assert.equal(info.dur, 91.4);
      assert.ok((await listSounds()).some((s) => s.id === `ms:${track.id}`));
      const credits = creditsMarkdown({ title: "t", platform: "tiktok", fileName: "a.mp4", renderedAt: "2026-11-18", used: [{ sound: info, at: 0 }] });
      assert.match(credits, /MuseScore Studio/);
      fs.rmSync(path.join(dir, `${track.id}.m4a`));
      assert.equal(await resolveSound(`ms:${track.id}`), null);
    } finally {
      if (before === undefined) delete process.env.MUSIC_DIR;
      else process.env.MUSIC_DIR = before;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

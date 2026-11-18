import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { validate } from "../../lib/json-schema.js";
import { setClaudeClientForTests } from "../claude/client.js";
import { createFakeClaude } from "../claude/fake.js";
import { getSkill } from "../skills/registry.js";
import { buildShortEdl, shortPreset, shortSfx, shortWords } from "./edl.js";
import { kitCommand, pageFiles, shortTimeline } from "./kit.js";
import { BACKDROPS, CHARACTERS, LIMITS, POSES, PROPS, TEMPLATES } from "./library.js";
import { animatedShortsEnabled, copyMarkdown, planAndBoard } from "./make-short.js";
import { LEAD_SEC, narrateShort, narrationMuxArgs, retimeForNarration } from "./narration.js";
import {
  cutText, heuristicShortPlan, normalizeShortPlan, planShort, readingSec, shortPlanSchema, shortRequest, splitScript, timeScenes,
} from "./plan.js";
import { SAMPLE_SHORT_PLAN } from "./test-fixtures.js";

const PAGE = fileURLToPath(new URL("../../anim/page/", import.meta.url));
const toon = fs.readFileSync(path.join(PAGE, "toon.js"), "utf8");
const scenes = fs.readFileSync(path.join(PAGE, "scenes.js"), "utf8");
const kitRig = ["stand", "look", "lookDown", "bow", "point", "wave", "sit", "cheer"];
const SCRIPT = "Cats knock things off tables for a reason. It is not just to annoy you. They are testing how the world works, like tiny scientists. Plus, it gets your attention every time. So next time, move the glass. Follow for more cat facts!";
const edlSchema = JSON.parse(fs.readFileSync(new URL("../../schemas/edl.schema.json", import.meta.url), "utf8"));

describe("animated shorts: the library and the page agree", () => {
  it("draws every template, character, backdrop and prop the Director may pick", () => {
    for (const t of TEMPLATES) assert.match(scenes, new RegExp(`\\n  ${t}\\(s, a, u, t\\)`), `template ${t}`);
    for (const c of CHARACTERS) assert.match(toon, new RegExp(`\\b${c}: \\{ legs`), `character ${c}`);
    for (const b of BACKDROPS) assert.match(toon, new RegExp(`\\n    ${b}\\(t, fy\\)`), `backdrop ${b}`);
    for (const p of PROPS.filter((x) => x !== "none")) assert.match(toon, new RegExp(`\\n    ${p}\\(x, y, s\\)`), `prop ${p}`);
    for (const p of POSES.filter((x) => !kitRig.includes(x))) assert.match(toon, new RegExp(`S\\.poses\\.${p} =`), `pose ${p}`);
  });

  it("the schema's enums are the library's", () => {
    const s = shortPlanSchema().properties.scenes.items.properties;
    assert.deepEqual(s.template.enum, TEMPLATES);
    assert.deepEqual(s.character.enum, CHARACTERS);
    assert.deepEqual(s.backdrop.enum, BACKDROPS);
    assert.deepEqual(s.poses.items.enum, POSES);
    assert.deepEqual(s.prop.enum, PROPS);
  });

  it("the page never uses Math.random or the clock (render must be pure)", () => {
    for (const text of [toon, scenes]) assert.doesNotMatch(text, /Math\.random|Date\.now|performance\.now|new Date/);
  });
});

describe("animated shorts: plan", () => {
  it("normalizes a Claude plan: hook first, outro last, 20-30 s, scenes 2-8 s and contiguous", () => {
    const short = normalizeShortPlan(SAMPLE_SHORT_PLAN, { topic: "cats" });
    assert.equal(short.scenes[0].template, "hook");
    assert.equal(short.scenes.at(-1).template, "outro");
    assert.ok(short.durationSec >= LIMITS.minTotalSec && short.durationSec <= LIMITS.maxTotalSec, String(short.durationSec));
    short.scenes.forEach((s, i) => {
      assert.ok(s.end - s.start >= LIMITS.minSceneSec - 0.05 && s.end - s.start <= LIMITS.maxSceneSec + 0.05);
      if (i > 0) assert.equal(s.start, short.scenes[i - 1].end);
      assert.equal(Math.abs(Math.round(s.end * 30) - s.end * 30) < 0.31, true);
    });
    assert.equal(short.scenes[3].partner, "pip");
    assert.deepEqual(short.scenes[3].left, { label: "On the edge", prop: "cross" });
    assert.equal(short.scenes[2].items.length, 3);
    assert.equal(short.skillId, "hype-reel");
    assert.equal(short.planner, "claude");
  });

  it("replaces unknown values, cuts long texts, drops empty lines and turns a thin list into explain", () => {
    const raw = structuredClone(SAMPLE_SHORT_PLAN);
    raw.scenes[1].character = "mickey";
    raw.scenes[1].backdrop = "springfield";
    raw.scenes[1].poses = ["dab", "point"];
    raw.scenes[1].prop = "lightsaber";
    raw.scenes[1].text = "This label is far too long to fit on the screen at all";
    raw.scenes[2].items = [{ icon: "coin", label: "Only one" }];
    raw.scenes.splice(4, 0, { ...raw.scenes[4], line: "   " });
    raw.skillId = "anything";
    const short = normalizeShortPlan(raw);
    assert.equal(short.scenes.length, 6);
    assert.equal(short.scenes[1].character, "juno"); // odd scene default
    assert.equal(short.scenes[1].backdrop, "studio");
    assert.deepEqual(short.scenes[1].poses, ["point"]);
    assert.equal(short.scenes[1].prop, "none");
    assert.ok(short.scenes[1].text.length <= LIMITS.textChars);
    assert.equal(short.scenes[2].template, "explain");
    assert.equal(short.skillId, "clean-default");
  });

  it("keeps at most 7 scenes (the last one stays the outro) and refuses fewer than 4", () => {
    const raw = structuredClone(SAMPLE_SHORT_PLAN);
    raw.scenes = [...raw.scenes.slice(0, 5), ...raw.scenes.slice(1, 5), raw.scenes[5]];
    const short = normalizeShortPlan(raw);
    assert.equal(short.scenes.length, 7);
    assert.match(short.scenes.at(-1).line, /Follow/);
    assert.throws(() => normalizeShortPlan({ ...raw, scenes: raw.scenes.slice(0, 3) }), /at least 4/);
  });

  it("times scenes by reading time and scales the whole into 20-30 s", () => {
    const short = timeScenes([1, 2, 3, 4].map((k) => ({ line: "word ".repeat(k * 3), hintSec: null })));
    assert.equal(short[0].start, 0);
    assert.equal(short.at(-1).end, 20);
    const long = timeScenes(Array.from({ length: 7 }, () => ({ line: "many words ".repeat(20), hintSec: 9 })));
    assert.ok(Math.abs(long.at(-1).end - 30) < 0.05);
    assert.ok(readingSec("one two three") > 0.8);
    assert.equal(cutText("alpha beta gamma delta", 12), "alpha beta");
  });

  it("makes a plan from a script without Claude", () => {
    assert.equal(splitScript(SCRIPT).length, 6);
    const short = heuristicShortPlan(SCRIPT, { topic: "cats" });
    assert.equal(short.planner, "fallback");
    assert.equal(short.scenes.length, 6);
    assert.equal(short.scenes[0].template, "hook");
    assert.equal(short.scenes.at(-1).text, "Follow for more!");
    assert.equal(short.scenes[3].prop, "clock");
    assert.ok(short.titleCard.split(" ").length <= LIMITS.titleWords);
    assert.throws(() => heuristicShortPlan("Too short."), /at least 4/);
  });

  it("asks Claude for an original short with the schema and a cached system prompt", () => {
    const request = shortRequest({ topic: "why cats push things" });
    assert.equal(request.schema.title, "ShortPlan");
    assert.ok(request.system[0].cache_control);
    assert.match(request.system[0].text, /Original work only/);
    assert.match(request.system[0].text, /Never recreate or name-check existing shows/);
    assert.match(request.messages[0].content[0].text, /Topic from the creator: why cats push things/);
    assert.match(shortRequest({ script: "A. B." }).messages[0].content[0].text, /Keep its words and order/);
  });
});

describe("animated shorts: planShort", () => {
  after(() => setClaudeClientForTests(null));

  it("without a key: a topic is refused, a script goes through the rules", async () => {
    await assert.rejects(planShort({ topic: "cats" }), /topic needs Claude/);
    const { short, note } = await planShort({ script: SCRIPT });
    assert.equal(short.planner, "fallback");
    assert.match(note, /No Claude API key/);
  });

  it("with Claude: one planShort call, normalized", async () => {
    const fake = createFakeClaude({ planShort: () => SAMPLE_SHORT_PLAN });
    setClaudeClientForTests(fake);
    const { short, usage } = await planShort({ topic: "cats" });
    assert.equal(fake.calls.length, 1);
    assert.equal(fake.calls[0].output_config.effort, "high");
    assert.equal(short.planner, "claude");
    assert.equal(short.topic, "cats");
    assert.ok(usage.inputTokens > 0);
  });

  it("a failed call with a script falls back to the rules; with a topic it throws", async () => {
    setClaudeClientForTests(createFakeClaude({ planShort: () => ({ stop_reason: "refusal", stop_details: { category: "cyber" } }) }));
    const { short, note } = await planShort({ script: SCRIPT });
    assert.equal(short.planner, "fallback");
    assert.match(note, /refusal/);
    await assert.rejects(planShort({ topic: "cats" }), (error) => error.kind === "refusal");
  });
});

describe("animated shorts: video-kit folder", () => {
  const short = normalizeShortPlan(SAMPLE_SHORT_PLAN);

  it("writes a 1080x1920 30 fps timeline with every scene, a key frame and a note", () => {
    const tl = shortTimeline(short);
    assert.equal(tl.width, 1080);
    assert.equal(tl.height, 1920);
    assert.equal(tl.fps, 30);
    assert.equal(tl.duration, short.durationSec);
    assert.deepEqual(Object.keys(tl.scenes), short.scenes.map((s) => s.id));
    for (const s of short.scenes) {
      assert.ok(tl.keys[s.id] > s.start && tl.keys[s.id] < s.end);
      assert.match(tl.notes[s.id], new RegExp(s.template));
    }
    assert.deepEqual(tl.audio, []);
  });

  it("adds our page, the plan as data and a timeline script to the kit folder", () => {
    const files = pageFiles(short);
    assert.deepEqual(Object.keys(files).sort(), ["anim/index.html", "anim/scenes.js", "anim/short.js", "anim/toon.js", "tools/timeline.py", "tools/tl.json"]);
    assert.match(files["anim/short.js"], /^window\.SHORT=\{/);
    assert.deepEqual(JSON.parse(files["anim/short.js"].slice("window.SHORT=".length).trim().replace(/;$/, "")), short);
    const order = ["timeline.js", "short.js", "core.js", "rig.js", "toon.js", "scenes.js"].map((f) => files["anim/index.html"].indexOf(`src="${f}"`));
    assert.deepEqual([...order].sort((a, b) => a - b), order);
    assert.ok(order.every((at) => at > 0));
  });

  it("runs the kit through the lease when VIDEO_KIT_LEASE points at it, else directly", () => {
    const kit = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-kit-"));
    const lease = path.join(kit, "with-lease.mjs");
    fs.writeFileSync(path.join(kit, "build.mjs"), "");
    fs.writeFileSync(lease, "");
    const before = process.env.VIDEO_KIT_DIR;
    process.env.VIDEO_KIT_DIR = kit;
    try {
      const direct = kitCommand(["board", "--root", "C:/a b/kit"], {});
      assert.deepEqual(direct.args, [path.join(kit, "build.mjs"), "board", "--root", "C:/a b/kit"]);
      const leased = kitCommand(["board", "--root", "C:/a b/kit"], { VIDEO_KIT_LEASE: lease });
      assert.deepEqual(leased.args.slice(0, 5), [lease, "heavy", "--wait", "540", "--"]);
      assert.match(leased.args[5], /^node .+build\.mjs"? board --root "C:\/a b\/kit"$/);
    } finally {
      if (before === undefined) delete process.env.VIDEO_KIT_DIR;
      else process.env.VIDEO_KIT_DIR = before;
      fs.rmSync(kit, { recursive: true, force: true });
    }
    const saved = process.env.VIDEO_KIT_DIR;
    delete process.env.VIDEO_KIT_DIR;
    try {
      assert.throws(() => kitCommand(["board"], {}), /VIDEO_KIT_DIR/);
    } finally {
      if (saved !== undefined) process.env.VIDEO_KIT_DIR = saved;
    }
  });
});

describe("animated shorts: edit engine bridge", () => {
  const short = normalizeShortPlan(SAMPLE_SHORT_PLAN);
  const source = { width: 1080, height: 1920, fps: 30, durationSec: short.durationSec, hasAudio: false };

  it("times every caption word inside its own scene, in order", () => {
    const words = shortWords(short);
    const tokens = short.scenes.reduce((n, s) => n + s.line.split(/\s+/).length, 0);
    assert.equal(words.length, tokens);
    words.forEach((w, i) => {
      const s = short.scenes[w.cue];
      assert.equal(w.i, i);
      assert.ok(w.start >= s.start && w.end <= s.end, `${w.text} ${w.start}-${w.end} in ${s.start}-${s.end}`);
      assert.ok(w.end > w.start);
      if (i > 0) assert.ok(w.start >= words[i - 1].end - 1e-9);
    });
  });

  it("adjusts the skill preset for a drawn source and keeps the skill's look", async () => {
    const skill = await getSkill("hype-reel");
    const p = shortPreset(skill.preset, { skillId: "hype-reel" });
    assert.equal(p.pacing.jumpCuts, false);
    assert.equal(p.reframe.mode, "center");
    assert.equal(p.zoom.enabled, false);
    assert.equal(p.subtitles.position, "lower");
    assert.equal(p.subtitles.effect, skill.preset.subtitles.effect);
    assert.equal(p.audio.music.sound, "bed:pulse");
    assert.equal(p.grade.grain, 0);
    assert.equal(skill.preset.zoom.enabled, true, "the skill itself is not changed");
  });

  it("puts a swish into every scene and pops on props and list items", () => {
    const sfx = shortSfx(short, -12);
    assert.equal(sfx.filter((e) => e.id === "sfx:whoosh").length, short.scenes.length - 1);
    assert.equal(sfx.filter((e) => e.id === "sfx:tick").length, 3);
    assert.ok(sfx.every((e) => e.origin === "plan" && e.gainDb === -12));
  });

  for (const skillId of ["clean-default", "hype-reel"]) {
    it(`builds a valid EDL with captions, the title card and sound (${skillId})`, async () => {
      const skill = await getSkill(skillId);
      const { edl, errors } = buildShortEdl({ short, skill, source, platform: "tiktok", clipId: "short-test" });
      assert.deepEqual(errors, []);
      assert.deepEqual(validate(edlSchema, edl).errors, []);
      assert.equal(edl.segments.length, short.scenes.length);
      assert.equal(edl.durationSec, short.durationSec);
      assert.equal(edl.transitions.length, 0);
      assert.equal(edl.zooms.length, 0);
      assert.ok(edl.subtitles.cues.length >= short.scenes.length);
      assert.equal(edl.hook.enabled, true);
      assert.ok(edl.audio.music);
      assert.ok(edl.audio.sfx.some((e) => e.origin === "hook"));
      assert.ok(edl.audio.sfx.filter((e) => e.id === "sfx:whoosh").length >= short.scenes.length - 2);
      assert.equal(edl.source.hasAudio, false);
    });
  }
});

describe("animated shorts: flag and outputs", () => {
  it("is off unless ANIMATED_SHORTS=true", async () => {
    assert.equal(animatedShortsEnabled({}), false);
    assert.equal(animatedShortsEnabled({ ANIMATED_SHORTS: "TRUE" }), true);
    const before = process.env.ANIMATED_SHORTS;
    delete process.env.ANIMATED_SHORTS;
    try {
      await assert.rejects(planAndBoard({ script: SCRIPT }), /ANIMATED_SHORTS=true/);
    } finally {
      if (before !== undefined) process.env.ANIMATED_SHORTS = before;
    }
  });

  it("writes the post copy and script as Markdown", () => {
    const md = copyMarkdown(normalizeShortPlan(SAMPLE_SHORT_PLAN));
    assert.match(md, /^# Why cats push things off tables/);
    assert.match(md, /## tiktok\n\nYour cat is doing science, not crimes\n\n#cats #catfacts #animation/);
    assert.match(md, /## Script\n\n0\.0–/);
  });
});

describe("animated shorts: narration and music", () => {
  const short = normalizeShortPlan(SAMPLE_SHORT_PLAN);
  const fakeSpeak = async (text) => {
    const tokens = text.split(" ");
    return { file: `/voice/${tokens[0]}.mp3`, words: tokens.map((t, k) => ({ text: t, start: k * 0.3, end: k * 0.3 + 0.25 })), durationSec: tokens.length * 0.3, cached: false, characters: text.length };
  };

  it("keeps the plan's music mood", () => {
    assert.equal(short.music, "curious");
    assert.equal(normalizeShortPlan({ ...SAMPLE_SHORT_PLAN, music: "metal" }).music, "upbeat");
  });

  it("times scenes to the spoken lines and uses the spoken words as captions", async () => {
    const narrated = await narrateShort(short, { speakImpl: fakeSpeak });
    assert.equal(narrated.narration.lines.length, short.scenes.length);
    assert.equal(narrated.narration.characters, short.scenes.reduce((n, s) => n + s.line.length, 0));
    narrated.scenes.forEach((s, i) => {
      const line = narrated.narration.lines[i];
      assert.equal(line.offsetSec, Math.round((s.start + LEAD_SEC) * 10000) / 10000);
      assert.ok(s.end - s.start >= 2 - 1e-9);
      assert.ok(s.talk[0] >= s.start && s.talk[1] <= s.end);
      if (i > 0) assert.equal(s.start, narrated.scenes[i - 1].end);
    });
    const words = shortWords(narrated);
    assert.equal(words.length, narrated.narration.words.length);
    words.forEach((w) => assert.ok(w.start >= narrated.scenes[w.cue].start && w.end <= narrated.scenes[w.cue].end));
  });

  it("lays every line under the picture at its offset, video copied", async () => {
    const narrated = retimeForNarration(short, await Promise.all(short.scenes.map((s) => fakeSpeak(s.line))));
    const args = narrationMuxArgs(narrated, "/tmp/anim.mp4", "/tmp/out.mp4");
    assert.equal(args.filter((a) => a === "-i").length, short.scenes.length + 1);
    const graph = args[args.indexOf("-filter_complex") + 1];
    const ms = Math.round(narrated.narration.lines[1].offsetSec * 1000);
    assert.match(graph, new RegExp(`\[2:a\][^;]*adelay=${ms}\|${ms}`));
    assert.match(graph, new RegExp(`amix=inputs=${short.scenes.length}:normalize=0`));
    assert.deepEqual(args.slice(args.indexOf("-c:v"), args.indexOf("-c:v") + 2), ["-c:v", "copy"]);
    assert.throws(() => narrationMuxArgs(short, "a", "b"), /no narration/);
  });

  it("a narrated EDL keeps the voice, ducks the music and uses the MuseScore track", async () => {
    const narrated = retimeForNarration(short, await Promise.all(short.scenes.map((s) => fakeSpeak(s.line))));
    const skill = await getSkill("clean-default");
    const source = { width: 1080, height: 1920, fps: 30, durationSec: narrated.durationSec, hasAudio: true };
    const { edl, errors } = buildShortEdl({ short: narrated, skill, source, musicId: "ms:curious-woodwind" });
    assert.deepEqual(errors, []);
    assert.deepEqual(validate(edlSchema, edl).errors, []);
    assert.equal(edl.source.hasAudio, true);
    assert.equal(edl.audio.music.id, "ms:curious-woodwind");
    assert.ok(edl.audio.music.duckDb >= 6);
    assert.ok(edl.audio.highpassHz >= 60);
    const captioned = edl.subtitles.cues.flatMap((c) => c.words.map((w) => w.text));
    assert.ok(captioned.length >= narrated.narration.words.length - 2);
    const silent = buildShortEdl({ short, skill, source: { ...source, durationSec: short.durationSec, hasAudio: false } }).edl;
    assert.equal(silent.source.hasAudio, false);
    assert.equal(silent.audio.music.duckDb, 0);
    assert.equal(silent.audio.music.id, "bed:pad");
  });

  it("asks for a key before narrating for real", async () => {
    const before = process.env.ELEVENLABS_API_KEY;
    delete process.env.ELEVENLABS_API_KEY;
    try {
      await assert.rejects(narrateShort(short), /ELEVENLABS_API_KEY/);
    } finally {
      if (before !== undefined) process.env.ELEVENLABS_API_KEY = before;
    }
  });
});

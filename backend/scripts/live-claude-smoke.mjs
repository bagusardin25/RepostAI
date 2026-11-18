// Opt-in live test of the Claude Director (spec I.6). It spends API credit, so it does nothing unless
// --live is passed or LIVE_CLAUDE=1 is set. Run it through the key launcher:
//   node <launcher> -- node backend/scripts/live-claude-smoke.mjs --live
// --dry builds every request and prints the planned calls with their sizes; it never builds a client.
// --no-frames leaves the stills out (and the ffmpeg run that makes them); --only a,b limits the calls; --out file writes JSON.
// It never prints or stores the key, and it never calls process.exit (a libuv assertion can follow fetch).
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const option = (name) => {
  const at = argv.indexOf(name);
  return at >= 0 ? argv[at + 1] : null;
};

const only = (option("--only") ?? "").split(",").map((item) => item.trim()).filter(Boolean);
const wanted = (name) => only.length === 0 || only.includes(name);
const SECRET = /sk-ant-[A-Za-z0-9_-]+/g;

/** Replaces anything that looks like a key and never shows headers. */
function redact(value) {
  const text = value instanceof Error ? value.message : String(value);
  return text.replace(SECRET, "[redacted]");
}

function say(line = "") {
  console.log(line);
}

if (!flag("--dry") && !flag("--live") && process.env.LIVE_CLAUDE !== "1") {
  say("Live Claude smoke test: set LIVE_CLAUDE=1 or pass --live (this spends API credit).");
  process.exitCode = 2;
} else if (!flag("--dry") && !process.env.ANTHROPIC_API_KEY) {
  say("ANTHROPIC_API_KEY is not set; run it through the key launcher.");
  process.exitCode = 2;
} else {
  await main().catch((error) => {
    say(`Live Claude smoke test stopped: ${redact(error)}`);
    process.exitCode = 1;
  });
}

async function main() {
  const dry = flag("--dry");
  // Before any app module is imported: a throw-away data folder, so rows, saved answers and frames
  // never touch the real database.
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), `repostai-live-${crypto.randomBytes(4).toString("hex")}-`));
  process.env.DATA_DIR = workDir;
  delete process.env.DATABASE_URL;
  delete process.env.VIDEO_KIT_DIR;
  const framesDir = path.join(workDir, "frames");
  fs.mkdirSync(framesDir, { recursive: true });

  try {
    const fixture = await import("../pipeline/fixture.js");
    const { PLATFORMS, PLATFORM_SPECS, MIN_CLIP_SEC } = await import("../lib/constants.js");
    const { parseTranscriptCues } = await import("../pipeline/recipes.js");
    const { validate } = await import("../lib/json-schema.js");
    const { callStructured, claudeConfigured, buildRequest } = await import("../pipeline/claude/client.js");
    const { claudeConfig } = await import("../pipeline/claude/config.js");
    const tasks = await import("../pipeline/claude/tasks.js");
    const { heuristicPackPlan } = await import("../pipeline/claude/fallback-plan.js");
    const { buildVoiceMemory } = await import("../pipeline/voice.js");
    const { CLEAN_PRESET, skillInput } = await import("../pipeline/claude/test-fixtures.js");
    const { writeFixtureVideo, ffmpegPath, ffmpegAvailable } = await import("../pipeline/ffmpeg.js");

    const duration = fixture.FIXTURE_DURATION_SEC;
    const catalogue = await loadCatalogue();
    const catalogueIds = new Set(catalogue.map((skill) => skill.id));

    // ---- frames: three stills of the demo test-pattern video, or none without ffmpeg ----
    const notes = [];
    let frames = [];
    let video = null;
    if (flag("--no-frames")) {
      notes.push("--no-frames: the calls carry no images.");
    } else if (ffmpegAvailable()) {
      video = path.join(workDir, "fixture.mp4");
      await writeFixtureVideo(video, duration);
      frames = await stills(video, [0.25, 0.5, 0.75].map((share) => Math.round(duration * share)), "overview", 512);
    } else {
      notes.push("ffmpeg is not available, so the calls carry no images.");
    }

    async function stills(source, times, prefix, width) {
      const found = [];
      for (const [index, t] of times.entries()) {
        const out = path.join(framesDir, `${prefix}-${index + 1}.jpg`);
        await execFileAsync(ffmpegPath(), ["-hide_banner", "-nostdin", "-y", "-ss", String(t), "-i", source, "-frames:v", "1", "-vf", `scale=${width}:-2`, "-q:v", "5", out], { timeout: 60_000 });
        found.push({ path: out, t, label: `${prefix} ${index + 1}`, width, height: Math.round((width * 9) / 16) });
      }
      return found;
    }

    async function loadCatalogue() {
      try {
        const { skillCatalogue } = await import("../pipeline/skills/registry.js");
        const list = await skillCatalogue();
        if (list.length > 0) return list;
      } catch {
        // The registry is written by another runner; the six lines of spec C.6 stand in for it.
      }
      return SIX_SKILLS;
    }

    const packInput = {
      title: fixture.FIXTURE_TITLE,
      durationSec: duration,
      transcript: fixture.FIXTURE_TRANSCRIPT,
      voice: buildVoiceMemory([]),
      styleMemory: null,
      catalogue,
      skillId: null,
      frames,
      reuseSaved: false,
      sandbox: false,
      jobId: "live-smoke",
    };

    // The skill and window planEdits uses, from the pack plan (call 1) or, without it, from the rule-based plan.
    async function editInputFrom(plan, editFrames) {
      const first = plan.clips.find((clip) => clip.platform === "tiktok") ?? plan.clips[0];
      const skill = await loadSkill(first.skillId);
      const window = { startSec: first.startSec, endSec: first.endSec };
      const words = await wordsFor(window);
      const segments = await segmentsFor(window, skill.preset);
      return {
        jobId: "live-smoke",
        title: fixture.FIXTURE_TITLE,
        sourceSize: { width: 1280, height: 720 },
        styleMemory: null,
        instructions: null,
        previousPlans: null,
        reuseSaved: false,
        clips: [{ platform: first.platform, window, skill, words, segments, frames: editFrames, hook: first.hook, titleCard: first.titleCard }],
      };
    }

    async function loadSkill(id) {
      try {
        const { getSkill } = await import("../pipeline/skills/registry.js");
        const found = await getSkill(id);
        if (found) return found;
      } catch {
        // fall through to the preset copied into the tests
      }
      return skillInput("clean-default", CLEAN_PRESET);
    }

    async function wordsFor(window) {
      const cues = parseTranscriptCues(fixture.FIXTURE_TRANSCRIPT);
      try {
        const { estimateWordTimings } = await import("../pipeline/edit/words.js");
        const words = estimateWordTimings(cues, { startSec: window.startSec, endSec: window.endSec, durationSec: duration });
        if (words.length > 0) return words;
      } catch {
        // spread evenly instead
      }
      const inside = cues.filter((cue) => cue.startSec >= window.startSec && cue.startSec < window.endSec);
      const words = [];
      inside.forEach((cue, cueIndex) => {
        const next = inside[cueIndex + 1]?.startSec ?? window.endSec;
        const tokens = cue.text.split(/\s+/).filter(Boolean);
        tokens.forEach((text, at) => {
          const start = cue.startSec + ((next - cue.startSec) * at) / tokens.length;
          words.push({ i: words.length, text, start, end: start + (next - cue.startSec) / tokens.length, cue: cueIndex });
        });
      });
      return words;
    }

    async function segmentsFor(window, preset) {
      try {
        const { candidateSegments } = await import("../pipeline/edit/segments.js");
        const found = candidateSegments({ window, silences: [], preset, fps: 30 });
        if (found.length > 0) return found;
      } catch {
        // one segment
      }
      return [{ id: "s1", srcStart: window.startSec, srcEnd: window.endSec }];
    }

    async function editFramesFor(window) {
      if (!video) return [];
      const span = window.endSec - window.startSec;
      return stills(video, [window.startSec + span / 3, window.startSec + (2 * span) / 3].map((t) => Math.round(t * 10) / 10), "edit", 640);
    }

    // ---- dry run: build every request, print its size, send nothing ----
    if (dry) {
      const plan = heuristicPackPlan(packInput);
      const editInput = await editInputFrom(plan, await editFramesFor({ startSec: plan.clips[0].startSec, endSec: plan.clips[0].endSec }));
      const planned = [
        ["planPack", tasks.buildPlanPackRequest(packInput)],
        ["writeDrafts", tasks.buildWriteDraftsRequest(packInput)],
        ["planEdits", tasks.buildPlanEditsRequest(editInput)],
        ["writeFollowUp", followUpRequest(tasks, fixture.FIXTURE_TITLE)],
      ].filter(([name]) => wanted(name));
      const config = claudeConfig();
      say(`Live Claude smoke test (dry run, no network): ${planned.length} planned calls`);
      for (const [name, request] of planned) {
        const params = buildRequest(name, request);
        const images = JSON.stringify(request.messages).split('"type":"image"').length - 1;
        say(`  ${name.padEnd(14)} model ${params.model}  effort ${config.tasks[name].effort}  max_tokens ${params.max_tokens}  request ${JSON.stringify(params).length} bytes  images ${images}`);
      }
      for (const note of notes) say(`  note: ${note}`);
      return;
    }

    if (!claudeConfigured()) throw new Error("Claude is not configured");
    const rows = [];
    let stop = null;

    async function call(name, build, normalize, semantic) {
      if (!wanted(name)) return null;
      if (stop) {
        rows.push({ name, skipped: stop });
        return null;
      }
      const row = { name, schema: "ok", messages: [], semantic: [] };
      rows.push(row);
      let request;
      try {
        request = await build();
      } catch (error) {
        row.failed = redact(error);
        return null;
      }
      try {
        const result = await callStructured(name, { ...request, jobId: "live-smoke" });
        Object.assign(row, {
          model: result.model,
          effort: claudeConfig().tasks[name].effort,
          stopReason: result.stopReason,
          input: result.usage.inputTokens,
          output: result.usage.outputTokens,
          cacheCreation: result.usage.cacheCreationTokens,
          cacheRead: result.usage.cacheReadTokens,
        });
        const schema = tasks.loadClaudeSchema(tasks.SCHEMA_OF_TASK[name]);
        const checked = validate(schema, result.data);
        const failing = [];
        const warning = [];
        for (const message of checked.errors) {
          const keyword = message.split(": ")[1]?.split(" ")[0] ?? "";
          if (["type", "required", "enum", "const", "additionalProperties", "anyOf"].includes(keyword)) failing.push(message);
          else warning.push(message);
        }
        row.schema = failing.length ? "fail" : warning.length ? "warn" : "ok";
        row.messages = [...failing, ...warning].slice(0, 3);
        const normalized = normalize(result.data);
        row.semantic = semantic(result.data, normalized);
        row.normalized = normalized;
        row.raw = result.data;
        return { result, normalized };
      } catch (error) {
        row.failed = redact(error);
        row.errorKind = error?.kind ?? "unknown";
        if (["auth", "connection", "rate_limit"].includes(row.errorKind)) stop = `skipped after ${row.errorKind}`;
        return null;
      }
    }

    // 1. planPack
    const packRequest = tasks.buildPlanPackRequest(packInput);
    const pack = await call("planPack", () => packRequest, (data) => tasks.normalizePackPlan(data, packInput), (_raw, plan) => {
      const found = [];
      const platforms = plan.clips.map((clip) => clip.platform).sort();
      if (plan.clips.length !== 3 || platforms.join() !== [...PLATFORMS].sort().join()) found.push("FAIL expected exactly one clip per platform");
      for (const clip of plan.clips) {
        const length = clip.endSec - clip.startSec;
        if (clip.startSec < 0 || clip.endSec > duration) found.push(`FAIL ${clip.platform} window ${clip.startSec}-${clip.endSec} outside 0-${duration}`);
        if (length < MIN_CLIP_SEC || length > PLATFORM_SPECS[clip.platform].maxDuration) found.push(`FAIL ${clip.platform} window length ${length}s outside the platform limits`);
        if (!catalogueIds.has(clip.skillId)) found.push(`FAIL ${clip.platform} skillId ${clip.skillId} is not in the catalogue`);
      }
      return found;
    });

    // 2. writeDrafts: same system and source bytes, so it should read call 1's cache
    const draftsRequest = tasks.buildWriteDraftsRequest(packInput);
    const drafts = await call("writeDrafts", () => draftsRequest, (data) => data, () => []);
    const draftsRow = rows.find((row) => row.name === "writeDrafts");
    if (draftsRow && draftsRow.cacheRead != null && !(draftsRow.cacheRead > 0)) {
      draftsRow.semantic.push(
        `WARN writeDrafts read nothing from the cache; system ${JSON.stringify(packRequest.system).length} / ${JSON.stringify(draftsRequest.system).length} bytes, source block ${JSON.stringify(packRequest.messages[0].content[0]).length} / ${JSON.stringify(draftsRequest.messages[0].content[0]).length} bytes`,
      );
    }
    void drafts;

    // 3. planEdits for the TikTok clip of call 1 (or of the rule-based plan when call 1 did not run)
    const plan = pack ? pack.normalized : heuristicPackPlan(packInput);
    const tiktok = plan.clips.find((clip) => clip.platform === "tiktok") ?? plan.clips[0];
    let editInput = null;
    await call(
      "planEdits",
      async () => {
        editInput = await editInputFrom(plan, await editFramesFor({ startSec: tiktok.startSec, endSec: tiktok.endSec }));
        return tasks.buildPlanEditsRequest(editInput);
      },
      (data) => tasks.normalizeEditPlan((data.clips ?? [])[0] ?? {}, editInput.clips[0]),
      (raw) => rawEditChecks(raw, editInput.clips[0]),
    );

    // 4. writeFollowUp
    await call(
      "writeFollowUp",
      () => followUpRequest(tasks, fixture.FIXTURE_TITLE),
      (data) => tasks.normalizeFollowUp(data, { reminder: "", nextMove: "" }),
      (raw) => {
        const found = [];
        if (String(raw.reminder ?? "").length > 200) found.push("WARN reminder is longer than 200 characters");
        if (String(raw.nextMove ?? "").length > 160) found.push("WARN nextMove is longer than 160 characters");
        return found;
      },
    );

    // ---- report ----
    report(rows, notes);
    const failed = rows.some((row) => row.failed || row.schema === "fail" || row.semantic.some((line) => line.startsWith("FAIL")));
    if (failed) process.exitCode = 1;
    const out = option("--out");
    if (out) {
      const clean = rows.map(({ normalized, raw, ...rest }) => rest);
      fs.writeFileSync(out, JSON.stringify({ calls: clean, totals: totals(rows), notes }, null, 2));
    }
  } finally {
    // The calls go straight through callStructured, so the temp database is never opened.
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // Windows can keep the SQLite file locked briefly; a leftover temp dir is harmless.
    }
  }
}

function followUpRequest(tasks, title) {
  return tasks.buildFollowUpRequest({ title, platforms: ["tiktok", "instagram", "x"], skills: ["clean-default"] });
}

/** Indices and ids in Claude's raw edit plan that the request does not have (normalization drops them). */
function rawEditChecks(raw, clip) {
  const entry = (raw.clips ?? [])[0] ?? {};
  const words = new Set(clip.words.map((word) => word.i));
  const segments = new Set(clip.segments.map((segment) => segment.id));
  const missingWords = [];
  for (const item of entry.removeWords ?? []) for (const at of [item.fromWord, item.toWord]) if (!words.has(at)) missingWords.push(at);
  for (const item of entry.zooms ?? []) for (const at of [item.fromWord, item.toWord]) if (!words.has(at)) missingWords.push(at);
  for (const item of entry.emphasis ?? []) if (!words.has(item.word)) missingWords.push(item.word);
  for (const item of entry.sfx ?? []) if (!words.has(item.atWord)) missingWords.push(item.atWord);
  const missingSegments = [];
  for (const item of entry.reframe ?? []) if (!segments.has(item.segment)) missingSegments.push(item.segment);
  for (const item of entry.transitions ?? []) if (!segments.has(item.afterSegment)) missingSegments.push(item.afterSegment);
  const found = [];
  if (missingWords.length) found.push(`WARN raw plan names word indices that do not exist: ${[...new Set(missingWords)].join(", ")}`);
  if (missingSegments.length) found.push(`WARN raw plan names segment ids that do not exist: ${[...new Set(missingSegments)].join(", ")}`);
  return found;
}

function totals(rows) {
  const sum = (key) => rows.reduce((total, row) => total + (row[key] ?? 0), 0);
  return {
    calls: rows.filter((row) => row.model).length,
    input: sum("input"),
    output: sum("output"),
    cacheCreation: sum("cacheCreation"),
    cacheRead: sum("cacheRead"),
  };
}

function report(rows, notes) {
  say("Live Claude smoke test");
  say("");
  const header = ["task", "model", "effort", "stop", "input", "output", "cache_write", "cache_read", "schema"];
  const lines = rows.map((row) => [
    row.name,
    row.model ?? "-",
    row.effort ?? "-",
    row.stopReason ?? (row.skipped ? "skipped" : "-"),
    row.input ?? "-",
    row.output ?? "-",
    row.cacheCreation ?? "-",
    row.cacheRead ?? "-",
    row.failed ? "FAILED" : row.skipped ? "-" : row.schema,
  ]);
  const widths = header.map((title, column) => Math.max(title.length, ...lines.map((line) => String(line[column]).length)));
  const format = (cells) => cells.map((cell, column) => String(cell).padEnd(widths[column])).join("  ");
  say(format(header));
  for (const line of lines) say(format(line));
  say("");
  for (const row of rows) {
    if (row.failed) say(`${row.name}: ${row.errorKind ?? "error"} - ${row.failed}`);
    if (row.skipped) say(`${row.name}: ${row.skipped}`);
    for (const message of row.messages ?? []) say(`${row.name} schema: ${redact(message)}`);
    for (const message of row.semantic ?? []) say(`${row.name}: ${message}`);
  }
  for (const note of notes) say(`note: ${note}`);
  const sum = totals(rows);
  say("");
  say(`Totals: ${sum.calls} calls, input ${sum.input}, output ${sum.output}, cache_creation ${sum.cacheCreation}, cache_read ${sum.cacheRead} tokens`);
}

// The catalogue lines of spec C.6, used only when the skill registry cannot be loaded.
const SIX_SKILLS = [
  { id: "clean-default", name: "Clean minimal", description: "Light jump cuts, plain readable captions and a clean grade. Safe for any video.", tags: ["default", "minimal", "safe"], bestFor: ["talking_head", "interview", "presentation", "vlog", "other"] },
  { id: "cinematic-story", name: "Cinematic story", description: "Slow pacing, teal-orange film grade, grain and quiet serif captions for stories and emotional moments.", tags: ["cinematic", "story", "film"], bestFor: ["vlog", "talking_head", "other"] },
  { id: "educational-explainer", name: "Educational explainer", description: "Keeps slides and screens whole, fills captions word by word and pushes in on the detail being explained.", tags: ["education", "explainer", "screen"], bestFor: ["screen_recording", "presentation", "talking_head"] },
  { id: "hype-reel", name: "Hype reel", description: "Very fast cuts, big centred pop captions, flashes, whips and a pulse bed for high-energy moments.", tags: ["hype", "energy", "fast"], bestFor: ["vlog", "talking_head", "other"] },
  { id: "podcast-highlight", name: "Podcast highlight", description: "Speaker-aware framing, boxed captions and a soft music bed for conversations and interviews.", tags: ["podcast", "interview", "conversation"], bestFor: ["podcast", "interview"] },
  { id: "punchy-talking-head", name: "Punchy talking head", description: "Fast jump cuts, punch-in zooms and karaoke captions for one person talking to camera.", tags: ["talking-head", "fast", "karaoke"], bestFor: ["talking_head", "vlog"] },
];

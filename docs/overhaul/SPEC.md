# RepostAI overhaul — specification

Written by runner 1 (Architect, Opus 5.5 xhigh), 2026-11-18, against upstream commit `1fb446b` plus the skeleton described in §K.
Every later runner builds from this file. Where it says "MUST", do exactly that; where it gives a number, use that number. If something here is impossible in practice, stop, write why in the baton log, and choose the smallest deviation.

Contents: A architecture · B Claude Director · C skills · D edit timeline (EDL) · E render engine · F checks, verify, sounds · G storyboard and re-edit · H data model, API, frontend · I testing (incl. live smoke test) · J work breakdown and shared contracts · K skeleton already done · L deviations from the orchestrator decisions · M open questions.

Conventions used below:
- "source seconds" = time in the source video; "output seconds" = time in the rendered clip.
- `dataRoot()` is the existing function in `backend/lib/paths.js` (DATA_DIR, Railway volume, or `<repo>/data`).
- JSON Schemas live in `backend/schemas/` (§K). Load them with
  `JSON.parse(fs.readFileSync(new URL("../../schemas/<file>", import.meta.url), "utf8"))` (adjust the `../`). Do NOT use `import x from "./x.json" with { type: "json" }` (Node 22 in Docker/CI may warn).
- Never use `drawtext` with `font=`: on this PC's ffmpeg it segfaults when fontconfig has no config (verified). All text on video is drawn with ASS (`ass` filter).
- Never put absolute Windows paths inside a filter graph. Every ffmpeg run that needs a file inside a filter (ASS, LUT, fonts) runs with `cwd` = its temp dir and names the file relatively (`ass=filename=subs.ass`).

---

## A. Architecture

### A.1 What changes

```
Before:  YouTube → captions → Minds agent (one remote conversation) → JSON → ffmpeg crop+cut → review
After:   YouTube → captions + probe + frames
           → Director (Claude API, structured outputs, vision)  ── or ── heuristic planner (no key)
           → per clip: window audio analysis → word timings → candidate segments → edit plan
           → EDL (one JSON timeline per clip, skill preset applied and clamped)
           → render engine (ffmpeg filter_complex + ASS) → deliverables
           → checks (ffmpeg + optional video-kit) → storyboard → review → learning (SQLite)
```

Nothing calls the Minds platform any more. Memory, conversation and learning are local SQLite tables. A skill is a folder (`SKILL.md` + `preset.json` + optional assets); the Director picks one per clip, or the creator picks one per pack.

### A.2 Process layout (backend)

```
backend/
  schemas/                  JSON Schemas (runner 1; read-only for everyone else)
  skills/<id>/              built-in skills (SKILL.md, preset.json, assets/)          [2B]
  pipeline/
    claude/                 Director on the Claude API                               [2A]
    skills/                 skill registry, loader, validator                        [2B]
    edit/                   EDL, word timing, analysis, ASS, render, checks, sounds  [2C]
    process.js              pack orchestrator (stages below)                         [3]
    pack-edit.js            per-clip edit orchestration (new)                        [3]
    reedit.js               re-edit orchestration (new)                              [3]
  db/client.js              core tables + migrations                                 [3]
  db/director.js            director tables (new)                                    [2A]
  http/                     route handlers; skills.js [2B], director.js + clip-reedit.js [3]
  lib/json-schema.js        small JSON Schema validator (new)                        [2B]
  lib/safe-zones.js         platform safe areas for burned text (new)                [2C]
```

Data on disk (all under `dataRoot()`):

| Path | Holds | Created by |
|---|---|---|
| `sources/`, `uploads/` | as today | existing |
| `clips/<clipId>.v<rev>.<ext>` | deliverables (mp4, srt, ass, storyboard.jpg, checks.json, credits.md) | render engine |
| `skills/<id>/` (env `SKILLS_DIR`) | user skills; same id as a built-in overrides it | skills API / the user |
| `sounds/sounds.json` + files (env `SOUNDS_DIR`) | the user's own licensed sound library (`lib:` ids), video-kit format | the user |
| `cache/sfx/<name>.wav` | code-made sound effects, generated once | sounds.js |
| `tmp/` (env `RENDER_TMP_DIR`) | one folder per render or planning step, always deleted | edit engine |

### A.3 Stages the UI sees (`jobs.status`)

`queued → fetching_source → analyzing → editing → rendering → checking → ready | failed`
plus `storyboard_review` (only when `STORYBOARD_APPROVAL=true`; a waiting state between `editing` and `rendering`).
`clipping` is legacy (old rows only; never written again).

| Status | What happens | Progress `step` values | Progress counters |
|---|---|---|---|
| `queued` | waiting | — | — |
| `fetching_source` | captions, download, probe | `captions`, `download`, `probe` | `bytes` while downloading |
| `analyzing` | overview frames, Director plans the pack (moments, copy, skills) and writes drafts | `frames`, `director` or `fallback_plan` | — |
| `editing` | per clip: audio analysis, word timings, segments, frames, edit plan, EDL | `audio`, `edit_plan`, `edl` | `done`/`total` clips, `platform` |
| `storyboard_review` | waits for the creator to approve storyboards | `storyboard` | — |
| `rendering` | per clip, all inside `renderClip`: render passes, built-in checks, video-kit adapter, storyboard, deliverables moved out of the temp dir | `render`, then `checks` (from `onProgress`) | `done`/`total` clips finished, `platform` |
| `checking` | pack level, after every clip finished: each `ChecksReport` stored in `clips.checks`, `render_status` set, failures summarized (normally under a second) | `checks` | `done`/`total` |
| `ready` | follow-up note written (after status flips) | — | — |

`failInterruptedJobs` MUST fail jobs in `queued, fetching_source, analyzing, editing, rendering, checking, clipping`, never `storyboard_review` (its EDLs are stored, so it resumes). At startup, clips with `render_status = 'rendering'` become `failed` with error "Interrupted by a server restart. Re-edit to render again."

Frontend progress spans (runner 4, `frontend/lib/progress.ts`): queued [0, 0.04], fetching_source [0.04, 0.22], analyzing [0.22, 0.40], editing [0.40, 0.52], storyboard_review [0.52, 0.52], rendering [0.52, 0.92], checking [0.92, 0.99], ready 1.

### A.4 video-kit principle → RepostAI

| video-kit principle | RepostAI stage / file |
|---|---|
| Settle the brief before drawing | `analyzing`: the pack plan (moments, copy, skill per clip) is the brief; the creator may fix the skill on the desk (`skillId`) |
| One shared timeline (`tools/timeline.py`) | `clips.edl` — one EDL JSON per clip (`backend/schemas/edl.schema.json`); render, ASS, SRT, storyboard, checks and credits are all derived from it (`pipeline/edit/edl.js`) |
| Name sounds by id; library with licences | `pipeline/edit/sounds.js`: `sfx:*`/`bed:*` made in code (no licence), `kit:*` read from `VIDEO_KIT_DIR/sounds/sounds.json`, `lib:*` from `dataRoot()/sounds/sounds.json` |
| Credits written for you, never on screen | `<clipId>.v<rev>.credits.md` beside the mp4 when any `kit:`/`lib:` sound is used (`sounds.js creditsMarkdown`) |
| Storyboard first, approval before detail | `<clipId>.v<rev>.storyboard.jpg` (`pipeline/edit/storyboard.js`); optional gate `STORYBOARD_APPROVAL=true` → status `storyboard_review` |
| `check`: automatic visual checks with times | `pipeline/edit/checks.js`: plan checks on the EDL before render; blackdetect, freezedetect, silencedetect, ebur128 after render; `checks.json` |
| `verify`: size, frames, duration, audio | `checks.js` verify.* checks; video-kit `verify` adapter when `VIDEO_KIT_DIR` is set (`pipeline/edit/videokit.js`) |
| Build modes (board / draft / final / clean) | storyboard from the EDL (board), `renderClip` (final), re-edit (redo one clip), temp sweep (clean) |
| Cleanup leaves only deliverables | one temp dir per render/planning step under `dataRoot()/tmp`, removed in `finally`; startup sweep of leftovers older than 1 h |
| Library files never change; new version = new id | skills carry `version`; the EDL snapshots `skill.version` and `presetHash`, so a later skill change never alters an existing clip |
| `render(t)` is a pure function of t | the renderer is a pure function of (EDL, source file); the graph builder is unit-tested by exact strings |
| Fixed hard cuts are expected by `check --cuts` | segment boundaries, punch zooms and flashes are passed as `--cuts` to the kit and excluded from black-frame findings |

---

## B. Claude Director (`backend/pipeline/claude/`, runner 2A)

### B.1 Modules

| File | Exports | Notes |
|---|---|---|
| `config.js` | `claudeConfig(env = process.env)` → `{ model, fallbacks, maxParallel, transcriptMaxChars, tasks: { [task]: { effort, maxTokens, timeoutMs, waitMs } } }` | pure; reads env every call (tests change env) |
| `client.js` | `createClaudeClient(env)`, `getClaudeClient()`, `setClaudeClientForTests(fake \| null)`, `claudeConfigured(env)`, `callStructured(task, request)`, `callText(task, request)`, `classifyError(error)` | the ONLY file that imports `@anthropic-ai/sdk` (plus `fake.js` for error classes) |
| `queue.js` | `createPriorityLimiter(max)`, `HIGH`, `LOW`, `createSavedAnswers(store)`, `promptKey(parts)` | replaces `mind-turns.js` |
| `prompts.js` | frozen system prompts + pure builders: `directorSystem(catalogue)`, `sourceBlock(input)`, `packTask(input)`, `draftsTask()`, `editorSystem()`, `editTask(input)`, `distillSystem()`, `distillTask(input)`, `followUpTask(input)`, `chatSystem(catalogue)`, `buildReviewMemoryMessage(input)` (moved from minds.js, same output) | no `Date`, no ids, deterministic key order |
| `tasks.js` | `planPack`, `planEdits`, `writeDrafts`, `writeFollowUp`, `distillStyle`, `chatReply` | each: build request → `callStructured` → normalize → or throw `DirectorError` |
| `fallback-plan.js` | `heuristicPackPlan(input)`, `heuristicEditPlan(clipInput)`, `fallbackFollowUp(title)` | same output shapes as Claude's normalized outputs |
| `memory.js` | `getStyleMemory({ sandbox })`, `saveStyleMemory(mem, { sandbox, source })`, `addRule`, `deleteRule`, `styleMemoryPrompt(mem)` | over `db/director.js` |
| `director.js` | public façade (§J.2) used by process.js, http, reedit | decides Claude vs fallback, labels results |
| `fake.js` | `createFakeClaude(handlers)` | test helper, not imported by production code |
| `../../db/director.js` | `ensureDirectorSchema()`, message/memory/call CRUD | lazy `CREATE TABLE IF NOT EXISTS` on first use |
| `../../scripts/live-claude-smoke.mjs` | opt-in live test (§I.4) | not in the default suite |

`minds.js` becomes a shim during phase 2 (§J.3, 2A task 11); runner 3 deletes it.

### B.2 Client factory (injectable)

```js
// client.js
import Anthropic from "@anthropic-ai/sdk";
import { betaJSONSchemaOutputFormat } from "@anthropic-ai/sdk/helpers/beta/json-schema";
let override = null;   // a fake from tests
let cached = null;
export function setClaudeClientForTests(fake) { override = fake; cached = null; }
export function claudeConfigured(env = process.env) {
  if (override) return true;
  if (env.NODE_TEST_CONTEXT) return false;   // set by `node --test` in every test process: the default suite never reaches the API (§I.1)
  return Boolean(env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN) || env.CLAUDE_ENABLED === "true";
}
export function createClaudeClient(env = process.env) {
  if (env.NODE_TEST_CONTEXT) throw new Error("The real Claude client is blocked inside node --test; inject a fake.");
  // No apiKey argument: the SDK resolves ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN / an `ant` profile itself.
  return new Anthropic({ maxRetries: 2, timeout: 600_000 });
}
export function getClaudeClient() { return override ?? (cached ??= createClaudeClient()); }
```

Every request goes through `callStructured(task, { system, messages, schema, reuseKey? })` or `callText(task, { system, messages })`:

```js
const cfg = claudeConfig().tasks[task];
const params = {
  model: claudeConfig().model,                       // CLAUDE_MODEL, default "claude-opus-5-5"
  max_tokens: cfg.maxTokens,
  thinking: { type: "adaptive" },                    // Opus 5.5: thinking can't be disabled; effort is the lever
  output_config: { effort: cfg.effort, ...(schema ? { format: betaJSONSchemaOutputFormat(schema) } : {}) },
  system,                                            // array of text blocks, last one has cache_control
  messages,
  ...(fallbacksOn ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" } : {}),
};
const stream = getClaudeClient().beta.messages.stream(params, { timeout: cfg.timeoutMs, signal });
const message = await stream.finalMessage();
```

- Always streaming + `finalMessage()` (long inputs, thinking, 32k max_tokens).
- `fallbacks: "default"` with beta `server-side-fallback-2026-07-01` is on unless `CLAUDE_FALLBACKS=off`. A served-by switch shows as a `fallback` content block and in `usage.iterations`; log `message.model` as the served model.
- Structured output: read `message.parsed_output` when defined; else concatenate `text` blocks and `JSON.parse`. Skip `thinking` and `fallback` blocks.
- `betaJSONSchemaOutputFormat` moves unsupported keywords (`minimum`, `maximum`, `minItems` > 1 …) into descriptions; the code still clamps every value afterwards (§B.6).
- Usage of every call is written to `director_calls` (task, served model, effort, ok, stop_reason, input/output/cache tokens, ms, error kind, job id).

### B.3 Tasks

| Task | Schema (`backend/schemas/claude/`) | Effort env (default) | max_tokens | timeout | wait budget (queue incl.) | Priority |
|---|---|---|---|---|---|---|
| `planPack` | `pack-plan.schema.json` | `CLAUDE_EFFORT_PLAN` (`high`) | 32000 | 240 s | 300 s | HIGH |
| `writeDrafts` | `drafts.schema.json` | same value as planPack (MUST match, so it reads planPack's cache) | 16000 | 180 s | 240 s | HIGH |
| `planEdits` | `edit-plan.schema.json` | `CLAUDE_EFFORT_EDIT` (`high`) | 32000 | 240 s | 300 s | HIGH |
| `distillStyle` | `style-memory.schema.json` | `CLAUDE_EFFORT_DISTILL` (`medium`) | 8000 | 120 s | none | LOW |
| `writeFollowUp` | `follow-up.schema.json` | `CLAUDE_EFFORT_FOLLOWUP` (`low`) | 2000 | 60 s | 90 s | LOW |
| `chatReply` | none (text) | `CLAUDE_EFFORT_CHAT` (`medium`) | 8000 | 120 s | none | LOW |

Model: `CLAUDE_MODEL` (default `claude-opus-5-5`) for all tasks; Opus 5.5's default effort is `medium`, so effort is always sent explicitly. Concurrency: `createPriorityLimiter(Number(env.CLAUDE_MAX_PARALLEL) || 3)`; HIGH waiting tasks start before LOW waiting tasks.

Saved answers (demo sample only, as today): when `reuseSaved` (fixture jobs) the result is cached in `settings` under `claude.answer.<sha256>` where the key hashes `task | model | effort | schema $id | JSON of system+messages with images replaced by their sha256`. A saved answer returns `planner: "claude_saved"`.

#### B.3.1 `planPack(input)`

Input: `{ title, durationSec, transcript, voice /* buildVoiceMemory() */, styleMemory, catalogue /* skillCatalogue() */, skillId /* null = auto */, frames /* overview FrameRef[] */, reuseSaved, sandbox }`.

Request layout (cache breakpoints marked ◆; max 4 per request, we use 2):
```
system: [ { text: directorSystem(catalogue) ◆ } ]                     // frozen persona + tenets + rules + skill catalogue (sorted by id)
messages: [ { role: "user", content: [
   { text: sourceBlock({ voice, styleMemory, title, durationSec, transcript }) ◆ },   // shared with writeDrafts
   { text: packTask({ skillId, platformLimits }) },
   ...frames → for each: { text: "Frame k of 8 — 3:12" }, { image (base64 jpeg) }
]} ]
```
- `directorSystem` content (2A writes the words; it MUST contain these rules): role ("RepostAI Director: plans short vertical clips and their copy for one creator; never publishes"); the four tenets from `lib/tenets.js` plus "Earlier packs are about other videos; never reuse their hooks, captions or reasons"; platform limits from `PLATFORM_SPECS`; the per-platform window guidance currently in `minds.js buildPrompt` (tiktok 12–45 s, instagram 15–50 s, x 8–25 s, start on the claim, hook = first intelligible sentence, reason starts with the m:ss–m:ss range, hashtag counts and banned tags); skill choice rules (§C.5); and the catalogue as one line per skill: `- <id>: <name> — <description> (best for: <bestFor>)`.
- `sourceBlock`: style memory first (`voiceMemoryPrompt(voice)` + `styleMemoryPrompt(styleMemory)`), then `Source title`, `Duration seconds`, then the transcript. Transcript longer than `CLAUDE_TRANSCRIPT_MAX_CHARS` (default 400000) is cut at a line boundary and the block says `Transcript truncated after m:ss`; `planPack` returns `note` saying so.
- `packTask`: "Produce exactly one clip per platform …" plus either "Choose the skill for each clip from the catalogue" or "The creator fixed the skill: <id>. Use it for every clip."
- Normalize: `parsePlanClips(plan, durationSec, transcript)` (renamed `parseMindClipRecipes` in recipes.js, now taking the object) → clamp windows (existing `clampRecipe`, then the skill's `targetDurationSec` range intersected with platform max and `MIN_CLIP_SEC`), diversify windows, `groundPlatformCopy` (hook/caption must be spoken), unknown `skillId` → fixed skill or `DEFAULT_SKILL_ID`, `titleCard` trimmed to 7 words / 48 chars (empty → hook), keep `skillReason` ≤ 200 chars. A platform missing from Claude's answer is filled from `heuristicPackPlan` for that platform.
- Output: `{ plan: { sourceKind, clips: [...] }, planner: "claude" | "claude_saved" | "fallback", note: string | null }`.

#### B.3.2 `writeDrafts(input)`

Same `system` bytes and same `sourceBlock` bytes as planPack (so the second request reads the cache), then `draftsTask()` (the current four-artifact instructions: tweets ≤ 280, carousel 4–6 slides, LinkedIn professional). Started after planPack has finished. Normalize with `normalizeArtifacts(obj)` + `mergeArtifacts(..., fallbackArtifacts(transcript))` (artifacts.js, now exported). Failure → `fallbackArtifacts`.

#### B.3.3 `planEdits(input)`

One request for all clips of a pack (or one clip for a re-edit). Input:
```
{ title, sourceSize: { width, height }, styleMemory, instructions /* re-edit text or null */, previousPlans /* re-edit or null */,
  clips: [ { platform, window: { startSec, endSec }, skill: { id, name, body, preset },
             words: Word[], segments: CandidateSegment[], frames: FrameRef[] } ] }
```
Layout:
```
system: [ { text: editorSystem() ◆ } ]          // frozen: editing principles, index rules, what each field means
messages: [ { role: "user", content: [
   { text: skills block — for each distinct skill (sorted by id): "## Skill <id> (<name>)\n<SKILL.md body>\nLimits: <presetSummary(preset)>" },
   for each clip: { text: clip block }, then its frames: { text: "Clip tiktok · segment s3 · 0:12.4" }, { image },
   { text: editTask({ instructions, previousPlans }) }
]} ]
```
- Clip block format (compact; Claude references indices only):
  ```
  ### Clip tiktok — window 0:08.0–0:30.0 — skill punchy-talking-head
  Segments: s1 8.00–11.80 (w0–w9) | s2 12.40–17.10 (w10–w24) | ...
  Words: [8.0] w0 Hey w1 I w2 used w3 to ... [11.9] w10 So w11 here ...
  ```
  (one `[t]` stamp per transcript cue; words are clip-local indices from 0).
- `presetSummary(preset)` lists what the plan may use: allowed transitions, zoom on/off + style + max scale, sfx allowed ids, allowed grade presets, reframe mode, which removals are allowed, max emphasis per cue.
- `editorSystem` MUST say: decisions refer to word indices and segment ids that exist in the request; never invent; remove only fillers/false starts/repetitions/tangents and never a word that carries the claim; one reframe entry per segment, centred on the speaking subject (frames carry a light grid at 0.25/0.5/0.75); emphasis at most `maxPerCue` per caption chunk; zooms underline the strongest lines, not every line; title card ≤ 7 words, same claim; obey the skill limits; keep the creator's style memory.
- Normalize (2A, `normalizeEditPlan(raw, clipInput)`): drop entries whose indices/ids do not exist; `toWord < fromWord` → swap; reframe values clamped to [0,1] / [1,1.5]; missing reframe entries filled with the preset `defaultFocus`; `gradePreset` not in `allowedPresets` → null; sfx ids not in `allowed` → dropped; duplicates removed. The skill-level clamping (counts, scales, gaps) happens in `buildEdl` (§D.3).
- A clip missing from the answer gets `heuristicEditPlan` and `planner: "fallback"` for that clip only.
- Output: `{ plans: ClipEditPlan[] /* same order as input clips */, planners: ("claude"|"claude_saved"|"fallback")[], note }`.

#### B.3.4 `distillStyle({ sandbox })`

Runs (LOW priority, deferred) when every clip of a pack has left `needs_review` and the pack is not sandbox (sandbox packs distill into the sandbox memory row set, never into production). Input built by `distillTask`: the current memory (rules with ids stripped), the last 40 voice edits described with `describeReviewStyle` (never the reviewed words), creator notes verbatim (they are the creator's words), the last 20 `clip_edits` rows summarized ("on tiktok switched skill hype-reel → punchy-talking-head; turned music off"), and the skill each reviewed clip used. Output schema `style-memory.schema.json`; the code assigns `id = "r" + sha1(platform|kind|text).slice(0, 8)`, caps rules at 20, strips any rule whose text contains a quoted run of ≥ 6 consecutive words from any reviewed hook/caption (anti-copy guard), saves a new `director_memory` version, and appends a `director_messages` row (`role: "director"`, `kind: "memory_update"`, text = the three `changes` bullets).

#### B.3.5 `writeFollowUp({ title, platforms, skills, sandbox, reuseSaved })`

Sandbox packs and no-key runs return `fallbackFollowUp(title)` (current text) without a call. Otherwise a small request (no cache breakpoint; below the 512-token minimum anyway). The result is stored in `jobs.followup` and appended to `director_messages` (`kind: "follow_up"`, `job_id`).

#### B.3.6 `chatReply(messageId)` (Director page)

```
system: [ { text: chatSystem(catalogue) ◆ } ]           // persona + tenets + skill catalogue; advisory only, never claims to have edited a clip
messages: last 30 chat-kind rows (user/director, oldest first; memory_update rows included as director turns),
          the newest user row with cache_control ◆ on its text block,
          then { role: "system", content: "Current context: <styleMemoryPrompt> <last 3 packs: title, status, skills used>" }   // mid-conversation system message keeps the cached prefix intact
```
Text reply (no schema). `POST /api/director/messages` stores the user row, returns `202 { ok, queued: true, messageId }`, and runs the call deferred; the reply (or an error row with `meta.error`) lands in `director_messages`; the page polls history. Without Claude: `400 { error: "Claude is not configured. Set ANTHROPIC_API_KEY to chat with the Director." }`.

### B.4 Frames sent to Claude

All frames are extracted by `pipeline/edit/frames.js extractFrames(sourcePath, times, opts)` (2C) into a planning temp dir that the caller deletes after the Claude call.

| Use | Count | Times | Size | Extra |
|---|---|---|---|---|
| planPack overview | 8 (fewer if duration < 16 s: one per 2 s) | `(k + 0.5) / 8 × duration` | longest side 512 px | none |
| planEdits per clip | one per candidate segment midpoint, at most 8 per clip (evenly subsampled by segment order) | segment midpoints | longest side 640 px | `drawgrid=w=iw/4:h=ih/4:t=1:c=white@0.35` when the filter exists |

ffmpeg per frame: `-ss <t> -i <source> -frames:v 1 -vf "scale=<w>:<h>:flags=bicubic[,drawgrid=…]" -q:v 5 <out>.jpg` (input seeking; one run per frame through the shared limiter). Each image is sent as `{ type: "image", source: { type: "base64", media_type: "image/jpeg", data } }`, preceded by a text label block. Budget: ≈ 200 tokens per overview frame, ≈ 310 per edit frame (≤ 24 per request).

### B.5 Errors, refusals, timeouts

`classifyError(errorOrMessage)` returns one of: `not_configured`, `auth` (AuthenticationError, PermissionDeniedError), `rate_limit` (RateLimitError, after the SDK's 2 retries), `timeout` (APIConnectionTimeoutError, our wait budget), `connection` (APIConnectionError — check it BEFORE APIError; in the TS SDK it is a subclass), `bad_request` (BadRequestError, UnprocessableEntityError), `server` (InternalServerError, other APIError ≥ 500), `refusal` (`stop_reason === "refusal"` after server-side fallbacks; record `stop_details.category`), `max_tokens` (`stop_reason === "max_tokens"`), `context` (`model_context_window_exceeded`), `parse` (JSON did not parse).

Every Director function catches, logs one line (`Director <task> fell back: <kind> <detail>`), records the call row, and returns the heuristic result with `planner: "fallback"` and `note` in plain words, e.g. "Claude declined this request (cyber), so the default skill edited it without AI." `auth` additionally sets an in-memory `lastAuthError` that `/api/health` reports. No extra retries beyond the SDK's; no retry of a refusal.

### B.6 No API key (fallback path)

`claudeConfigured()` false → no SDK client is ever constructed.
- `heuristicPackPlan`: windows from `fallbackClipRecipes` (unchanged), copy from spoken lines (unchanged), `titleCard` = hook trimmed to 7 words, `skillId` = the fixed skill, else the skill of the creator's most recent production re-edit on that platform (`clip_edits`), else `DEFAULT_SKILL_ID` (`clean-default`, env `DEFAULT_SKILL_ID`). `sourceKind: "other"`.
- `heuristicEditPlan`: `removeWords` = filler tokens (`um uh uhm umm erm er ah hmm mm eh emm anu`, compared lowercased without punctuation) when `removeFillers`, and the first of two identical consecutive tokens (≥ 2 letters) when `removeRepetitions`; reframe = `defaultFocus` for every segment, zoom 1; zooms = none (the preset's `autoEverySec` rule in buildEdl adds them); emphasis = none (preset `autoKeywords` adds them); transitions/sfx = none (preset rules add them); `titleCard` = hook trimmed; `gradePreset: null`; `notes: "Edited by the <skill name> skill without Claude."`
- Drafts = `fallbackArtifacts`, follow-up = `fallbackFollowUp`, no distillation, chat disabled.
- Label: `jobs.analyzer = "fallback"`, `jobs.analyzer_note = "No Claude API key: moments picked by rule and edited by <skill>."`; every EDL `planner: "fallback"`. The UI shows "Alternative processing" (§H.4).
- Sandbox packs (preview deployments, TestSprite) use Claude like production packs unless `CLAUDE_SANDBOX=off`, in which case `director.js` treats them as not configured (note: "Claude is off for preview packs."). The demo sample uses saved answers either way, so repeated demo packs cost one set of calls.

### B.7 Memory, conversation and the learning loop (replaces the Mind)

Tables (created by `db/director.js ensureDirectorSchema()`):
```sql
CREATE TABLE IF NOT EXISTS director_messages (
  id TEXT PRIMARY KEY, role TEXT NOT NULL,          -- 'user' | 'director' | 'event'
  kind TEXT NOT NULL,                               -- 'chat' | 'follow_up' | 'memory_update' | 'pack_event'
  text TEXT NOT NULL, job_id TEXT, meta TEXT,       -- meta JSON: { error?, task?, model? }
  sandbox INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS director_messages_created_idx ON director_messages(created_at);
CREATE TABLE IF NOT EXISTS director_memory (
  id TEXT PRIMARY KEY, version INTEGER NOT NULL, rules TEXT NOT NULL, skill_prefs TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '', changes TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL,                             -- 'claude' | 'manual'
  sandbox INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS director_calls (
  id TEXT PRIMARY KEY, task TEXT NOT NULL, model TEXT, effort TEXT, ok INTEGER NOT NULL,
  stop_reason TEXT, error_kind TEXT, input_tokens INTEGER, output_tokens INTEGER,
  cache_read_tokens INTEGER, cache_creation_tokens INTEGER, ms INTEGER, job_id TEXT, created_at INTEGER NOT NULL);
```
- Current memory = row with the highest `version` for the sandbox flag asked (production reads `sandbox = 0` only; sandbox packs read the newest of either). Empty → version 0, no rules.
- Manual rule add/delete creates a new version with `source: 'manual'` (rule `source` field kept per rule inside `rules` JSON).
- Review loop (clip-review.js, runner 3): `insertVoiceEdit` (as today) → `director.recordReview({ job, clip, action, ... })` (deferred) → if no clip of the job is `needs_review` and the job is not sandbox → `distillStyle()`. The old `rememberCreatorDecision` per-review message is dropped (the deterministic voice memory still reads every review).
- Prompt use: planPack gets `voiceMemoryPrompt(buildVoiceMemory(...))` (unchanged deterministic memory) + `styleMemoryPrompt(mem)` (rules as `- [keep|avoid][platform][scope] text`, skill preferences as `- prefer|avoid <skill> on <platform> (weight)`). planEdits gets `styleMemoryPrompt` only.
- Sandbox (unchanged policy): sandbox packs never write production memory, never send follow-ups to Claude, and their director rows have `sandbox = 1`; production GETs hide sandbox rows; preview requests (`isPreviewRequest`) see both.

---

## C. Skill system (runner 2B)

### C.1 Folder format

```
<skills root>/<id>/
  SKILL.md        frontmatter + editorial guidance for Claude (the "body")
  preset.json     machine-readable edit preset (backend/schemas/skill-preset.schema.json)
  assets/         optional: *.cube LUTs (≤ 2 MB each), fonts/*.ttf|*.otf (used via ASS fontsdir)
```
- Built-in root: `backend/skills/` (inside `backend/` because the Dockerfile copies only `backend/`). User root: `process.env.SKILLS_DIR || path.join(dataRoot(), "skills")`.
- A user skill with the same id as a built-in overrides it entirely (the built-in stays on disk and comes back when the user skill is deleted).
- `id` pattern `^[a-z0-9][a-z0-9-]{1,47}$` and MUST equal the folder name.

`SKILL.md` frontmatter (a strict, YAML-like subset; no YAML library):
```
---
id: punchy-talking-head
name: Punchy talking head
description: Fast jump cuts, punch-in zooms and karaoke captions for one person talking to camera.
version: 1.0.0
tags: [talking-head, fast, karaoke]
bestFor: [talking_head, vlog]
---
<markdown body>
```
Grammar: the file starts with a line `---`; lines until the next `---` are `key: value`; a value wrapped in `[` `]` is a comma-separated list of trimmed strings; surrounding single or double quotes are stripped; blank lines ignored; anything else is a parse error. Required: `id`, `name` (≤ 60 chars), `description` (≤ 200), `version` (`^\d+\.\d+\.\d+$`). Optional: `tags` (≤ 8, each ≤ 24 chars), `bestFor` (values from the pack-plan `sourceKind` enum). Unknown keys are kept in `meta` and ignored. Body ≤ 6000 chars (longer → validation error).

Body sections every built-in uses, in this order: `## When to use`, `## Moments`, `## Cutting`, `## Framing and zooms`, `## Captions and emphasis`, `## Look and sound`. The body is guidance for planPack (only `description` and `bestFor`) and planEdits (the whole body).

### C.2 Preset

Schema: `backend/schemas/skill-preset.schema.json` (all fields required in a complete preset). User skills may set `"extends": "<id>"` and give a partial object: the registry deep-merges (objects merge key by key, arrays and scalars replace) onto the base skill's MERGED preset (chains allowed, depth ≤ 3, cycles → error), then validates the result. Built-ins always have `"extends": null`.

Semantic validation on top of the schema (validate.js): `targetDurationSec[p][0] ≤ [1]`; `zoom.scale ≤ zoom.maxScale`; `transitions.default ∈ allowed`; `grade.preset ∈ allowedPresets`; every sfx id in `onHook/onTransition/onZoom` is in `allowed` (when sfx enabled); `grade.lut` file exists inside the skill folder and parses as a .cube (`LUT_3D_SIZE` 2–65, `size³` numeric rows of 3 floats in [0, 1.5]); `music.sound` and sfx ids resolve via `sounds.js` only at render time (unknown id → render note, not a validation error, so skills stay portable).

### C.3 Registry API (`backend/pipeline/skills/registry.js`)

```js
export const DEFAULT_SKILL_ID;                               // process.env.DEFAULT_SKILL_ID || "clean-default"
export async function listSkills()                           // → SkillSummary[] sorted by id (merged view)
export async function getSkill(id)                           // → SkillDetail | null
export async function skillCatalogue()                       // → [{ id, name, description, tags, bestFor }] sorted by id (for Claude)
export async function saveUserSkill(input)                   // → { skill: SkillDetail | null, errors: string[] }
export async function deleteUserSkill(id)                    // → { deleted: boolean, restoredBuiltin: boolean }
export async function skillsHealth()                         // → { count, builtin, user, errors: [{ dir, error }] }
export function resolveSkillAsset(skillOrDir, relPath)       // → absolute path; throws if it escapes the skill folder
export function applyTweaks(preset, tweaks)                  // → { preset, errors } deep merge + validate (re-edit)
export function presetHash(preset)                           // → sha1(stable JSON).slice(0, 12)
```
`SkillSummary = { id, name, description, version, tags, bestFor, source: "builtin" | "user", overridesBuiltin: boolean, extends: string | null, valid: boolean }`.
`SkillDetail = SkillSummary & { dir, body, preset /* merged, complete */, rawPreset /* as on disk */, assets: string[] /* relative paths */ }`.
Loading reads the folders on every call (they are small); a folder that fails to parse or validate is left out of `listSkills()` and reported in `skillsHealth().errors` and `GET /api/skills` `errors`. `saveUserSkill` writes `SKILL.md` and `preset.json` atomically (write to `*.tmp`, rename), rejects ids of built-ins unless `override: true`, and rejects anything that fails validation (nothing written).

Generic validator (`backend/lib/json-schema.js`, 2B, ≤ 250 lines, no dependency): `validate(schema, value) → { ok, errors: string[] }` where each error is `"<json pointer>: <keyword> <detail>"` (the keyword that failed comes first, e.g. `/clips/0/startSec: minimum 0`, `/clips/1: required platform`, `/zoom/style: enum punch|push|mixed`; the root pointer is `""`, so a root error starts with `": "`). The live smoke test (§I.6) classifies errors by that keyword. Supports exactly: `type` (string or array), `enum`, `const`, `required`, `properties`, `additionalProperties` (false or a schema), `items`, `minItems`, `maxItems`, `minimum`, `maximum`, `minLength`, `maxLength`, `pattern`, `anyOf`, `$ref` to `#/$defs/<name>`, `$defs`. `integer` = `Number.isInteger`. Unknown keywords (`title`, `description`, `$schema`, `$id`, `format`) are ignored. Every schema in `backend/schemas/` uses only these keywords.

### C.4 Progressive disclosure and choice

1. planPack sees only the catalogue lines (id, name, description, bestFor) in the system prompt.
2. In auto mode (`skillId` null) Claude chooses `skillId` per clip and says why (`skillReason`); with a fixed skill the prompt says so and normalization forces it.
3. planEdits receives the full body and the preset summary of each chosen skill only.
4. buildEdl applies the merged preset (plus re-edit tweaks) and clamps the plan to it (§D.3). The EDL snapshots skill id, name, version, source and `presetHash`.

### C.5 Choice rules given to the Director (in `directorSystem`)

- Match `bestFor` to `sourceKind` first, then the platform: hype-reel only for high-energy moments ≤ 30 s; cinematic-story for narrative or emotional moments; educational-explainer when the frames show slides, screens or diagrams; podcast-highlight for two or more people at a table or mics; punchy-talking-head for one person talking to camera; clean-default when nothing fits or the style memory asks for minimal edits.
- Skill preferences in the style memory with weight ≤ −0.5 for that platform exclude that skill; weight ≥ 0.5 wins ties.
- The three clips may use different skills.

### C.6 Built-in skills (2B transcribes these values exactly)

Six skills. Every preset below is complete (`extends: null`). Bodies: 2B writes 25–60 lines per skill in the section order of §C.1 from the "Body points" given.

#### `clean-default` — Clean minimal (the default and the no-Claude fallback)
Frontmatter: `name: Clean minimal`, `description: Light jump cuts, plain readable captions and a clean grade. Safe for any video.`, `version: 1.0.0`, `tags: [default, minimal, safe]`, `bestFor: [talking_head, interview, presentation, vlog, other]`.
Body points: keep the creator's pacing; cut only dead air longer than 0.6 s and obvious fillers; static framing on the speaker; no zooms; captions in sentence case, one or two lines; no sound effects; title card plain for 2.5 s.
```json
{
  "schemaVersion": 1, "extends": null,
  "pacing": { "jumpCuts": true, "silenceThresholdDb": -35, "minSilenceSec": 0.6, "keepPaddingSec": 0.15, "minSegmentSec": 1.0,
    "removeFillers": true, "removeFalseStarts": false, "removeRepetitions": false,
    "targetDurationSec": { "tiktok": [15, 45], "instagram": [20, 60], "x": [10, 45] } },
  "reframe": { "mode": "subject", "defaultFocus": { "cx": 0.5, "cy": 0.42 }, "allowPan": false, "maxPanPerSec": 0.05, "blurSigma": 40 },
  "zoom": { "enabled": false, "style": "push", "scale": 1.06, "maxScale": 1.1, "minGapSec": 10, "autoEverySec": 0, "punchEaseSec": 0.12 },
  "transitions": { "default": "cut", "allowed": ["cut"], "durationSec": 0.12, "intro": "none", "outro": "fade", "fadeSec": 0.4 },
  "subtitles": { "enabled": true, "effect": "line", "font": "Arial", "bold": true, "fontSize": 72, "uppercase": false,
    "primaryColour": "#FFFFFF", "highlightColour": "#FFFFFF", "outlineColour": "#000000", "outlineWidth": 4, "shadowDepth": 1,
    "backColour": "#00000080", "box": false, "position": "lower", "maxWordsPerCue": 6, "maxCharsPerLine": 24, "maxLines": 2,
    "popInMs": 0, "popInFromScale": 100, "activeScale": 100,
    "emphasis": { "enabled": false, "colours": ["#FFFFFF"], "scale": 100, "maxPerCue": 0, "autoKeywords": false } },
  "hook": { "enabled": true, "durationSec": 2.5, "style": "plain", "font": "Arial", "fontSize": 76, "uppercase": false,
    "textColour": "#FFFFFF", "boxColour": "#000000", "maxChars": 48, "animation": "fade" },
  "grade": { "preset": "clean", "allowedPresets": ["clean", "neutral", "warm", "cool"], "lut": null, "lutStrength": 1,
    "vignette": 0, "grain": 0, "sharpen": 0.3 },
  "audio": { "loudnessLufs": -14, "truePeakDb": -1, "lra": 11, "highpassHz": 80, "compressor": true, "denoise": false,
    "sfx": { "enabled": false, "allowed": [], "onHook": null, "onTransition": null, "onZoom": null, "gainDb": -16, "maxPerClip": 0 },
    "music": { "enabled": false, "sound": "bed:pad", "gainDb": -28, "duckDb": 10, "fadeInSec": 0.6, "fadeOutSec": 1.2 } },
  "output": { "fps": 30, "crf": 20, "x264Preset": "veryfast", "audioBitrateK": 160 }
}
```

#### `punchy-talking-head` — Punchy talking head
Frontmatter: `name: Punchy talking head`, `description: Fast jump cuts, punch-in zooms and karaoke captions for one person talking to camera.`, `version: 1.0.0`, `tags: [talking-head, fast, karaoke]`, `bestFor: [talking_head, vlog]`.
Body points: start on the claim, no greeting; cut every breath pause and false start; punch in on the line that lands the point and on numbers; reframe eyes about a third from the top; karaoke captions, 2–3 words, uppercase, one strong word per chunk in yellow; hook card yellow box with a bounce; tick on punch-ins, hit on the hook, whoosh on zoom transitions.
```json
{
  "schemaVersion": 1, "extends": null,
  "pacing": { "jumpCuts": true, "silenceThresholdDb": -35, "minSilenceSec": 0.3, "keepPaddingSec": 0.08, "minSegmentSec": 0.6,
    "removeFillers": true, "removeFalseStarts": true, "removeRepetitions": true,
    "targetDurationSec": { "tiktok": [15, 35], "instagram": [20, 45], "x": [10, 30] } },
  "reframe": { "mode": "subject", "defaultFocus": { "cx": 0.5, "cy": 0.4 }, "allowPan": false, "maxPanPerSec": 0.05, "blurSigma": 40 },
  "zoom": { "enabled": true, "style": "punch", "scale": 1.15, "maxScale": 1.25, "minGapSec": 3, "autoEverySec": 6, "punchEaseSec": 0.06 },
  "transitions": { "default": "cut", "allowed": ["cut", "zoom", "flash"], "durationSec": 0.12, "intro": "none", "outro": "none", "fadeSec": 0.3 },
  "subtitles": { "enabled": true, "effect": "karaoke", "font": "Arial", "bold": true, "fontSize": 84, "uppercase": true,
    "primaryColour": "#FFFFFF", "highlightColour": "#FFE14D", "outlineColour": "#000000", "outlineWidth": 6, "shadowDepth": 2,
    "backColour": "#00000099", "box": false, "position": "lower", "maxWordsPerCue": 3, "maxCharsPerLine": 16, "maxLines": 2,
    "popInMs": 120, "popInFromScale": 70, "activeScale": 112,
    "emphasis": { "enabled": true, "colours": ["#FFE14D", "#4DFF88"], "scale": 115, "maxPerCue": 1, "autoKeywords": true } },
  "hook": { "enabled": true, "durationSec": 2.4, "style": "box", "font": "Arial", "fontSize": 88, "uppercase": true,
    "textColour": "#111111", "boxColour": "#FFE14D", "maxChars": 40, "animation": "bounce" },
  "grade": { "preset": "punchy", "allowedPresets": ["punchy", "clean", "vivid", "warm"], "lut": null, "lutStrength": 1,
    "vignette": 0.15, "grain": 0, "sharpen": 0.5 },
  "audio": { "loudnessLufs": -14, "truePeakDb": -1, "lra": 9, "highpassHz": 90, "compressor": true, "denoise": false,
    "sfx": { "enabled": true, "allowed": ["sfx:pop", "sfx:whoosh", "sfx:hit", "sfx:tick"], "onHook": "sfx:hit",
      "onTransition": "sfx:whoosh", "onZoom": "sfx:tick", "gainDb": -16, "maxPerClip": 6 },
    "music": { "enabled": false, "sound": "bed:pulse", "gainDb": -28, "duckDb": 10, "fadeInSec": 0.3, "fadeOutSec": 0.8 } },
  "output": { "fps": 30, "crf": 20, "x264Preset": "veryfast", "audioBitrateK": 160 }
}
```

#### `podcast-highlight` — Podcast highlight
Frontmatter: `name: Podcast highlight`, `description: Speaker-aware framing, boxed captions and a soft music bed for conversations and interviews.`, `version: 1.0.0`, `tags: [podcast, interview, conversation]`, `bestFor: [podcast, interview]`.
Body points: choose a self-contained exchange (question + answer); frame the person speaking in each segment (switch crop per segment, never mid-word); slow push-ins only on the key answer; keep natural pauses shorter than 0.5 s; boxed captions in sentence case, 4–5 words; dark title card that slides in; warm grade with a soft vignette; quiet pad bed ducked under speech; denoise on.
```json
{
  "schemaVersion": 1, "extends": null,
  "pacing": { "jumpCuts": true, "silenceThresholdDb": -38, "minSilenceSec": 0.5, "keepPaddingSec": 0.12, "minSegmentSec": 1.0,
    "removeFillers": true, "removeFalseStarts": true, "removeRepetitions": false,
    "targetDurationSec": { "tiktok": [20, 50], "instagram": [25, 60], "x": [15, 45] } },
  "reframe": { "mode": "subject", "defaultFocus": { "cx": 0.5, "cy": 0.42 }, "allowPan": false, "maxPanPerSec": 0.04, "blurSigma": 40 },
  "zoom": { "enabled": true, "style": "push", "scale": 1.08, "maxScale": 1.12, "minGapSec": 8, "autoEverySec": 12, "punchEaseSec": 0.1 },
  "transitions": { "default": "cut", "allowed": ["cut", "fade"], "durationSec": 0.2, "intro": "fade", "outro": "fade", "fadeSec": 0.4 },
  "subtitles": { "enabled": true, "effect": "pop", "font": "Arial", "bold": true, "fontSize": 76, "uppercase": false,
    "primaryColour": "#FFFFFF", "highlightColour": "#7CD4FF", "outlineColour": "#000000", "outlineWidth": 5, "shadowDepth": 0,
    "backColour": "#000000B3", "box": true, "position": "lower", "maxWordsPerCue": 5, "maxCharsPerLine": 22, "maxLines": 2,
    "popInMs": 90, "popInFromScale": 85, "activeScale": 104,
    "emphasis": { "enabled": true, "colours": ["#7CD4FF"], "scale": 108, "maxPerCue": 1, "autoKeywords": true } },
  "hook": { "enabled": true, "durationSec": 3.0, "style": "box", "font": "Arial", "fontSize": 80, "uppercase": false,
    "textColour": "#FFFFFF", "boxColour": "#1E1E2A", "maxChars": 56, "animation": "slide" },
  "grade": { "preset": "warm", "allowedPresets": ["warm", "clean", "neutral"], "lut": null, "lutStrength": 1,
    "vignette": 0.25, "grain": 0, "sharpen": 0.3 },
  "audio": { "loudnessLufs": -16, "truePeakDb": -1.5, "lra": 11, "highpassHz": 80, "compressor": true, "denoise": true,
    "sfx": { "enabled": true, "allowed": ["sfx:whoosh"], "onHook": null, "onTransition": null, "onZoom": null, "gainDb": -20, "maxPerClip": 2 },
    "music": { "enabled": true, "sound": "bed:pad", "gainDb": -30, "duckDb": 12, "fadeInSec": 1.0, "fadeOutSec": 1.5 } },
  "output": { "fps": 30, "crf": 20, "x264Preset": "veryfast", "audioBitrateK": 160 }
}
```

#### `cinematic-story` — Cinematic story
Frontmatter: `name: Cinematic story`, `description: Slow pacing, teal-orange film grade, grain and quiet serif captions for stories and emotional moments.`, `version: 1.0.0`, `tags: [cinematic, story, film]`, `bestFor: [vlog, talking_head, other]`.
Body points: pick a moment with a beginning and a turn; let it breathe (cut only pauses longer than 0.9 s); slow push-ins and gentle pans; fades between segments; captions small, sentence case, serif, no colour emphasis; plain title card fading in; teal-orange LUT at 60 %, vignette and fine grain; riser under the title, soft pad bed.
```json
{
  "schemaVersion": 1, "extends": null,
  "pacing": { "jumpCuts": true, "silenceThresholdDb": -40, "minSilenceSec": 0.9, "keepPaddingSec": 0.2, "minSegmentSec": 1.5,
    "removeFillers": true, "removeFalseStarts": true, "removeRepetitions": false,
    "targetDurationSec": { "tiktok": [20, 55], "instagram": [25, 75], "x": [15, 60] } },
  "reframe": { "mode": "subject", "defaultFocus": { "cx": 0.5, "cy": 0.45 }, "allowPan": true, "maxPanPerSec": 0.03, "blurSigma": 50 },
  "zoom": { "enabled": true, "style": "push", "scale": 1.06, "maxScale": 1.1, "minGapSec": 6, "autoEverySec": 10, "punchEaseSec": 0.2 },
  "transitions": { "default": "fade", "allowed": ["cut", "fade"], "durationSec": 0.3, "intro": "fade", "outro": "fade", "fadeSec": 0.6 },
  "subtitles": { "enabled": true, "effect": "line", "font": "Georgia", "bold": false, "fontSize": 64, "uppercase": false,
    "primaryColour": "#F5F1E8", "highlightColour": "#F5F1E8", "outlineColour": "#000000", "outlineWidth": 2, "shadowDepth": 2,
    "backColour": "#00000099", "box": false, "position": "lower", "maxWordsPerCue": 7, "maxCharsPerLine": 28, "maxLines": 2,
    "popInMs": 0, "popInFromScale": 100, "activeScale": 100,
    "emphasis": { "enabled": false, "colours": ["#F2C46D"], "scale": 100, "maxPerCue": 0, "autoKeywords": false } },
  "hook": { "enabled": true, "durationSec": 3.2, "style": "plain", "font": "Georgia", "fontSize": 72, "uppercase": false,
    "textColour": "#F5F1E8", "boxColour": "#000000", "maxChars": 60, "animation": "fade" },
  "grade": { "preset": "cinematic", "allowedPresets": ["cinematic", "warm", "mono", "vintage"], "lut": "assets/teal-orange.cube",
    "lutStrength": 0.6, "vignette": 0.45, "grain": 6, "sharpen": 0.2 },
  "audio": { "loudnessLufs": -16, "truePeakDb": -1.5, "lra": 13, "highpassHz": 70, "compressor": true, "denoise": false,
    "sfx": { "enabled": true, "allowed": ["sfx:whoosh", "sfx:riser"], "onHook": "sfx:riser", "onTransition": null, "onZoom": null,
      "gainDb": -20, "maxPerClip": 2 },
    "music": { "enabled": true, "sound": "bed:pad", "gainDb": -26, "duckDb": 10, "fadeInSec": 1.2, "fadeOutSec": 2.0 } },
  "output": { "fps": 24, "crf": 19, "x264Preset": "veryfast", "audioBitrateK": 160 }
}
```
`assets/teal-orange.cube`: generated by `backend/scripts/make-luts.mjs` (2B), committed. `LUT_3D_SIZE 17`, `TITLE "RepostAI teal-orange"`, rows with red changing fastest (`for b, for g, for r`), 6 decimals. For each grid point `(r, g, b)` in [0, 1]: `L = 0.2126r + 0.7152g + 0.0722b`; `ws = (1 − L)²`; `wh = L²`; `r1 = r + 0.06·wh − 0.05·ws`; `g1 = g + 0.01·wh + 0.02·ws`; `b1 = b − 0.06·wh + 0.07·ws`; then per channel `s(x) = 0.75x + 0.25·x²(3 − 2x)` on the value clamped to [0, 1]; write `s(r1) s(g1) s(b1)`.

#### `educational-explainer` — Educational explainer
Frontmatter: `name: Educational explainer`, `description: Keeps slides and screens whole, fills captions word by word and pushes in on the detail being explained.`, `version: 1.0.0`, `tags: [education, explainer, screen]`, `bestFor: [screen_recording, presentation, talking_head]`.
Body points: choose one complete idea (definition, step, or example); keep the whole frame (fit with a blurred fill); push in toward the part of the screen being explained (the reframe centre names it); fill-sweep captions in sentence case with two emphasis colours for terms; blue title card that slides in; clean grade with extra sharpening for text; pop on the title, whoosh on transitions, no music.
```json
{
  "schemaVersion": 1, "extends": null,
  "pacing": { "jumpCuts": true, "silenceThresholdDb": -36, "minSilenceSec": 0.45, "keepPaddingSec": 0.12, "minSegmentSec": 0.8,
    "removeFillers": true, "removeFalseStarts": true, "removeRepetitions": true,
    "targetDurationSec": { "tiktok": [20, 50], "instagram": [25, 60], "x": [15, 45] } },
  "reframe": { "mode": "fit-blur", "defaultFocus": { "cx": 0.5, "cy": 0.5 }, "allowPan": false, "maxPanPerSec": 0.0, "blurSigma": 36 },
  "zoom": { "enabled": true, "style": "push", "scale": 1.1, "maxScale": 1.2, "minGapSec": 5, "autoEverySec": 0, "punchEaseSec": 0.15 },
  "transitions": { "default": "cut", "allowed": ["cut", "fade", "zoom"], "durationSec": 0.2, "intro": "none", "outro": "fade", "fadeSec": 0.4 },
  "subtitles": { "enabled": true, "effect": "fill", "font": "Arial", "bold": true, "fontSize": 70, "uppercase": false,
    "primaryColour": "#FFFFFF", "highlightColour": "#FFD84D", "outlineColour": "#101010", "outlineWidth": 4, "shadowDepth": 0,
    "backColour": "#000000A0", "box": false, "position": "lower", "maxWordsPerCue": 6, "maxCharsPerLine": 24, "maxLines": 2,
    "popInMs": 0, "popInFromScale": 100, "activeScale": 100,
    "emphasis": { "enabled": true, "colours": ["#4DD2FF", "#FF8A4D"], "scale": 105, "maxPerCue": 2, "autoKeywords": true } },
  "hook": { "enabled": true, "durationSec": 3.0, "style": "box", "font": "Arial", "fontSize": 76, "uppercase": false,
    "textColour": "#FFFFFF", "boxColour": "#1F5EFF", "maxChars": 56, "animation": "slide" },
  "grade": { "preset": "clean", "allowedPresets": ["clean", "neutral", "cool"], "lut": null, "lutStrength": 1,
    "vignette": 0, "grain": 0, "sharpen": 0.6 },
  "audio": { "loudnessLufs": -14, "truePeakDb": -1, "lra": 11, "highpassHz": 80, "compressor": true, "denoise": true,
    "sfx": { "enabled": true, "allowed": ["sfx:pop", "sfx:tick", "sfx:whoosh"], "onHook": "sfx:pop", "onTransition": "sfx:whoosh",
      "onZoom": null, "gainDb": -18, "maxPerClip": 4 },
    "music": { "enabled": false, "sound": "bed:pad", "gainDb": -30, "duckDb": 10, "fadeInSec": 0.6, "fadeOutSec": 1.2 } },
  "output": { "fps": 30, "crf": 20, "x264Preset": "veryfast", "audioBitrateK": 160 }
}
```

#### `hype-reel` — Hype reel
Frontmatter: `name: Hype reel`, `description: Very fast cuts, big centred pop captions, flashes, whips and a pulse bed for high-energy moments.`, `version: 1.0.0`, `tags: [hype, energy, fast]`, `bestFor: [vlog, talking_head, other]`.
Body points: only for high-energy moments up to 30 s; cut every pause over 0.22 s; alternate punch and push zooms every few seconds; flash, zoom and whip transitions on beats; one or two huge uppercase words at a time, centred, colour on the punch word; pink title card that bounces in for 1.8 s; vivid grade, light grain; hit on the title, whoosh on transitions, pop on punch-ins, pulse bed.
```json
{
  "schemaVersion": 1, "extends": null,
  "pacing": { "jumpCuts": true, "silenceThresholdDb": -32, "minSilenceSec": 0.22, "keepPaddingSec": 0.05, "minSegmentSec": 0.45,
    "removeFillers": true, "removeFalseStarts": true, "removeRepetitions": true,
    "targetDurationSec": { "tiktok": [10, 25], "instagram": [12, 30], "x": [8, 20] } },
  "reframe": { "mode": "subject", "defaultFocus": { "cx": 0.5, "cy": 0.4 }, "allowPan": false, "maxPanPerSec": 0.05, "blurSigma": 40 },
  "zoom": { "enabled": true, "style": "mixed", "scale": 1.2, "maxScale": 1.35, "minGapSec": 1.5, "autoEverySec": 3, "punchEaseSec": 0.04 },
  "transitions": { "default": "cut", "allowed": ["cut", "flash", "zoom", "whip"], "durationSec": 0.1, "intro": "none", "outro": "none", "fadeSec": 0.25 },
  "subtitles": { "enabled": true, "effect": "pop", "font": "Arial", "bold": true, "fontSize": 96, "uppercase": true,
    "primaryColour": "#FFFFFF", "highlightColour": "#FF3D6E", "outlineColour": "#000000", "outlineWidth": 8, "shadowDepth": 3,
    "backColour": "#000000CC", "box": false, "position": "center", "maxWordsPerCue": 2, "maxCharsPerLine": 12, "maxLines": 2,
    "popInMs": 100, "popInFromScale": 60, "activeScale": 120,
    "emphasis": { "enabled": true, "colours": ["#FF3D6E", "#3DF2FF", "#FFE600"], "scale": 125, "maxPerCue": 1, "autoKeywords": true } },
  "hook": { "enabled": true, "durationSec": 1.8, "style": "box", "font": "Arial", "fontSize": 104, "uppercase": true,
    "textColour": "#FFFFFF", "boxColour": "#FF3D6E", "maxChars": 32, "animation": "bounce" },
  "grade": { "preset": "vivid", "allowedPresets": ["vivid", "punchy", "cool"], "lut": null, "lutStrength": 1,
    "vignette": 0.2, "grain": 3, "sharpen": 0.7 },
  "audio": { "loudnessLufs": -13, "truePeakDb": -1, "lra": 7, "highpassHz": 100, "compressor": true, "denoise": false,
    "sfx": { "enabled": true, "allowed": ["sfx:whoosh", "sfx:pop", "sfx:hit", "sfx:riser", "sfx:tick"], "onHook": "sfx:hit",
      "onTransition": "sfx:whoosh", "onZoom": "sfx:pop", "gainDb": -12, "maxPerClip": 10 },
    "music": { "enabled": true, "sound": "bed:pulse", "gainDb": -24, "duckDb": 8, "fadeInSec": 0.2, "fadeOutSec": 0.8 } },
  "output": { "fps": 30, "crf": 20, "x264Preset": "veryfast", "audioBitrateK": 160 }
}
```

### C.7 Skills HTTP (`backend/http/skills.js`, 2B writes; runner 3 wires routes in server.js)

| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/api/skills` | — | `200 { skills: SkillSummary[], defaultSkillId, errors: [{ dir, error }] }` |
| GET | `/api/skills/:id` | — | `200 { skill: SkillDetail without dir }` · `404` |
| POST | `/api/skills` | JSON `{ id, name, description, version?, tags?, bestFor?, body, preset, override? }` (preset may be partial with `extends`) or multipart with the same fields as strings (`preset` JSON text) plus up to 3 files `asset` (`.cube`, ≤ 2 MB each → `assets/<sanitized name>`) | `201 { skill }` new · `200 { skill }` updated · `422 { error, errors: string[] }` · `409` id is a built-in and `override` is not true |
| DELETE | `/api/skills/:id` | — | `200 { deleted: true, restoredBuiltin }` · `403` built-in without user override · `404` |

Rules: ids validated by pattern; `version` defaults to `1.0.0`; sandbox (preview) requests may read but POST/DELETE return `403 { error: "Preview deployments cannot change skills." }`.

---

## D. The edit timeline (EDL) — `backend/pipeline/edit/` (runner 2C)

Schema: `backend/schemas/edl.schema.json` (read its descriptions; they are part of this spec). One EDL per clip, stored in `clips.edl` and never edited in place: a re-edit builds a new EDL and a new render revision.

### D.1 Per-clip preparation (order matters)

For a clip with planned window `w = { startSec, endSec }` (source seconds) and merged preset `p`:

1. `analysis = analyzeWindow(sourcePath, { startSec: max(0, w.startSec − 2), endSec: min(dur, w.endSec + 2), silenceThresholdDb: p.pacing.silenceThresholdDb, minSilenceSec: p.pacing.minSilenceSec })`
2. `wordsAll = estimateWordTimings(cues, { startSec: w.startSec − 2, endSec: w.endSec + 2, durationSec, pauses: analysis.pauses })` where `cues = parseTranscriptCues(job.transcript)` (recipes.js, unchanged).
3. `win = refineWindow(w, wordsAll, analysis, p, { platform, fps: p.output.fps, sourceDurationSec })`
4. `words` = the words of `wordsAll` whose midpoint is inside `win`, re-indexed `i = 0..n−1` (clip-local).
5. `segments = candidateSegments({ window: win, silences: analysis.silences, preset: p, fps: p.output.fps })`
6. `frames = extractFrames(...)` for planEdits (§B.4), then planEdits (or heuristicEditPlan)
7. `edl = validateEdl(buildEdl({...}), {...}).edl`

### D.2 Analysis, word timings, window, segments

**`analyzeWindow(sourcePath, { startSec, endSec, silenceThresholdDb, minSilenceSec })`** — one ffmpeg run on the audio only:
```
ffmpeg -hide_banner -nostdin -ss <startSec> -t <endSec−startSec> -i <source> -vn -filter_complex
  "[0:a]aformat=channel_layouts=mono,asplit=3[a][b][c];[a]silencedetect=n=<thr>dB:d=<minSil>[o1];[b]silencedetect=n=<thr+6>dB:d=0.06[o2];[c]volumedetect[o3]"
  -map "[o1]" -map "[o2]" -map "[o3]" -f null -
```
Parse stderr: lines from `Parsed_silencedetect_2` are dead air, `Parsed_silencedetect_3` are pauses (filter instances are numbered in graph order: aformat 0, asplit 1, the two detectors 2 and 3, volumedetect 4). `silence_start: X` / `silence_end: Y | silence_duration: D`; times are relative to `-ss`, so add `startSec`; a start with no end ends at `endSec`. `mean_volume:` / `max_volume:` from volumedetect. Returns `{ hasAudio, silences: Interval[], pauses: Interval[], meanVolumeDb, maxVolumeDb }` with `Interval = { start, end }` in source seconds, sorted. A source without an audio stream returns `{ hasAudio: false, silences: [], pauses: [], meanVolumeDb: null, maxVolumeDb: null }` without running ffmpeg.

**`estimateWordTimings(cues, { startSec, endSec, durationSec, pauses })`** — captions are segment-level with whole-second starts (youtube.js floors them), so word times are estimated:
1. Cue `k` spans `[cs_k, ce_k)` with `ce_k` = the next cue's start that is greater than `cs_k` (cues sharing a start second share the span, split by their weights); the last cue ends at `min(durationSec ?? ∞, cs + max(1.5, words × 0.42))`. Only cues overlapping `[startSec, endSec]` (plus one cue each side for the end time) are processed.
2. Tokens = `text.split(/\s+/)` without empties. `weight(token)`: count vowel groups `/[aeiouy]+/gi` in the token after `normalize("NFD").replace(/\p{M}/gu, "")`; a token with digits counts 1 per digit; a token with letters but no Latin vowel counts `ceil(length / 3)`; clamp to [1, 8]. `pauseAfter(token)` = 1.0 when it ends with `.`, `!`, `?` or `…`; 0.5 when it ends with `,`, `;`, `:`, `—`, `–`; else 0 (the last token of a cue gets 0).
3. Speech time of the cue = `[cs, ce]` minus every pause from `analysis.pauses` longer than 0.12 s that overlaps it. Lay the token units (weight, then pauseAfter) end to end and map them linearly onto the concatenated speech intervals. A word that would be shorter than 0.08 s is lengthened to 0.08 s by compressing its neighbours.
4. Return `Word[] = { i, text, start, end, cue }` (source seconds, `i` running from 0 over the returned list). Known accuracy ±0.3 s; everything downstream tolerates that (word cuts need a pause edge, §D.3 step 2).

**`refineWindow(w, words, analysis, p, { platform, fps, sourceDurationSec })`**:
- start: the first word with `start ≥ w.startSec − 0.3`; `start = max(0, word.start − p.pacing.keepPaddingSec)`, but not before the previous word's end.
- end: the last word with `end ≤ w.endSec + 0.6`; `end = word.end + p.pacing.keepPaddingSec`, but not after the next word's start − 0.02 or the source end.
- longer than `PLATFORM_SPECS[platform].maxDuration` → drop words from the end; prefer ending on a word with sentence punctuation inside the last 25 % of the window.
- no word inside → keep `w`. Snap: start floored, end ceiled to the 1/fps grid.

**`candidateSegments({ window, silences, preset, fps })`**:
- `jumpCuts` false → one segment `s1` = window.
- each dead-air silence inside the window with length ≥ `minSilenceSec` removes `[start + keepPaddingSec, end − keepPaddingSec]` when that span is ≥ 2 frames.
- kept pieces shorter than `minSegmentSec` are merged back (undo the shorter adjacent cut first) until every piece is long enough or one piece is left.
- boundaries rounded to the 1/fps grid; ids `s1..sN` in order; at most 200.

### D.3 `buildEdl(input)` — plan + preset + analysis → EDL

Input: `{ clipId, platform, planner, window, plan /* ClipEditPlan | null */, preset /* merged */, skill: { id, name, version, source, dir }, words, segments, analysis, source /* probeMedia() */, hookText, safeZone /* backend/lib/safe-zones.js */ }`.

1. `output` from `preset.output` with `width 1080`, `height 1920`; `reframe = { mode, blurSigma }` from the preset.
2. **Word removals.** Keep a removal only when its reason is allowed (`filler` → `removeFillers`; `false_start` and `tangent` → `removeFalseStarts`; `repetition` → `removeRepetitions`). Its cut runs from `words[from].start` to `words[to].end`, widened to the previous word's end and the next word's start. Apply it only when BOTH edges lie within 0.25 s of a pause edge, a segment edge or a cue start (word times are estimates); otherwise drop it with a note ("Kept a filler at 0:12.3: no clear pause to cut on"). Apply = split the segment: `s3` → `s3a`, `s3b`; pieces under 2 frames vanish; a piece under `minSegmentSec / 2` cancels that removal (note).
3. **Reframe.** Every segment takes its plan entry (a split piece inherits its parent's): mode `center` uses `defaultFocus` for all; `subject` uses the plan's `cx, cy, zoom` (missing → `defaultFocus`, zoom 1); `fit-blur` keeps `cx, cy` as the focus for zooms (the frame is not cropped). Clamp `zoom` so the crop stays ≥ 360 source pixels tall. `panTo` only when `allowPan`, the segment is ≥ 2 s, and the move per second ≤ `maxPanPerSec` (scaled down otherwise).
4. **Output times.** `outStart/outEnd` cumulative; `durationSec` = last `outEnd`.
5. **Word output times.** A word inside a kept segment maps to `outStart + (start − srcStart)`; a word inside a removed span disappears; a word cut by a boundary keeps its kept part when ≥ 0.06 s.
6. **Zooms** (only when `zoom.enabled`). From the plan: `start` = output time of `fromWord.start`, `end` = output time of `toWord.end` + 0.2; scale clamped to `[1, maxScale]`; `style` = the plan's when the preset style is `mixed`, else the preset's; at most 6 s long; later zooms closer than `minGapSec` to the previous one are dropped. No plan zooms and `autoEverySec > 0` → automatic zooms at each multiple of `autoEverySec` (starting at the first word that starts at or after it, lasting min(2.0 s, until 0.2 s before the next boundary)), scale `preset.zoom.scale`, style per preset (`mixed`: odd punch, even push). `ease = punchEaseSec`. `focus`: modes subject/center → `{ cx: 0.5, cy: 0.42 }` of the output frame (the crop already centres the subject); fit-blur → the source point mapped into the fitted frame: `cx = crop.cx`, `cy = (y0 + crop.cy · h′) / 1920` with `h′ = 1080 · H / W`, `y0 = (1920 − h′) / 2`.
7. **Transitions.** At each boundary after the last piece of a candidate segment: the plan's type if it is in `allowed`, else `preset.transitions.default`; boundaries made by a word removal are always cuts. `durationSec = preset.transitions.durationSec`. Store only non-cut entries. `intro`/`outro` from the preset (`durationSec = fadeSec`, or 0 for `none`).
8. **Subtitles** (§D.4) when `subtitles.enabled`; else `{ enabled: false, effect, style, cues: [] }`.
9. **Hook.** Enabled when `hook.enabled`, style ≠ `none` and the text is non-empty: `text = plan.titleCard || hookText`, uppercased when the preset says so, trimmed to `maxChars` at a word boundary (ellipsis when cut), wrapped into ≤ 3 lines (§E.5); `start 0`, `end = min(hook.durationSec, durationSec)`; `style.marginV` from the safe zone.
10. **Grade.** `preset = plan.gradePreset` when it is in `allowedPresets`, else `preset.grade.preset`; `lut = { skillId, file, path: resolveSkillAsset(...), strength: lutStrength }` when the preset has one; `vignette`, `grain`, `sharpen` from the preset.
11. **Audio.** `loudness = { i: loudnessLufs, tp: truePeakDb, lra }`, `highpassHz`, `compressor`, `denoise`. SFX (when `sfx.enabled`): plan entries whose id is in `allowed` at the output time of `atWord` (`origin: "plan"`); then automatic ones: `onHook` at 0.0 when the hook is on (`hook`), `onTransition` at `at − 0.15` of each non-cut transition (`transition`), `onZoom` at the start of each punch zoom (`zoom`); sorted by time; any entry closer than 0.8 s to an earlier kept one is dropped (plan entries are kept first); cap `maxPerClip` keeping plan, hook, transition, zoom in that order; `gainDb = sfx.gainDb`. Music: `music.enabled` → `{ id: sound, gainDb, duckDb, fadeInSec, fadeOutSec }` else null.
12. `plan` = the normalized plan (or null); `planner` as given; `skill = { id, name, version, source, presetHash: presetHash(preset) }`; `notes` = everything clamped or dropped.

### D.4 Subtitle cues

From the kept words (output times):
- A new cue starts when the current one has `maxWordsPerCue` words; or adding the word would pass `maxCharsPerLine × maxLines` display characters; or the gap since the previous word is ≥ 0.5 s; or a non-cut transition lies between; or the previous word ended a sentence.
- `start` = first word start; `end` = min(last word end + 0.2, next cue start − 0.02), and at least start + 0.4 when that does not pass the next cue.
- Display text: uppercase when the preset says so; leading/trailing punctuation removed except a final `?` or `!`; `{`, `}` removed and `\` replaced by `/` (ASS safety). `text` (for the .srt) is the original words joined by spaces.
- Lines: when the display text is longer than `maxCharsPerLine`, split into ≤ `maxLines` lines at word boundaries with the most even character counts; each word records its `line`.
- Emphasis (when `emphasis.enabled`): plan words (`strong` first) up to `maxPerCue`; with no plan emphasis and `autoKeywords` true: a word containing a digit (`strong`), else the longest letters-only word of ≥ 6 characters not in the stop list of `edit/keywords.js` (`keyword`), up to `maxPerCue`.

### D.5 `validateEdl(edl, { sourceDurationSec, platform })` → `{ edl, notes, errors }`

Clamps in this order and records a note for each change; returns a deep copy; idempotent (validating its own output changes nothing):
1. window inside `[0, sourceDurationSec]`; segments sorted, clipped to the window, overlaps removed (a later start moves to the previous end), pieces under 2 frames dropped; no segment left → `errors: ["Empty edit"]`.
2. All source times rounded to the 1/fps grid; `outStart/outEnd` and `durationSec` recomputed.
3. `durationSec > PLATFORM_SPECS[platform].maxDuration` → drop segments from the end, then trim the last one, until it fits.
4. `durationSec < MIN_CLIP_SEC` → note only.
5. Zooms clipped to `[0, durationSec]`, at least 2 frames, scale ≤ 1.6; an overlapping later zoom is dropped.
6. Transitions only at existing boundaries; `at` recomputed; `durationSec ≤ min(0.6, half the shorter neighbour)`.
7. Cues clipped to `[0, durationSec]`; cues under 0.2 s merged into the previous; words clamped inside their cue; cues sorted, `end ≤ next.start`.
8. Hook `end ≤ durationSec`; `durationSec < 1` → hook disabled.
9. SFX `at` inside `[0, durationSec − 0.05]` (else dropped).
10. Crop `cx, cy` in [0, 1], `zoom` in [1, 2].
11. LUT `path` missing → re-resolve from `skillId + file`; still missing → `lut: null`.
`errors` non-empty means the clip cannot be rendered (process.js marks it `failed` with the error and keeps the pack ready).

`summarizeEdl(edl)` → `EditSummary` (§H.3) and `mapSourceToOutput(edl, srcSec)` → output seconds or null are exported for runner 3/4.

---

## E. Render engine — `backend/pipeline/edit/` (runner 2C)

### E.1 Files

| File | Exports |
|---|---|
| `probe.js` | `probeMedia(path)` → `{ durationSec, width, height, fps, hasAudio }` (parse `ffmpeg -hide_banner -i <path>` stderr: `Duration: hh:mm:ss.cc`, `Video: … <W>x<H>`, `<n> fps` or `<n> tbr`, presence of `Audio:`; no ffprobe — ffmpeg-static ships none); `ffmpegCapabilities()` → `{ path, version, major, filters: Record<name, boolean>, scriptFlag }` (memoized; parses `ffmpeg -hide_banner -filters` and `-version`); `resetCapabilitiesForTests(override)` |
| `analyze.js` | `analyzeWindow` (§D.2) |
| `words.js` | `estimateWordTimings` (§D.2) |
| `segments.js` | `refineWindow`, `candidateSegments` (§D.2) |
| `keywords.js` | `STOP_WORDS` (English + Indonesian, ≈ 150), `autoKeywords(words, max)` |
| `frames.js` | `extractFrames(sourcePath, times, { longSide, grid, outDir, labelPrefix })` → `FrameRef[]` |
| `edl.js` | `buildEdl`, `validateEdl`, `summarizeEdl`, `mapSourceToOutput`, `cropRect(edl, segment)` |
| `ass.js` | `buildAss(edl)` → ASS text (subtitles + hook) or null; `wrapText(text, { fontSize, maxWidthPx, uppercase })` |
| `srt.js` | `buildSrt(edl)` → SRT text or null |
| `grade.js` | `gradeFilters(edl.grade, caps)` → `{ chain: string[], notes }` |
| `graph.js` | `buildVideoGraph(edl, ctx)` / `buildAudioGraph(edl, ctx)` → `{ text, inputs, notes }`; `zoomExpression(zooms, fps)` |
| `sounds.js` | §F.4 |
| `run.js` | `runFfmpegIn(cwd, args, { timeoutMs })` → `{ stdout, stderr }` through the shared limiter (`runFfmpeg` exported from `pipeline/ffmpeg.js`, which gains a `cwd` option) |
| `render.js` | `renderClip({ edl, sourcePath, outDir, baseName, mode?, onProgress? })` → `RenderResult` |
| `storyboard.js` | `makeStoryboard(...)` (§G.1) |
| `checks.js` | `runChecks(...)`, `planChecks(edl, validation /* validateEdl result */)` (§F) |
| `videokit.js` | `videoKitConfigured()`, `videoKitCheck(videoPath, cuts)`, `videoKitVerify(videoPath, expect)` (§F.3) |
| `tmp.js` | `makeTempDir(prefix)`, `removeTempDir(dir)` (3 tries, 200 ms apart, for EBUSY on Windows), `sweepTempDirs(maxAgeMs = 3600000)` |
| `../../lib/safe-zones.js` | `SAFE_AREAS` (copy of `frontend/lib/safe-zones.ts` COVERED_AREAS), `subtitleMargins(platform, position)`, `hookMarginV(platform)` |

### E.2 Render passes (`renderClip`)

```
tmp = makeTempDir(`render-${baseName}-`) under RENDER_TMP_DIR || dataRoot()/tmp
try {
  caps = await ffmpegCapabilities()
  resolve every sound id of edl.audio (sfx + music) → files (code sounds generated into cache/sfx once); unknown id → dropped + note
  ass = buildAss(edl) → tmp/subs.ass   (when caps.ass, else caps.subtitles → same file via `subtitles=filename=subs.ass`, else not burned + note)
  srt = buildSrt(edl) → tmp/out.srt
  LUT → copy to tmp/look.cube; fonts from <skill dir>/assets/fonts and dataRoot()/fonts → tmp/fonts/
  Pass A (audio):  graph → tmp/audio.txt → tmp/mix.wav
  Pass B (measure): loudnorm print_format=json on mix.wav
  Pass C (video):  graph → tmp/video.txt → tmp/out.mp4 (mix.wav muxed with linear loudnorm)
  checks = runChecks({ videoPath: tmp/out.mp4, edl, … })
  storyboard from tmp/out.mp4 → tmp/storyboard.jpg
  credits.md when any kit:/lib: sound was used
  move to outDir: <baseName>.mp4 .srt .ass .storyboard.jpg .checks.json [.credits.md]
} catch → retry once in mode "safe", then once in mode "plain" (below); all three failing → throw the first error
finally { removeTempDir(tmp) }   // also on failure: nothing but deliverables is left
```
`RenderResult = { ok: true, mode: "full" | "safe" | "plain", files: { mp4, srt, ass, storyboard, checks, credits }, durationSec, checks: ChecksReport, storyboardTiles, notes }` (file values are base names inside `outDir`, null when not made).

Modes: **full** = everything; **safe** = no zooms (neither perspective nor zoompan), no LUT, no vignette/grain/sharpen, whip → flash, no sidechain (music at `gainDb − 6`), subtitles and sfx kept; **plain** = one static centre crop of the whole refined window (no segments), no burned text, `.srt` still written, single-pass `loudnorm=I:TP:LRA`, then checks. `checks.renderMode` records the mode; anything but full is a `warn`.

Every ffmpeg run: `-hide_banner -nostdin -y`, `-threads FFMPEG_THREADS`, `-filter_threads FFMPEG_THREADS`, `cwd = tmp`, files inside graphs named relatively. Graph files are passed with `-/filter_complex <file>` when `caps.major ≥ 7`, else `-filter_complex_script <file>` (both verified: 8.1 accepts the old flag with a deprecation line, 6.1 and Debian's 5.1 need it).

Input window: `off = floorToGrid(max(0, window.startSec − 1))`, `len = window.endSec − off + 1`; `-ss <off> -t <len> -i <source>`. Inside graphs every segment uses `srcStart − off` / `srcEnd − off` (3 decimals). Because `fps=<fps>` is applied first and all times sit on the 1/fps grid, video and audio segment lengths are identical frame-exact.

Pass A — `-ss off -t len -i source` [`-ss from -t dur -i sfx…`] [`-i bed.wav`] `<graph flag> audio.txt -map [aout] -t <durationSec> -c:a pcm_s16le -ar 48000 mix.wav` (120 s timeout).
Pass B — `-i mix.wav -af loudnorm=I=<i>:TP=<tp>:LRA=<lra>:print_format=json -f null -`; parse the last `{…}` in stderr (`input_i, input_tp, input_lra, input_thresh, target_offset`). `input_i` of `-inf` (silent) → pass C uses `aresample=48000` only, note. (60 s.)
Pass C — `-ss off -t len -i source -i mix.wav <graph flag> video.txt -map [vout] -map 1:a -af "loudnorm=I=<i>:TP=<tp>:LRA=<lra>:measured_I=<..>:measured_TP=<..>:measured_LRA=<..>:measured_thresh=<..>:offset=<..>:linear=true:print_format=summary,aresample=48000" -c:v libx264 -preset <x264Preset> -crf <crf> -pix_fmt yuv420p -profile:v high -r <fps> -c:a aac -b:a <k>k -ar 48000 -t <durationSec> -movflags +faststart out.mp4` (timeout `max(180 s, 8 s × durationSec + 60 s)`).
Measured on this PC (ffmpeg 8.1, 2 threads): a 4.8 s output with 3 segments, perspective zoom, full grade and ASS rendered in 6.7 s; loudnorm landed at −14.0 LUFS integrated.

### E.3 Video graph (`buildVideoGraph`)

```
[0:v]fps=<fps>,setsar=1,split=<N>[vs0]…[vsN-1];            (no split when N = 1: [0:v]fps=<fps>,setsar=1[vs0])
[vsK]trim=start=<a>:end=<b>,setpts=PTS-STARTPTS,<reframe K>,<edge effects K>[vK];
[v0]…[vN-1]concat=n=<N>:v=1:a=0[vc];                        (N = 1: [v0]null[vc])
[vc]<zoom>[vz];                                              (no zooms: [vc]null[vz])
[vz]<grade chain>,<ass or subtitles>,format=yuv420p[vout]
```
**Reframe** (`cropRect`): source `W×H`, crop zoom `z`. When `W/H ≥ 9/16`: `ch = H / z`, `cw = ch × 9/16`; else `cw = W / z`, `ch = cw × 16/9`; both floored to even integers. `x = clamp(cx·W − cw/2, 0, W − cw)`, `y = clamp(cy·H − ch/2, 0, H − ch)`, rounded.
- subject / center: `crop=w=<cw>:h=<ch>:x=<x>:y=<y>,scale=1080:1920:flags=lanczos,setsar=1`; with `panTo`: `x='<x0>+(<x1>-<x0>)*min(t/<len>,1)'`, same for `y`.
- fit-blur: `split=2[bgK][fgK];[bgK]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,gblur=sigma=<blurSigma>,eq=brightness=-0.06[bbK];[fgK]scale=1080:-2:flags=lanczos[ffK];[bbK][ffK]overlay=(W-w)/2:(H-h)/2,setsar=1` (`scale=-2:1920` when the source is narrower than 9:16). No gblur → `boxblur=20:2`; neither → `scale=1080:-2,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:black`.

**Edge effects** (transitions never overlap segments, so output time = sum of segment lengths; xfade is NOT used because an overlap would blend two pieces of speech). With `d` = transition duration, `len` = segment length:
- `fade` (dip to black): ending segment `fade=t=out:st=<len−d/2>:d=<d/2>:color=black`, next segment `fade=t=in:st=0:d=<d/2>:color=black`.
- `flash`: same with `color=white`.
- `whip`: ending segment `gblur=sigma=40:sigmaV=0.01:enable='gte(t,<len−d/2>)'`, next `gblur=sigma=40:sigmaV=0.01:enable='lte(t,<d/2>)'`; no gblur or safe mode → flash.
- `zoom`: adds a zoom event `{ start: at − d/2, end: at + d/2, scale: 1.10, style: punch, ease: d/2 }` to the zoom expression.
- intro `fade`: first segment `fade=t=in:st=0:d=<fadeSec>`; outro: last segment `fade=t=out:st=<len−fadeSec>:d=<fadeSec>` (fade length capped at len/2).

**Zoom** (`zoomExpression`): with `T = in/<fps>` (the perspective filter exposes the input frame number `in`, not `t`), for zoom k with start `a`, end `b`, scale `s`, ramp in `r` (`push`: `max(ease, b − a − ease)`; `punch`: `ease`; at least 1/fps) and ramp out `q = max(ease, 1/fps)`:
```
Z  = 1 + Σk (s_k − 1) * clip((T − a_k)/r_k, 0, 1) * clip((b_k − T)/q_k, 0, 1)
FX = Σk fx_k * between(T, a_k, b_k) + 0.5  * (1 − Σk between(T, a_k, b_k))
FY = Σk fy_k * between(T, a_k, b_k) + 0.42 * (1 − Σk between(T, a_k, b_k))
X0 = clip(FX*W − W/(2*Z), 0, W − W/Z)        Y0 = clip(FY*H − H/(2*Z), 0, H − H/Z)
perspective=x0='X0':y0='Y0':x1='X0+W/Z':y1='Y0':x2='X0':y2='Y0+H/Z':x3='X0+W/Z':y3='Y0+H/Z':sense=source:interpolation=linear:eval=frame
```
(Z, FX, FY are substituted textually; each option value is wrapped in single quotes; verified on ffmpeg 8.1 and 6.1.) No perspective → `zoompan=z='<Z>':x='<FX>*iw-iw/zoom/2':y='<FY>*ih-ih/zoom/2':d=1:s=1080x1920:fps=<fps>` with commas inside expressions escaped as `\,` (verified). Neither → zooms dropped, note. Validation guarantees zooms never overlap, so the sums never stack.

### E.4 Grade chain (`gradeFilters`)

| Preset | Filters |
|---|---|
| neutral | (none) |
| clean | `eq=contrast=1.04:saturation=1.05` |
| punchy | `eq=contrast=1.12:saturation=1.22:brightness=0.01,curves=preset=medium_contrast` |
| warm | `colortemperature=temperature=5600,eq=contrast=1.04:saturation=1.08` |
| cool | `colortemperature=temperature=7600,eq=contrast=1.05:saturation=0.98` |
| cinematic | `colorbalance=rs=-0.06:gs=-0.02:bs=0.08:rh=0.08:gh=0.02:bh=-0.06,eq=contrast=1.10:saturation=0.92:gamma=0.97,curves=preset=medium_contrast` |
| vivid | `eq=contrast=1.08:saturation=1.35:brightness=0.01` |
| mono | `hue=s=0,eq=contrast=1.15` |
| vintage | `curves=preset=vintage,eq=saturation=0.9:contrast=1.03` |

Then, in order: LUT — strength 1: `lut3d=file=look.cube:interp=tetrahedral`; strength < 1: `split=2[gA][gB];[gB]lut3d=file=look.cube:interp=tetrahedral[gL];[gA][gL]blend=all_mode=normal:all_opacity=<strength>` (labels made unique per graph); vignette (`v ≥ 0.05`): `vignette=angle=<0.9·v, 3 decimals>`; grain (`g ≥ 1`): `noise=alls=<round(g)>:allf=t`; sharpen (`s ≥ 0.05`): `unsharp=lx=5:ly=5:la=<s>:cx=5:cy=5:ca=0`. Grain and sharpen come before the subtitles so text stays crisp. A missing filter drops only that filter (note). Every string above was run on ffmpeg 8.1 and ffmpeg-static 6.1 (2026-11-18).

### E.5 ASS subtitles and hook (`buildAss`)

Script header (exact; `WrapStyle: 0` is a safety net, lines are broken by the code):
```
[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 0
ScaledBorderAndShadow: yes
YCbCr Matrix: TV.709

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Sub,<font>,<fontSize>,<primary>,<secondary>,<outline>,<back>,<-1|0>,0,0,0,100,100,0,0,<1|3>,<outlineWidth>,<shadowDepth>,<alignment>,<marginL>,<marginR>,<marginV>,1
Style: Hook,<font>,<fontSize>,<text>,<text>,<boxOrOutline>,&H00000000,-1,0,0,0,100,100,0,0,<3|1>,<26|5>,0,8,90,90,<marginV>,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
```
Colours: `#RRGGBB[AA]` → `&HTTBBGGRR` with `TT = 255 − AA` (ASS alpha is transparency; `#000000B3` → `&H4C000000`). Inline colour overrides use `\1c&HBBGGRR&`. Times `H:MM:SS.cc` (centiseconds, rounded).
Sub style mapping: `box: false` → BorderStyle 1, Outline = `outlineWidth`, Shadow = `shadowDepth`, OutlineColour = `outlineColour`, BackColour = `backColour`. `box: true` → BorderStyle 3 (libass draws the box in OutlineColour — verified), OutlineColour = `backColour`, Outline = max(outlineWidth, 12) (box padding), Shadow 0. `fill` effect: PrimaryColour = `highlightColour` (sung), SecondaryColour = `primaryColour` (not yet sung); other effects: both = `primaryColour`.
Hook style: `box` → BorderStyle 3, OutlineColour = `boxColour`, Outline 26; `plain` → BorderStyle 1, OutlineColour = `boxColour`, Outline 5. Alignment 8 (top centre), MarginV = `hookMarginV(platform)`.

Safe placement (`lib/safe-zones.js`, from the frontend's COVERED_AREAS): subtitle `marginV` (bottom, alignment 2) = round((bottom covered share + 0.03) × 1920): tiktok 442, instagram 538, x 346; `marginL = marginR` = 160 on tiktok and instagram (clear of the side buttons), 90 on x; alignment 5 (center) ignores marginV. Hook `marginV` = round(hookTop × 1920): tiktok 211, instagram 288, x 173.

Line fitting (`wrapText`): estimated width = characters × fontSize × (0.62 uppercase bold, 0.56 otherwise) × (activeScale or emphasis scale, whichever is larger, / 100). Available width = 1080 − marginL − marginR (hook: 900). Break into the fewest lines (≤ 3 hook, ≤ maxLines subs) that fit; still too wide → lower the font size for that event with `\fs<n>` down to 70 % of the style size. Explicit breaks are written as `\N`.

Events per effect (`E` = emphasis colour for the word's level: keyword → colours[0], strong → colours[1] ?? colours[0]; `H` = highlightColour; `P` = popInFromScale; `A` = activeScale; `S` = emphasis scale):
- Pop-in (when `popInMs > 0`, on the first event of each cue only): prefix `{\fscx<P>\fscy<P>\t(0,<popInMs>,\fscx100\fscy100)}`.
- Emphasised word (any effect except line when emphasis is off): `{\1c&H<E>&\fscx<S>\fscy<S>}WORD{\r}`.
- `karaoke` — one Dialogue per word of the cue, covering `[word.start, nextWord.start)` (the last word until cue end); the full cue text, the active word as `{\1c&H<H>&\fscx<A>\fscy<A>}WORD{\r}` (an emphasised active word uses its emphasis colour and max(A, S)).
- `pop` — one Dialogue per word: text = the words spoken so far; the newest word gets `{\fscx<P>\fscy<P>\t(0,<popInMs or 100>,\fscx<A>\fscy<A>)\t(<popInMs>,<popInMs+80>,\fscx100\fscy100)}`.
- `fill` — one Dialogue per cue; each word prefixed `{\kf<centiseconds of the word>}` (gaps added to the following word).
- `line` — one Dialogue per cue with `{\fad(80,80)}`.
- Hook — one Dialogue on layer 2 from `hook.start` to `hook.end`: `bounce` → `{\fad(120,200)\fscx80\fscy80\t(0,180,\fscx104\fscy104)\t(180,260,\fscx100\fscy100)}`; `fade` → `{\fad(250,250)}`; `slide` → `{\fad(150,200)\move(540,<marginV−60>,540,<marginV>,0,220)\an8}`. Lines joined with `\N`.
- Layers: subtitles 1, hook 2. During the hook, lower-third subtitles still show (they do not overlap: hook top, subtitles bottom); with `position: center` subtitles start after `hook.end`.

These tags were rendered with libass on this PC (karaoke highlight, emphasis colours, pop-in, box hook) and looked right; the only fault found was an unwrapped hook running off the frame, which `wrapText` prevents.

### E.6 Audio graph (`buildAudioGraph`)

```
[0:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,asplit=<N>[as0]…;
[asK]atrim=start=<a>:end=<b>,asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.012,afade=t=out:st=<len−0.012>:d=0.012[aK];
      (first segment: intro fade → afade=t=in:d=<fadeSec>; last: outro → afade=t=out:st=<len−fadeSec>:d=<fadeSec>)
[a0]…concat=n=<N>:v=0:a=1[voice0];
[voice0]highpass=f=<hp>,afftdn=nf=-25,acompressor=threshold=-18dB:ratio=3:attack=10:release=150:makeup=2[voice];   (each only when on)
[<i>:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,volume=<gainDb>dB,adelay=delays=<ms>:all=1[sfxK];
[<m>:a]aformat=…,atrim=end=<durationSec>,volume=<gainDb>dB,afade=t=in:st=0:d=<fadeIn>,afade=t=out:st=<dur−fadeOut>:d=<fadeOut>[bed];
[voice]asplit=2[vmix][vkey];  [bed][vkey]sidechaincompress=threshold=0.02:ratio=<1+duckDb/2>:attack=20:release=350:makeup=1[bedduck];
[vmix][sfx0]…[bedduck]amix=inputs=<n>:duration=first:normalize=0:dropout_transition=0[aout]
```
Without music, `[voice]` goes straight into amix; with no sfx and no music, `[voice]anull[aout]`. A source with no audio uses an extra input `-f lavfi -t <len> -i anullsrc=r=48000:cl=stereo` in place of `[0:a]`. A library sound with a region is input as `-ss <from> -t <dur> -i <file>`; a library bed shorter than the clip gets `aloop=loop=-1:size=2147483647` before `atrim`. Code-made beds are generated at the clip's length (§F.4). Missing `sidechaincompress` → bed at `gainDb − 6` with no ducking (note); missing `acompressor`/`afftdn` → skipped (note).

### E.7 Filter probing and degradation

`ffmpegCapabilities()` runs once per process (memoized) and is reported by `/api/health` as `ffmpeg: { available, path, version, filters: { … }, missing: [ … ] }`.
- Required (render refuses to start without them; clip marked failed, pack still ready): `trim, atrim, setpts, asetpts, concat, crop, scale, fps, setsar, format, afade, aformat, amix, adelay, volume, loudnorm, anull, null, split, asplit`.
- Optional, with fallback: `ass` → `subtitles` → not burned (.srt still delivered, `subtitles.burned` warn) · `perspective` → `zoompan` → no zooms · `lut3d`, `blend`, `eq`, `curves`, `colortemperature`, `colorbalance`, `hue`, `vignette`, `noise`, `unsharp` → that filter skipped · `gblur` → `boxblur` → plain pad (fit-blur), flash (whip) · `sidechaincompress` → fixed −6 dB bed · `acompressor`, `afftdn`, `highpass` → skipped · `drawgrid` → frames without grid · `blackdetect`, `freezedetect`, `silencedetect`, `ebur128`, `volumedetect`, `signalstats` → that check `skipped` · `tile` → no storyboard (null).
Note: `ffmpegPath()` prefers `ffmpeg-static` (on this PC ffmpeg 6.1.1 essentials, which has every filter above) over the system ffmpeg 8.1.2; `FFMPEG_PATH` overrides. Docker uses Debian's ffmpeg (5.1, `-filter_complex_script`).

### E.8 Concurrency, deliverables, cleanup

- Keep the existing limiter: every ffmpeg run (analysis, frames, passes A–C, checks, storyboard, sfx generation) goes through `runFfmpeg` in `pipeline/ffmpeg.js` (`FFMPEG_MAX_PARALLEL`, default 2; `FFMPEG_THREADS`, default 2). Clips may render concurrently; the limiter bounds processes.
- Deliverables per clip in `clipsDir()` (flat, so `/api/media/clips/<file>` keeps working): `<clipId>.v<rev>.mp4`, `.srt`, `.ass`, `.storyboard.jpg`, `.checks.json`, and `.credits.md` only when a `kit:`/`lib:` sound was used. The EDL lives in `clips.edl` (served by `GET /api/clips/:id/edl`). Revision numbers start at 1 for the first render; files of the previous revision are deleted only after the new render succeeded.
- Temp: one dir per render (`render-<baseName>-XXXX`) and per planning step (`plan-<jobId>-XXXX`) under `RENDER_TMP_DIR || dataRoot()/tmp`, removed in `finally`. `sweepTempDirs()` runs at server start (runner 3) and removes `render-*`/`plan-*` older than 1 h.
- Demo sample: renders depend only on the EDL and the fixture video, so runner 3 caches all deliverables of a fixture clip under `sourcesDir()/fixture-edl-<sha1(JSON of edl without clipId)>.<ext>` and copies them (generalizing `copyCachedClip`).

---

## F. Checks, verify, sounds (runner 2C)

### F.1 Built-in checks (`checks.js`)

`planChecks(edl, validation)` runs before the render; `runChecks({ videoPath, edl, sourceHadAudio, renderMode, burnedSubtitles, tmpDir })` after it, and returns the full `ChecksReport` (`backend/schemas/checks.schema.json`, plan checks included). `status` = worst status (`skipped` counts as pass).

| Check id | How | pass | warn | fail |
|---|---|---|---|---|
| `plan.edl` | validateEdl result | no errors, no notes | notes present (message: first 3) | errors (the clip is not rendered) |
| `plan.duration` | `edl.durationSec` | MIN_CLIP_SEC ≤ d ≤ platform max | d < MIN_CLIP_SEC | — |
| `plan.safe_area` | every cue line's estimated width after font reduction ≤ available width | fits | does not fit | — |
| `plan.hook_fit` | hook lines ≤ 3 and fit | fits / no hook (skipped) | does not fit | — |
| `verify.size` | `probeMedia` | 1080×1920 | — | anything else |
| `verify.fps` | `probeMedia` | = output.fps (±0.01) | — | otherwise |
| `verify.duration` | `probeMedia` vs `edl.durationSec` | Δ ≤ 0.10 s | Δ ≤ 0.50 s | Δ > 0.50 s |
| `verify.frames` | last `frame=` of `ffmpeg -i out.mp4 -map 0:v:0 -c copy -f null -` | round(d × fps) ± 1 | otherwise | — |
| `verify.audio` | audio stream present | yes | — | no |
| `verify.platform_max` | d vs `PLATFORM_SPECS[platform].maxDuration` | d ≤ max + 0.05 | — | longer |
| `video.black` | blackdetect, ranges overlapping an intro/outro fade or a fade transition (±0.15 s) ignored | none left | total < 1.0 s | total ≥ 1.0 s or > 10 % of d |
| `video.freeze` | freezedetect | none ≥ 2 s; or reframe mode fit-blur (static screens are normal: message only) | any ≥ 2 s | frozen ≥ 50 % of d |
| `audio.silence` | silencedetect −45 dB, 1.5 s | none | any (when jumpCuts is on) | mean volume < −60 dB while the source had audio |
| `audio.loudness` | ebur128 integrated I | \|I − target\| ≤ 1.0 LU | ≤ 2.0 LU | > 2.0 LU |
| `audio.true_peak` | ebur128 true peak | ≤ tp + 0.5 dB | ≤ 0.0 dBTP | > 0.0 dBTP |
| `audio.clipping` | volumedetect max_volume | ≤ −0.3 dB | > −0.3 dB (the kit's CLIPPING rule) | — |
| `subtitles.burned` | the graph used `ass`/`subtitles` and the ASS had ≥ 1 event | burned | enabled but not burned | — (disabled → skipped) |
| `render.mode` | RenderResult.mode | full | safe or plain | — |
| `videokit.check` | §F.3 | kit says OK | issues, or could not run | — (not configured → skipped) |
| `videokit.verify` | §F.3 | OK | FAIL or could not run | — (not configured → skipped) |

Detection pass (one ffmpeg run on the rendered file):
```
ffmpeg -hide_banner -nostdin -i out.mp4 -filter_complex
 "[0:v]blackdetect=d=0.25:pix_th=0.10:pic_th=0.98,freezedetect=n=-60dB:d=2[vo];[0:a]asplit=3[x][y][z];[x]ebur128=peak=true:framelog=quiet[ao1];[y]silencedetect=n=-45dB:d=1.5[ao2];[z]volumedetect[ao3]"
 -map "[vo]" -map "[ao1]" -map "[ao2]" -map "[ao3]" -f null -
```
Parse: `black_start:<s> black_end:<e> black_duration:<d>`; `lavfi.freezedetect.freeze_start: <s>` / `freeze_duration` / `freeze_end`; the ebur128 `Summary:` block (`I: <x> LUFS`, `LRA: <x> LU`, and under `True peak:` the line `Peak: <x> dBFS`); `silence_start`/`silence_end`; `mean_volume`/`max_volume`. Measured on the test render: I −14.0 LUFS, true peak −8.6 dBFS, no black or freeze findings.

### F.2 Report file

`<clipId>.v<rev>.checks.json` = the `ChecksReport`; `clips.checks` stores the same JSON. The API exposes `{ status, renderMode, items: [{ id, status, message }] }`.

### F.3 video-kit adapter (`videokit.js`)

- On when `VIDEO_KIT_DIR` is set and `<VIDEO_KIT_DIR>/build.mjs` exists. Read-only: RepostAI never writes in the kit, never passes `--out`, and never runs `final`, `new`, `clean`, `draft` or `sounds add`.
- Both commands run with `cwd` = the render temp dir and `--root <that dir>`; it has no `video.json`, so the kit runs ad hoc and writes nothing (it writes `check.jpg` only with `--out` or inside a video folder). `node` is `process.execPath`; `windowsHide: true`; timeout 120 s each. The kit may delete stale `vidkit-*` temp folders of its own crashed runs; that is its housekeeping.
- check: `node <kit>/build.mjs check --video <abs mp4> --root <tmp> --cuts <t1,t2,…>` where the cuts are every segment boundary, punch zoom start and end, non-cut transition and the hook end (output seconds, 2 decimals, so deliberate cuts are expected). stdout: `OK: no issues` → `checkOk: true`; `ISSUES <n>` → `false`; lines starting `  - ` → `issues`; lines starting `  info: ` → `info`; neither marker → `checkOk: null` with issue `video-kit check could not run: <first stderr line>`.
- verify: `node <kit>/build.mjs verify <abs mp4> --size 1080x1920 --fps <fps> --seconds <edl.durationSec> --audio --root <tmp>`. stdout: the first line containing `x1920` → `verifyLine`; a line equal to `OK` → `verifyOk: true`; a line starting `FAIL` → `false` (its text becomes an issue). The kit demands exactly round(seconds × fps) frames and |duration − seconds| ≤ 0.05 s, which grid snapping meets.
- Kit findings are `warn`, never `fail` (its motion heuristics may flag deliberate punch-ins).

### F.4 Sound library (`sounds.js`)

Ids: `sfx:whoosh`, `sfx:pop`, `sfx:tick`, `sfx:riser`, `sfx:hit` (one-shots made in code), `bed:pad`, `bed:pulse` (music beds made in code), `kit:<id>[:<region>]` from `VIDEO_KIT_DIR/sounds/sounds.json`, `lib:<id>[:<region>]` from `(SOUNDS_DIR || dataRoot()/sounds)/sounds.json`. Both JSON files follow `backend/schemas/sound-library.schema.json` (the kit's format). The kit's `synth:*` sounds are made by the kit's own Python mixer inside a video folder and are not available to RepostAI.

Exact lavfi sources (each verified on ffmpeg 8.1; `AF` = `aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo`, `<D>` = bed length in seconds):
```
sfx:whoosh  anoisesrc=d=0.45:c=pink:r=48000:a=0.5,bandpass=f=1400:width_type=o:w=2.5,volume='if(lt(t,0.28),t/0.28,max(0,(0.45-t)/0.17))':eval=frame,AF
sfx:pop     aevalsrc='0.8*sin(2*PI*(700*t-2600*t*t))*exp(-38*t)':s=48000:d=0.12,AF
sfx:tick    aevalsrc='0.6*sin(2*PI*2200*t)*exp(-160*t)':s=48000:d=0.05,AF
sfx:riser   aevalsrc='0.35*sin(2*PI*(180*t+520*t*t))*(t/1.2)':s=48000:d=1.2,afade=t=out:st=1.08:d=0.12,AF
sfx:hit     aevalsrc='0.9*sin(2*PI*(95*t-45*t*t))*exp(-7*t)':s=48000:d=0.6,AF
bed:pad     aevalsrc='0.10*(sin(2*PI*220*t)+0.8*sin(2*PI*277.18*t)+0.7*sin(2*PI*329.63*t)+0.5*sin(2*PI*110*t))*(0.75+0.25*sin(2*PI*0.2*t))':s=48000:d=<D>,lowpass=f=1600,AF
bed:pulse   aevalsrc='0.7*sin(2*PI*(110*mod(t,0.5)-110*mod(t,0.5)*mod(t,0.5)*4))*exp(-14*mod(t,0.5))+0.05*sin(2*PI*880*t)*lt(mod(t,0.25),0.03)':s=48000:d=<D>,lowpass=f=2400,AF
```
Generation (once, into `dataRoot()/cache/sfx/`): `ffmpeg -f lavfi -i "<source>" -c:a pcm_s16le <name>.raw.wav`, measure `volumedetect` `max_volume` M, then `ffmpeg -i <name>.raw.wav -af volume=<(−1 − M), 1 decimal>dB -c:a pcm_s16le <name>.wav` and delete the raw file, so every code sound peaks at −1 dBFS and a cue's `gainDb` means the same for every sound (as in the kit). Raw peaks measured: whoosh −21.3, pop −5.1, tick −7.7, riser −13.0, hit −4.1, pad −14.1, pulse −5.9 dBFS. Beds are generated per length: `bed-pad-<ceil(D)>s.wav`. Generation runs through the shared limiter; concurrent requests for the same file share one generation (the pattern of `copyFromCache` in ffmpeg.js).

```js
export async function listSounds()                     // → SoundInfo[] (code always; kit/library when their sounds.json parses; regions listed as id:region)
export async function resolveSound(id, { durationSec })// → SoundInfo & { path } | null
export function creditsMarkdown({ title, platform, fileName, renderedAt, used /* [{ sound: SoundInfo, at: number }] */ }) // → string | null
// SoundInfo = { id, origin: "code" | "kit" | "library", what, path, from, dur, licence, attributionRequired, author, source, credit }
// code sounds: licence "none (generated by RepostAI)", author "RepostAI", source null, credit null, attributionRequired false
```

Credits file (`<clipId>.v<rev>.credits.md`, written only when a `kit:` or `lib:` sound is used; never burned on screen):
```markdown
# Sound credits

Clip: TikTok clip of "<source title>" (<clipId>.v<rev>.mp4), rendered 2026-11-18 by RepostAI.
Credits are not shown on screen.

## Attribution
- Osprey (Pandion haliaetus), recorded by Lawrence Shove, © The British Library Board, CC BY-SA 4.0, via Wikimedia Commons

## Every sound in this clip
| Sound | What | Licence | Author | Source | Used at |
|---|---|---|---|---|---|
| kit:osprey_bl:pair08 | Osprey (Pandion haliaetus) calls … | CC BY-SA 4.0 | Lawrence Shove; © The British Library Board (W1CDR0001434 BD8) | https://commons.wikimedia.org/… | 3.20 s |
| sfx:whoosh | Swish (made in code) | none (generated by RepostAI) | RepostAI | — | 1.10 s, 6.40 s |
```
`## Attribution` lists each `credit` once for sounds with `attribution_required`; with none it reads `No attribution required.` Pipes inside cells are escaped as `\|`.

---

## G. Storyboard and re-edit

### G.1 Storyboard (`storyboard.js`, 2C)

`makeStoryboard({ edl, videoPath | null, sourcePath, outPath, tmpDir })` → `{ path, tiles: [{ t, segment }], width, height }` or null when `tile` is missing.
- Times: `t0 = min(0.5, d/2)` (the hook frame) plus each segment's output midpoint; more than 12 → keep `t0` and subsample the rest evenly to 11. Frame numbers `round(t × fps)`, made unique (+1 on collision).
- Layout: `cols = min(4, n)`, `rows = ceil(n / cols)`, tiles 270×480, `padding=6`, `margin=6`, `color=0x1E1E1E`; size `W = 12 + cols·270 + (cols − 1)·6`, `H = 12 + rows·480 + (rows − 1)·6`.
- Filter: `select='eq(n\,K1)+eq(n\,K2)+…',scale=270:480,tile=layout=<cols>x<rows>:nb_frames=<n>:padding=6:margin=6:color=0x1E1E1E,ass=filename=board.ass`.
- `board.ass`: PlayRes = W×H, one style `Label` (Arial 22, white, black outline 2, alignment 1), one Dialogue per tile from `0:00:00.00` to `9:00:00.00`: `{\pos(<x+10>,<y+470>)}<segment> · <m:ss.s>` (x, y = the tile's top-left). Never `drawtext` (§ conventions).
- From the final mp4 (normal mode): `ffmpeg -i out.mp4 -vf "<filter>" -frames:v 1 -update 1 storyboard.jpg` (cwd = tmp).
- From the EDL before any render (approval mode): pass C's video graph with `[vout]` replaced by `…,format=yuv420p,<filter>[board]`, `-map [board] -frames:v 1 -update 1 storyboard.jpg`, no audio. It shows crops, zooms, grade, subtitles and hook exactly as the final will.

### G.2 Re-edit one clip

`POST /api/clips/:id/re-edit` (runner 3: `http/clip-reedit.js` + `pipeline/reedit.js`). Body, at least one field: `{ skillId?: string, tweaks?: object /* partial preset */, hook?: string /* ≤ 120 chars */, instructions?: string /* ≤ 500 chars */, replan?: boolean }`.
Responses: `202 { clip }` (renderStatus `rendering`, or `storyboard` in approval mode) · `400` empty/invalid body · `400 { error: "Instructions need Claude. Set ANTHROPIC_API_KEY or use the controls." }` · `404` · `409` job not `ready`/`storyboard_review`, or the clip is already rendering · `422 { error, errors }` unknown skill or tweaks that fail validation.
Flow:
1. `skill = getSkill(skillId ?? clip.skillId ?? DEFAULT_SKILL_ID)`; `preset = applyTweaks(skill.preset, tweaks ?? {})`.
2. Insert `clip_edits { rev: clip.renderRev + 1, request }`; `render_status = 'rendering'`.
3. Deferred: window = the clip's stored `edl.window` (no refineWindow, so word indices stay stable); D.1 steps 1, 2, 4, 5; plan = `planEdits` for this one clip with `instructions` and `previousPlans: [edl.plan]` when `instructions` or `replan` and Claude is configured, else the stored `edl.plan` (indices past the new word list are dropped by normalization); hook text = `hook ?? clip.titleCard ?? clip.hook`.
4. `buildEdl` → `validateEdl` → `renderClip` (baseName `<clipId>.v<rev>`) → update the clip (edl, render_rev, render_status `ready`, assets, checks, skill_id, skill_version, title_card, planner) and reset review: `status = 'needs_review'`, `reviewed_at = NULL` (edited hook/caption are kept). Delete the previous revision's files.
5. Failure → `render_status = 'failed'`, `render_error`; the previous revision stays playable.
In a `storyboard_review` job the same flow stops after a new storyboard (revision 0 files are replaced).

The re-edit is learning input: `clip_edits` rows go into the next `distillStyle` (§B.3.4).

### G.3 Storyboard approval mode

`STORYBOARD_APPROVAL=true` (default false). The value is read when a job starts and stored in `jobs.storyboard_approval`, so a restart never changes a running job. After `editing`, each clip gets its EDL and `<clipId>.v0.storyboard.jpg` (from the EDL) with `render_status = 'storyboard'`, and the job waits in `storyboard_review`. `POST /api/jobs/:id/render` → `202 { ok: true }` and continues with `rendering → checking → ready`. Retry (`POST /api/jobs/:id`) on a `storyboard_review` job → 409.

---

## H. Data model, API and frontend

### H.1 SQLite migration (runner 3, `db/client.js connect()`)

All additions are `ensureColumn(...)` (nullable or with defaults) or `CREATE TABLE IF NOT EXISTS`, so every existing row still loads:
```
jobs   + skill_id TEXT, analyzer_note TEXT, source_kind TEXT, plan TEXT (normalized pack plan JSON),
         source_meta TEXT (probeMedia JSON), storyboard_approval INTEGER NOT NULL DEFAULT 0
clips  + skill_id TEXT, skill_version TEXT, skill_reason TEXT, title_card TEXT, planner TEXT, edl TEXT,
         render_rev INTEGER NOT NULL DEFAULT 0, render_status TEXT, render_error TEXT, checks TEXT, assets TEXT
CREATE TABLE IF NOT EXISTS clip_edits (id TEXT PRIMARY KEY, clip_id TEXT NOT NULL, job_id TEXT NOT NULL,
         rev INTEGER NOT NULL, request TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS clip_edits_clip_idx ON clip_edits(clip_id);
director_messages, director_memory, director_calls: db/director.js (§B.7)
```
`mapClip` defaults: `renderStatus = row.render_status ?? (row.video_path ? "legacy" : "skipped")`, `renderRev = row.render_rev ?? 0`, `edl/checks = parseJson(..., null)`, `assets = parseJson(row.assets, {})`. `assets` JSON = `{ srt, ass, storyboard, checks, credits, storyboardTiles }` (file base names in `clipsDir()`). `deleteJob` also deletes `clip_edits` rows and every file in `clipsDir()` whose name starts with `<clipId>.` (all revisions and the legacy `<clipId>.mp4`); director messages stay (history). New functions: `updateClipRender(id, patch)`, `insertClipEdit(row)`, `listClipEdits({ limit, includeSandbox })`, `failInterruptedRenders(message)`.

### H.2 HTTP changes (runner 3)

| Method | Path | Change |
|---|---|---|
| GET | `/api/health` | `{ ok, db, ports, ffmpeg: { available, path, version, filters, missing }, claude: { configured, ok, model, fallbacks, error }, videoKit: { configured, ok, dir }, skills: { count, builtin, user, errors } }`; `minds` removed; never calls the Claude API |
| POST | `/api/jobs` | optional `skillId` (JSON or multipart); unknown → `400 { error: "Unknown skill" }` |
| GET | `/api/jobs/:id` | job gains `skillId, analyzerNote, sourceKind, storyboardApproval`; clips gain the fields of §H.3 |
| POST | `/api/jobs/:id/render` | new (§G.3) |
| POST | `/api/clips/:id/re-edit` | new (§G.2) |
| GET | `/api/clips/:id/edl` | new: `{ edl, summary }` |
| GET/POST/DELETE | `/api/skills…` | new (§C.7) |
| GET | `/api/sounds` | new: `{ sounds: [{ id, origin, what, licence, attributionRequired, author, source }] }` |
| GET | `/api/director` | new: `DirectorStatus` |
| GET | `/api/director/history?limit=40` | new: `{ messages: DirectorMessage[] }` (oldest first) |
| POST | `/api/director/messages` | new: `{ text }` → `202 { ok, queued: true, messageId }` |
| GET | `/api/director/memory` | new: `{ memory: StyleMemoryView, versions: [{ version, createdAt, source, ruleCount }] }` |
| POST | `/api/director/rules` | new: `{ text, kind, platform, scope }` → `200 { memory }` |
| DELETE | `/api/director/rules/:id` | new: `200 { memory }` |
| GET | `/api/director/calls?limit=20` | new: `{ calls: DirectorCall[] }` |
| * | `/api/mind…` | removed (404) |
| GET | `/api/media/:kind/:file` | Content-Type by extension: `.mp4` video/mp4, `.srt` application/x-subrip; charset=utf-8, `.ass` text/plain; charset=utf-8, `.jpg` image/jpeg, `.json` application/json, `.md` text/markdown; charset=utf-8; Range handling stays for mp4 |

Preview (sandbox) requests: director POSTs store rows with `sandbox = 1`; skills POST/DELETE are refused (§C.7).

### H.3 `frontend/lib/api.ts` (runner 4 writes the types; runner 3 serializes exactly this)

```ts
export type Analyzer = "claude" | "claude_saved" | "fallback" | "minds" | "minds_saved" | null;
export type JobStatus = "queued" | "fetching_source" | "analyzing" | "editing" | "storyboard_review" | "rendering" | "checking" | "ready" | "failed" | "clipping";
// JobProgress.step: "captions" | "download" | "probe" | "frames" | "director" | "fallback_plan" | "audio" | "edit_plan" | "edl" | "storyboard" | "render" | "checks"
// JobSummary gains: analyzer: Analyzer; analyzerNote?: string | null; skillId?: string | null; storyboardApproval?: boolean
// JobDetail gains: sourceKind?: string | null
export type RenderStatus = "pending" | "rendering" | "storyboard" | "ready" | "failed" | "skipped" | "legacy";
// skipped = no render possible (no source video or no ffmpeg); legacy = a clip cut by the old pipeline. A safe/plain render is "ready" with checks.renderMode saying so.
export type EditSummary = {
  durationSec: number; windowSec: number; removedSec: number; cuts: number; wordsRemoved: number;
  reframeMode: "subject" | "center" | "fit-blur"; zooms: number;
  transitions: Partial<Record<"fade" | "flash" | "zoom" | "whip", number>>;
  subtitleEffect: "karaoke" | "pop" | "fill" | "line" | null; emphasisWords: number; hook: boolean;
  grade: string; lut: boolean; sfx: number; music: string | null; loudnessLufs: number; notes: string[];
};
export type ClipChecks = { status: "pass" | "warn" | "fail"; renderMode: "full" | "safe" | "plain";
  items: Array<{ id: string; status: "pass" | "warn" | "fail" | "skipped"; message: string }> };
// ClipPackage gains:
//   skillId: string | null; skillName: string | null; skillReason: string | null;
//   planner: "claude" | "claude_saved" | "fallback" | null;
//   renderStatus: RenderStatus; renderError: string | null; renderRev: number;
//   titleCard: string | null; hookBurned: boolean;            // hookBurned = edl?.hook.enabled === true
//   edit: EditSummary | null; checks: ClipChecks | null;
//   assets: { srtUrl: string | null; assUrl: string | null; storyboardUrl: string | null; checksUrl: string | null; creditsUrl: string | null; edlUrl: string | null };
//   transcriptCues: Array<{ start: number; end: number; text: string }> | null;   // output-time cues of edited clips
//   storyboardTiles: Array<{ t: number; segment: string }> | null;
export type SkillSummary = { id: string; name: string; description: string; version: string; tags: string[]; bestFor: string[];
  source: "builtin" | "user"; overridesBuiltin: boolean; extends: string | null; valid: boolean };
export type SkillDetail = SkillSummary & { body: string; preset: Record<string, any>; rawPreset: Record<string, any>; assets: string[] };
export type StyleMemoryView = { version: number; updatedAt: number | null; source: "claude" | "manual" | null;
  rules: Array<{ id: string; text: string; kind: "keep" | "avoid"; platform: "all" | "tiktok" | "instagram" | "x"; scope: string; evidence: number; source: "claude" | "manual" }>;
  skillPreferences: Array<{ skillId: string; platform: string; weight: number; reason: string }>; summary: string; changes: string[] };
export type DirectorStatus = { configured: boolean; ok: boolean; model: string; fallbacks: boolean; error: string | null;
  efforts: Record<"plan" | "edit" | "drafts" | "distill" | "followUp" | "chat", string>; tenets: string[]; memory: StyleMemoryView;
  usage24h: { calls: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheHitRatio: number } };
export type DirectorMessage = { id: string; role: "user" | "director" | "event"; kind: "chat" | "follow_up" | "memory_update" | "pack_event";
  text: string; jobId: string | null; createdAt: number; error?: string | null };
export type DirectorCall = { id: string; task: string; model: string | null; effort: string | null; ok: boolean; stopReason: string | null;
  errorKind: string | null; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheCreationTokens: number; ms: number; createdAt: number };
export type ReEditRequest = { skillId?: string; tweaks?: Record<string, unknown>; hook?: string; instructions?: string; replan?: boolean };
export type SoundSummary = { id: string; origin: "code" | "kit" | "library"; what: string; licence: string; attributionRequired: boolean; author: string; source: string | null };
// Health gains claude, ffmpeg.{version, filters, missing}, videoKit, skills; loses minds.
// Removed: MindMessage, MindDesk, getMindDesk, getMindHistory, seedMindTenets, sendMindMessage, equipMindSkill.
// Added functions: listSkills, getSkill, saveSkill, deleteSkill, listSounds, reEditClip, getClipEdl, renderJob,
//   getDirector, getDirectorHistory, sendDirectorMessage, getDirectorMemory, addDirectorRule, deleteDirectorRule, getDirectorCalls.
```
`cacheHitRatio = cacheRead / (cacheRead + cacheCreation + input)` over the last 24 h of `director_calls`. Asset URLs are `/api/media/clips/<file>`; `edlUrl` is `/api/clips/<id>/edl`.

### H.4 Frontend changes (runner 4; behaviour and data, not pixels)

1. **Desk** (`ingest-form.tsx`): an "Edit style" choice: Auto (the Director picks per clip) plus every skill from `GET /api/skills` (name, description). The choice is remembered per browser (localStorage, wrapped in try/catch) and sent as `skillId` (omitted for Auto). When `health.claude.configured` is false, a short line says clips will be edited by the chosen skill (or Clean minimal) without AI.
2. **Processing** (`processing-stage.tsx`, `lib/progress.ts`): stages and labels — Reading source · Choosing moments · Planning edits (clip n of 3) · Rendering clip n of 3 · Checking · Storyboards ready (approval mode); spans per §A.3.
3. **Clip card** (`clip-card.tsx`):
   - plays the rendered mp4; the CSS hook overlay is shown only when `hookBurned` is false (legacy clips), so the title is never doubled;
   - a skill badge (skillName) with `skillReason` on hover/focus, and the planner (Director / saved answer / rule-based);
   - edit summary chips from `edit` (e.g. "−4.2 s dead air · 9 cuts · 3 zooms · karaoke captions · punchy grade · 2 sounds"), with `edit.notes` in a details disclosure;
   - a checks badge (pass/warn/fail) opening the item list; `renderMode` safe/plain shown as a warning;
   - the storyboard thumbnail opening the full image; tile tooltips from `storyboardTiles`;
   - downloads: MP4, .srt (`assets.srtUrl`, falling back to the frontend-built .srt only for legacy clips, because jump cuts move every timestamp), .ass, credits (when present);
   - "Re-edit": skill select, quick tweaks (caption effect, zoom on/off and strength 1.05–1.35, grade preset from the skill's `allowedPresets`, music on/off, sound effects on/off), hook text (prefilled with `titleCard`), an instruction box shown only when Claude is configured; sends `ReEditRequest`, shows a rendering state and polls the job until `renderRev` grows or `renderStatus` is failed; warns that a re-edit sends the clip back to review;
   - after the creator edits the hook in review and it differs from `titleCard`: a hint "The video still shows the old title" with a one-click re-edit `{ hook }`.
4. **Storyboard review** (job status `storyboard_review`): cards show storyboards instead of video, re-edit works (storyboard only), and a sticky "Render final videos" button calls `renderJob(id)`.
5. **Skills page** (`/skills`, new): list (name, description, tags, built-in/user, overrides), detail (body as preformatted text, preset grouped by pacing, framing, zoom, transitions, captions, hook, grade, audio), "Duplicate and edit" of any skill into a user skill (`extends` = the source id, a form for the common parameters), delete for user skills, the `errors` list.
6. **Director page** (`/director`, replaces `/mind`; `/mind` redirects): status (configured, model, ok/error, fallbacks on), tenets (read-only), style memory (rules with delete, an add-rule form, the "next pack" bullets, skill preferences), the conversation with an input (disabled without Claude; polls `/api/director/history` every 3 s while a reply is pending), recent calls (task, tokens, cache-read share, duration, stop reason).
7. **Navigation**: "Mind" → "Director"; add "Skills".
8. **Selection method** (`selection-method.tsx`): claude → chosen by the Director (Claude); claude_saved → the Director's saved answer for the sample; fallback → Alternative processing plus `analyzerNote`; minds / minds_saved → "Mind (earlier version)".
9. **System status** (`system-status.tsx`): Claude, ffmpeg version and missing filters, video-kit, skills count and errors.
10. **Content pack copy** (`lib/content-pack.ts`, `lib/transcript.ts`): for edited clips the timed transcript uses `transcriptCues`; legacy clips keep today's behaviour.
11. **Landing copy**: replace Minds wording with Claude / Director; nothing else.
12. **Status pill** (`status-pill.tsx`): labels for `editing` (Editing), `storyboard_review` (Storyboards ready), `rendering` (Rendering), `checking` (Checking); `clipping` keeps its old label.

---

## I. Testing

### I.1 Rules for the default suite (`npx -y pnpm@10 test`)

- The suite is `node --test "backend/**/*.test.js"` then `tsx --test "frontend/**/*.test.ts"` (§K). A new backend test MUST be named `*.test.js` somewhere under `backend/` and a new frontend test `*.test.ts` under `frontend/`; nothing needs registering.
- **No network, ever.** `node --test` sets `NODE_TEST_CONTEXT` in every test process (verified: `child-v8` under `node --test`, unset under plain `node`). `claudeConfigured()` returns false there unless a fake is injected, and `createClaudeClient()` throws (§B.2), so even a run under the key launcher cannot spend credit. Director tests inject `createFakeClaude(...)` with `setClaudeClientForTests(fake)` and reset it with `setClaudeClientForTests(null)` in `after`.
- **No writes outside a temp data dir.** A test that touches the DB, `clipsDir()`, the sound cache, skills or temp dirs sets `process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-<name>-"))` and deletes `DATABASE_URL`, `SKILLS_DIR`, `SOUNDS_DIR`, `RENDER_TMP_DIR` and `VIDEO_KIT_DIR` BEFORE its dynamic `await import(...)` of app modules (the pattern of `backend/db/interrupted-jobs.test.js`), and removes the dir in `after` (wrapped in try/catch: Windows may hold the SQLite file).
- **ffmpeg is optional.** Tests that run ffmpeg use `{ skip: !caps.path && "ffmpeg not available" }` with `caps = await ffmpegCapabilities()`. Pure tests (graph strings, ASS text, parsers fed captured stderr) never run ffmpeg. Runner 3 adds an "Install ffmpeg" step to CI (`sudo apt-get update && sudo apt-get install -y --no-install-recommends ffmpeg`) so render tests run there too (the CI install uses `--ignore-scripts`, so ffmpeg-static has no binary).
- **Never the real video-kit.** Adapter tests use a stub kit folder made in the test's temp dir (a `build.mjs` printing canned output, §I.3). `VIDEO_KIT_DIR` is always deleted from the test env.
- Budget on this PC: the whole suite ≤ 120 s; any single render test ≤ 20 s; the render test file ≤ 60 s.
- Baseline before the overhaul: 111 tests (85 backend in 18 files + 26 frontend in 5 files), all passing (§K). Every phase ends with the full suite green.

### I.2 Fake Claude client (`backend/pipeline/claude/fake.js`, 2A)

```js
export function createFakeClaude(handlers, { usage } = {})
// handlers: { planPack?, writeDrafts?, planEdits?, distillStyle?, writeFollowUp?, chatReply? }
//   each: (params) => object | string | Error | { stop_reason, content?, parsed_output?, stop_details? } | Promise of one of those
// returns { calls: params[], beta: { messages: { stream(params, opts) } } }
```
- The task is identified from `params.output_config.format.schema.title` (`PackPlan` → planPack, `Drafts` → writeDrafts, `EditPlan` → planEdits, `StyleMemory` → distillStyle, `FollowUp` → writeFollowUp; no format → chatReply). `betaJSONSchemaOutputFormat` keeps `title` (verified).
- `stream(params, opts)` records `params` in `calls` and returns `{ finalMessage: async () => message }`. A plain object result becomes `{ id: "msg_fake_<n>", type: "message", role: "assistant", model: params.model, stop_reason: "end_turn", stop_details: null, content: [{ type: "text", text: JSON.stringify(obj) }], parsed_output: obj, usage }`; a string becomes one text block with no `parsed_output`; an `Error` is thrown from `finalMessage()`; an object with `stop_reason` is used as the message (defaults filled). `usage` defaults to `{ input_tokens: 1200, output_tokens: 300, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }`.
- `opts.signal` is honoured: an aborted signal rejects with an `APIUserAbortError`-like error so the wait budget can be tested with a handler that never resolves.
- A missing handler throws `Error("Fake Claude has no handler for <task>")` (a test that reaches an unexpected task fails loudly).

### I.3 New test files and what each proves

| Runner | File | Proves (minimum) |
|---|---|---|
| 2A | `pipeline/claude/config.test.js` | defaults of §B.3; env overrides; an unknown effort value falls back to the default; `CLAUDE_FALLBACKS=off`; writeDrafts effort always equals planPack's |
| 2A | `pipeline/claude/client.test.js` | request params per task (model, `thinking.type === "adaptive"`, `output_config.effort`, `format.type === "json_schema"`, `cache_control` exactly on the ◆ blocks and nowhere else, ≤ 4 breakpoints, `betas`/`fallbacks` present by default and absent when off); `parsed_output` path; text-JSON path; refusal / max_tokens / model_context_window_exceeded / parse → the §B.5 kinds; each SDK error class → its kind, `APIConnectionTimeoutError` → `timeout` and `APIConnectionError` → `connection` (check the constructor signatures in `node_modules/@anthropic-ai/sdk/core/error.d.ts`); NODE_TEST_CONTEXT guard |
| 2A | `pipeline/claude/queue.test.js` | everything `mind-turns.test.js` covered (limit, HIGH before LOW, wait budget returns null in time, a failed task does not block the queue, saved answers reused only for an identical key) — at least 11 tests, so the replaced file's coverage is not lost |
| 2A | `pipeline/claude/prompts.test.js` | builders are deterministic (two builds byte-equal); planPack and writeDrafts share the system bytes and the sourceBlock bytes; catalogue sorted; transcript truncation note; clip block format of §B.3.3; `buildReviewMemoryMessage` output identical to today's for the `voice.test.js` inputs |
| 2A | `pipeline/claude/fallback-plan.test.js` | three clips, one per platform, inside platform limits; skill choice order of §B.6; filler and repetition removals; `titleCard` ≤ 7 words |
| 2A | `pipeline/claude/tasks.test.js` | each task with the fake: normalization (unknown skill → fixed/default, windows clamped, copy grounded, bad indices dropped, `toWord < fromWord` swapped, grade not allowed → null); a platform missing from the answer is filled by the heuristic; errors → fallback with `planner: "fallback"` and a plain note; saved answers → `claude_saved` and no second call; distill anti-copy guard and the 20-rule cap |
| 2A | `pipeline/claude/director.test.js` | Claude vs fallback decision, `CLAUDE_SANDBOX=off`, sandbox packs never write production memory, `director_calls` rows written with token counts, chat 400 without Claude |
| 2A | `db/director.test.js` | schema created lazily, message/memory/call CRUD, version ordering, sandbox filtering |
| 2A | `lib/json.test.js` | the `extractJsonObject` case moved out of `mind-text.test.js` |
| 2B | `lib/json-schema.test.js` | every supported keyword pass and fail, error format `"<pointer>: <keyword> <detail>"`, `$ref`; every file in `backend/schemas/` loads and validates a hand-written valid example of itself |
| 2B | `pipeline/skills/frontmatter.test.js` | grammar of §C.1 incl. lists, quotes, unknown keys, errors |
| 2B | `pipeline/skills/validate.test.js` | each semantic rule of §C.2; `.cube` parsing (size, row count, range) |
| 2B | `pipeline/skills/registry.test.js` | the six built-ins load and are valid; their bodies have the six headings in order and 25–60 lines; user override and restore; `extends` merge, chain depth 3, cycle error; save is atomic and rejects invalid input; `resolveSkillAsset` refuses `../`; `applyTweaks`; `presetHash` stable |
| 2B | `http/skills.test.js` | the four routes of §C.7 incl. 409/403/404/422 and a multipart `.cube` upload |
| 2B | `scripts/make-luts.test.js` | two runs give byte-identical files; header lines; 17³ rows; first row and last row values |
| 2C | `pipeline/edit/probe.test.js`, `run.test.js`, `tmp.test.js` | stderr parsing from captured samples (ffmpeg 5.1, 6.1, 8.1 banners); `-/filter_complex` vs `-filter_complex_script` by major version; temp removal with retries |
| 2C | `lib/safe-zones.test.js` | values equal the numbers parsed (regex) from `frontend/lib/safe-zones.ts` (drift guard); margins of §E.5 |
| 2C | `pipeline/edit/analyze.test.js`, `words.test.js`, `segments.test.js`, `keywords.test.js` | silencedetect parsing (instance numbers, open silence); word timing rules of §D.2 on hand-made cues; refineWindow; candidateSegments merge rule and frame grid |
| 2C | `pipeline/edit/edl.test.js` | every buildEdl step of §D.3 on a hand-made input using a copy of the clean-default preset and a punchy variant; validateEdl rules 1–11, idempotence; output validates against `edl.schema.json` with 2B's `lib/json-schema.js` (imported with `await import(...).catch(() => null)`; skipped with a reason while the file does not exist yet; runner 3 makes sure it is not skipped) |
| 2C | `pipeline/edit/ass.test.js`, `srt.test.js` | exact header; colour conversion incl. alpha; one karaoke event per word; pop/fill/line tags; emphasis colours; hook wrapping and `\fs` reduction; SRT numbering and `HH:MM:SS,mmm` |
| 2C | `pipeline/edit/graph.test.js`, `grade.test.js` | exact filter strings for fixed EDLs (1 and 3 segments, each transition type, zooms, fit-blur, each grade preset, LUT strength < 1, each degradation of §E.7 via a `caps` object with filters switched off) |
| 2C | `pipeline/edit/sounds.test.js` | ids parse; code sounds listed; kit and library `sounds.json` read from temp dirs (incl. regions); unknown id → null; `creditsMarkdown` exact output incl. escaping and "No attribution required." |
| 2C | `pipeline/edit/checks.test.js`, `videokit.test.js` | detection-pass parsing from captured stderr; each threshold of §F.1; kit stdout parsing; adapter against a stub kit (`build.mjs` that prints `OK: no issues` / `ISSUES 2` + `  - ` lines / `FAIL ...`), proving `--root <tmp>` and no `--out` are passed |
| 2C | `pipeline/edit/render.test.js`, `storyboard.test.js`, `frames.test.js` | real ffmpeg (skipped without it), §I.4 |
| 3 | `db/migration.test.js` | a DB created with today's schema and rows (copy the CREATE statements from the current `db/client.js` into the test) opens after `connect()`, keeps every row, and maps legacy clips (`renderStatus: "legacy"`, `edl: null`) |
| 3 | `pipeline/pack-edit.test.js` | the demo sample end to end with the fake Claude and real ffmpeg (skipped without): three clips `ready`, deliverables present, checks not `fail`, EDLs valid; the no-key path gives `planner: "fallback"` and still renders |
| 3 | `pipeline/reedit.test.js`, `http/clip-reedit.test.js` | §G.2 flow and every response code; revision files replaced; review reset |
| 3 | `http/director.test.js`, `http/health.test.js` | §H.2 routes; `/api/mind` 404; health never calls the API (fake records zero calls) |
| 4 | `frontend/lib/progress.test.ts` | the spans of §A.3 and the new step labels |
| 4 | `frontend/lib/transcript.test.ts`, `content-pack.test.ts` (extended) | edited clips use `transcriptCues`; legacy clips unchanged |

### I.4 Render tests (2C)

One source per test file, made in its temp dir (12 s, two silences at 4.0–5.2 s and 8.0–8.9 s):
```
ffmpeg -hide_banner -nostdin -y -f lavfi -i testsrc2=size=1280x720:rate=30:duration=12
  -f lavfi -i "sine=frequency=220:sample_rate=48000:duration=12,volume='if(between(t,4,5.2)+between(t,8,8.9),0,0.5)':eval=frame"
  -c:v libx264 -preset ultrafast -pix_fmt yuv420p -c:a aac -shortest src.mp4
```
Assertions:
1. `analyzeWindow(src, { startSec: 0, endSec: 12, silenceThresholdDb: -35, minSilenceSec: 0.6 })` finds exactly two silences, each edge within 0.06 s.
2. A full render of a hand-built EDL (3 segments, one punch zoom, one fade transition, karaoke subtitles with 2 emphasised words, box hook, `punchy` grade + a 2³ identity LUT written by the test at strength 0.5, vignette, grain, `sfx:whoosh` at 1.0 s, `bed:pad` music with ducking): files `.mp4 .srt .ass .storyboard.jpg .checks.json` exist, no `.credits.md` (code sounds only); `probeMedia` gives 1080×1920, fps 30, duration within 0.10 s of `edl.durationSec`; `checks.status !== "fail"`; `audio.loudness` within 1.0 LU of −14; `verify.frames` pass; the temp root holds no `render-*` dir afterwards.
3. `mode: "safe"` and `mode: "plain"` each produce a playable mp4 and record their mode.
4. A render with a missing source file throws, leaves no `render-*` dir and no files in `outDir`.
5. A library sound with attribution (a temp `SOUNDS_DIR` whose `sounds.json` points at a 1 s sine wav made by the test) produces `.credits.md` with that credit under `## Attribution`.
6. `makeStoryboard` from the final mp4 and from the EDL: a JPEG of the size of §G.1 for the tile count.

### I.5 Existing tests that change

| File | Change | Owner |
|---|---|---|
| `pipeline/mind-turns.test.js` (11) | deleted with `mind-turns.js`; behaviours re-proved in `claude/queue.test.js` (≥ 11) | 2A |
| `pipeline/mind-text.test.js` (2) | deleted with `lib/mind-text.js` (Claude replies are structured JSON; nothing to unwrap); its `extractJsonObject` case moves to `lib/json.test.js` | 2A |
| `pipeline/recipes.test.js` | `parseMindClipRecipes(text, …)` → `parsePlanClips(object, …)`; same assertions; the fenced-reply case keeps testing `extractJsonObject` | 2A |
| `pipeline/artifacts.test.js` | `parseMindArtifacts(text, …)` → `normalizeArtifacts(object, transcript)`; same assertions | 2A |
| `pipeline/voice.test.js` | import `buildReviewMemoryMessage` from `./claude/prompts.js` | 2A |
| `db/interrupted-jobs.test.js` | add `editing`, `rendering`, `checking` (failed) and `storyboard_review` (kept) to the states; delete `ANTHROPIC_API_KEY` instead of `MINDS_BUILDER_API_KEY` | 3 |
| `db/sandbox.test.js` | env line as above; sandbox clip edits and director rows stay out of production lists | 3 |
| `http/media.test.js` | content types of §H.2 | 3 |
| frontend tests | as listed in §I.3 | 4 |

Net count: 111 − 13 (the two deleted files) + every new test. Each runner reports its before/after counts in the baton log.

### I.6 Live smoke test (opt-in; real API; not in the default suite)

Requested by the orchestrator on 2026-11-18 (the user approved live tests through the key launcher). **Written by 2A, run by runner 3 (after integration) and runner 5 (QA), through the launcher.**

- File: `backend/scripts/live-claude-smoke.mjs`. It is not a `*.test.js` file, so the default suite never loads it. `package.json` gets `"smoke:claude": "node backend/scripts/live-claude-smoke.mjs"` (2A).
- Opt-in: it does nothing unless `LIVE_CLAUDE=1` is set or `--live` is passed; otherwise it prints `Live Claude smoke test: set LIVE_CLAUDE=1 or pass --live (this spends API credit).` and sets `process.exitCode = 2`. `--dry` builds every request (frames included) and prints the planned calls with the byte size of each request, with no client constructed and no network.
- Run (runner 3 / 5), from the repository root, with the key in the environment:
  ```
  ANTHROPIC_API_KEY=... node backend/scripts/live-claude-smoke.mjs --live
  ```
  Without the key it prints `ANTHROPIC_API_KEY is not set; run it through the key launcher.` and exits 2 before any request.
- Secrets: it never prints, logs or writes the key, request headers or any environment value; every error message passes through `redact()` which replaces `/sk-ant-[A-Za-z0-9_-]+/g` with `[redacted]` and drops `headers` from error objects. It writes nothing to `.env*` and nothing under the repo except what `--out` names.
- Isolation: before importing app modules it sets `DATA_DIR` to a fresh `os.tmpdir()/repostai-live-<random>` (so `director_calls` rows, saved answers and frames never touch the real database), deletes `DATABASE_URL` and `VIDEO_KIT_DIR`, and removes that dir at the end (try/catch).
- Inputs: `FIXTURE_TITLE`, `FIXTURE_TRANSCRIPT`, `FIXTURE_DURATION_SEC` from `pipeline/fixture.js`; the catalogue from `skillCatalogue()` (2B) with a fallback to the six catalogue lines of §C.6 hard-coded in the script when the registry module is missing (so 2A can `--dry` it in phase 2); **three frames** at 0.25, 0.5 and 0.75 of the duration, taken from the demo test-pattern video (`writeFixtureVideo` into the temp dir, then `extractFrames` from `pipeline/edit/frames.js`, or a plain `ffmpeg -ss <t> -i … -frames:v 1 -vf scale=512:-2` fallback while that module does not exist); without ffmpeg the calls run without images and the report says so.
- Calls (sequential, `reuseSaved: false`, `sandbox: false` but the temp DB; at most **4**; `--only planPack,planEdits` limits them):
  1. `planPack` with the 3 frames (auto skill choice).
  2. `writeDrafts` with the same system and source bytes (it should read planPack's cache).
  3. `planEdits` for the TikTok clip from call 1: words from `estimateWordTimings` (2C; fallback: words spread evenly over each cue), segments from `candidateSegments` with no silences (one segment) or, when available, from `analyzeWindow` on the fixture video, and 2 of the 3 frames; skill from `getSkill(plan.clips[0].skillId)` (fallback: the clean-default preset copied in the script).
  4. `writeFollowUp`.
  After the first `auth`, `connection` or `rate_limit` error the remaining calls are skipped.
- Validation: the raw structured output of each call (`parsed_output`, before normalization) is validated with `lib/json-schema.js` against its schema file. Errors whose keyword is `type`, `required`, `enum`, `const`, `additionalProperties` or `anyOf` → **FAIL**; `minimum`, `maximum`, `minItems`, `maxItems`, `minLength`, `maxLength`, `pattern` → **WARN** (structured outputs do not enforce them; normalization clamps). Then semantic checks on the normalized result: planPack has exactly one clip per platform, every window inside [0, 96] s and within the platform limits, every `skillId` in the catalogue; planEdits references only existing word indices and segment ids; follow-up lengths ≤ 200/160 chars. Text reply sizes are reported, not judged.
- Report (stdout, one table + totals; `--out <file>` also writes it as JSON): per call `task, model (served), effort, stop_reason, ms, input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens, schema (ok|warn|fail + first 3 messages)`, then totals of each token column and the number of calls. Tokens only; no prices (they change; the reader converts).
- Exit: `process.exitCode = 1` on any FAIL or failed call, else 0. Never `process.exit()` (libuv assertion after fetch, see `lib/process-guard.js`); close the DB client and let the process end.
- Expected spend: ≈ 4–6k input and ≤ 12k output tokens per planning call at `high` effort, so one run stays well under 60k tokens in total. Runner 3 and runner 5 each run it at most twice and copy the totals line into the baton log.
- Acceptance: 4 calls ok, no FAIL, planPack returns three clips, `writeDrafts.cache_read_input_tokens > 0` (a miss is a WARN with the two prefix sizes printed so the cause can be found).

---

## J. Work breakdown and shared contracts

### J.1 Phases and rules for parallel work

```
Phase 2 (parallel, same checkout G:\RepostAI): 2A Claude backend · 2B skills · 2C edit engine
Phase 3: runner 3 integration (after 2A, 2B, 2C have all handed off)
Phase 4: runner 4 frontend (after runner 3; it can read §H.3 and start the types earlier)
Then 5 QA, 6 review, 7 fixes.
```
Rules for phase 2:
1. Edit only the files your ownership list names (§J.3–§J.5). Reading anything is fine. A file not on any list is not yours: write the need in the baton log instead.
2. Shared contracts are this section; nobody edits a shared types file (there is none). Write JSDoc typedefs locally.
3. Only 2A changes `package.json`/`pnpm-lock.yaml`, and only in its last task (the `pnpm remove` rewrites `node_modules` while others may be running tests; announce it in the baton log first).
4. During work run your own tests (`node --test backend/pipeline/claude/`, etc.); at the end run the full suite. A failure inside another runner's files is reported in your handoff, not fixed.
5. No git commits, no formatter runs over the repo, no `.env*` files, never write into the video-kit folder.
6. 2B does task 1 (`lib/json-schema.js`) first and appends one line to the baton log when it passes; 2C's EDL schema test depends on it (skip until then).
7. Each handoff in the baton log: files created/changed/deleted, test counts before/after (own files and full suite), deviations from this spec with reasons, anything left for runner 3.

### J.2 Shared contracts (who makes what, who uses it)

```ts
type Platform = "tiktok" | "instagram" | "x";
type Planner = "claude" | "claude_saved" | "fallback";
type Word = { i: number; text: string; start: number; end: number; cue: number };          // source seconds; made by 2C words.js
type CandidateSegment = { id: string; srcStart: number; srcEnd: number };                   // "s1".."sN"; made by 2C segments.js
type FrameRef = { path: string; t: number; label: string; width: number; height: number }; // made by 2C frames.js; read (base64) by 2A
type PlannedClip = { platform: Platform; startSec: number; endSec: number; reason: string; hook: string; titleCard: string;
                     caption: string; hashtags: string[]; skillId: string; skillReason: string };   // 2A, normalized pack-plan clip
type ClipEditPlan = {                                                                        // 2A normalizes; 2C buildEdl consumes
  platform: Platform;
  removeWords: { fromWord: number; toWord: number; reason: "filler" | "false_start" | "repetition" | "tangent" }[];
  reframe: { segment: string; cx: number; cy: number; zoom: number; panTo: { cx: number; cy: number } | null; subject: string }[];
  zooms: { fromWord: number; toWord: number; scale: number; style: "punch" | "push" }[];
  emphasis: { word: number; level: "keyword" | "strong" }[];
  transitions: { afterSegment: string; type: "cut" | "fade" | "flash" | "zoom" | "whip" }[];
  sfx: { atWord: number; sound: string }[];
  titleCard: string; gradePreset: string | null; notes: string };
type SkillInput = { id: string; name: string; version: string; source: "builtin" | "user"; dir: string; body: string; preset: Preset }; // 2B getSkill()
type Preset = /* backend/schemas/skill-preset.schema.json */ object;
type Edl = /* backend/schemas/edl.schema.json */ object;
type ChecksReport = /* backend/schemas/checks.schema.json */ object;
// RenderResult §E.2, EditSummary §H.3, SoundInfo §F.4, StyleMemoryView / DirectorStatus / DirectorMessage / DirectorCall §H.3
```

| Function (file) | Made by | Used by |
|---|---|---|
| `directorConfigured({ sandbox })`, `directorStatus()` (`pipeline/claude/director.js`) | 2A | 3 (health, process, http) |
| `directorPlanPack({ jobId, title, durationSec, transcript, catalogue, skillId, frames, reuseSaved, sandbox })` → `{ plan: { sourceKind, clips: PlannedClip[] }, planner, note }` (the façade loads voice memory with `loadVoiceMemory` and the style memory itself; the caller passes `catalogue = await skillCatalogue()`) | 2A | 3 |
| `directorWriteDrafts({ jobId, title, durationSec, transcript, catalogue, reuseSaved, sandbox })` → `{ artifacts, planner, note }` (call after planPack resolved, same inputs: shared cache prefix) | 2A | 3 |
| `directorPlanEdits({ jobId, title, sourceSize, clips: [{ platform, window, skill: SkillInput, words, segments, frames }], instructions, previousPlans, reuseSaved, sandbox })` → `{ plans: ClipEditPlan[], planners: Planner[], note }` | 2A | 3 |
| `directorFollowUp({ jobId, title, platforms, skills, reuseSaved, sandbox })` → `{ reminder, nextMove }` | 2A | 3 |
| `recordReview({ job, clip, action, before, after, notes })`, `maybeDistill({ jobId, sandbox })` | 2A | 3 (clip-review.js) |
| `sendDirectorMessage(text, { sandbox })` → `{ messageId }`; `directorHistory({ limit, includeSandbox })`; `directorMemoryView({ includeSandbox })`; `addDirectorRule(rule, { sandbox })`; `deleteDirectorRule(id, { sandbox })`; `directorCalls({ limit })` | 2A | 3 (http/director.js) |
| `setDirectorSources({ listClipEdits })` (default `async () => []`; runner 3 passes the db/client.js function) | 2A | 3 |
| `heuristicPackPlan`, `heuristicEditPlan` (`fallback-plan.js`) | 2A | 2A façade; 3 only through the façade |
| `parsePlanClips`, `normalizeArtifacts`, `mergeArtifacts`, `fallbackArtifacts` (recipes.js / artifacts.js) | 2A | 2A |
| `DEFAULT_SKILL_ID`, `listSkills`, `getSkill`, `skillCatalogue`, `saveUserSkill`, `deleteUserSkill`, `skillsHealth`, `resolveSkillAsset`, `applyTweaks`, `presetHash` (`pipeline/skills/registry.js`) | 2B | 2C (`resolveSkillAsset`, `presetHash` — import them; in tests use a local copy if 2B's file is not there yet), 3, live smoke |
| `validate(schema, value)` (`lib/json-schema.js`) | 2B | 2C tests, 3, live smoke |
| `GET/POST/DELETE` handlers (`http/skills.js`) | 2B | 3 (routes) |
| `probeMedia`, `ffmpegCapabilities` (`edit/probe.js`) | 2C | 3, health |
| `analyzeWindow`, `estimateWordTimings`, `refineWindow`, `candidateSegments`, `extractFrames` | 2C | 3 (`pack-edit.js`), live smoke |
| `buildEdl`, `validateEdl`, `summarizeEdl`, `mapSourceToOutput` (`edit/edl.js`) | 2C | 3, 4 (through the API) |
| `renderClip`, `makeStoryboard`, `planChecks`, `runChecks`, `listSounds`, `sweepTempDirs`, `makeTempDir`, `removeTempDir` | 2C | 3 |
| `buildSrt` (`edit/srt.js`) | 2C | 3 (legacy clips keep the frontend .srt) |
| `runFfmpeg(args, timeout, { cwd, maxBuffer })` (`pipeline/ffmpeg.js`, now exported) | 2C | 2C, 3 |

`resolveSkillAsset` and `presetHash` cross from 2B to 2C. 2C imports them from `../skills/registry.js`; until that file exists 2C's unit tests pass the EDL builder an injected `{ resolveSkillAsset, presetHash }` (`buildEdl(input, deps = defaultDeps)`), so phase 2 never blocks.

### J.3 Runner 2A — Claude backend (Sonnet 5.5 high; read §B, §I.2, §I.6 first; invoke the `claude-api` skill before writing SDK code)

Owns: `backend/pipeline/claude/**`, `backend/db/director.js` (+test), `backend/lib/json.test.js`, `backend/scripts/live-claude-smoke.mjs`, edits to `backend/pipeline/recipes.js`, `artifacts.js`, `minds.js`, their tests and `voice.test.js`; deletes `backend/pipeline/mind-turns.js`, `mind-turns.test.js`, `backend/lib/mind-text.js`, `backend/pipeline/mind-text.test.js`; `package.json` + `pnpm-lock.yaml` (task 11 only).

1. `config.js` + test (§B.1, §B.3 table).
2. `client.js` + `fake.js` + test (§B.2, §B.5, §I.2). Usage rows go through an injected `onCall(row)` (wired to `db/director.js` by `director.js`). Verify every SDK name against `node_modules/@anthropic-ai/sdk` (1.10.0): `client.beta.messages.stream`, `finalMessage`, `betaJSONSchemaOutputFormat` from `@anthropic-ai/sdk/helpers/beta/json-schema`, the error classes.
3. `queue.js` + test (port of `mind-turns.js` behaviour without the Minds conversation parts).
4. `prompts.js` + test (§B.3 layouts; `buildReviewMemoryMessage` moved verbatim).
5. `fallback-plan.js` + test (§B.6).
6. `db/director.js` + `memory.js` + tests (§B.7).
7. `tasks.js` + test (§B.3.1–B.3.6, normalization rules).
8. `director.js` façade + test (§J.2, §B.6 labels, sandbox rules).
9. `recipes.js`: add `parsePlanClips(plan, durationSec, transcript)` (the logic of `parseMindClipRecipes` on an object, passing `titleCard`, `skillId`, `skillReason` through); `artifacts.js`: export `normalizeArtifacts(obj, transcript)` (normalize + merge with fallback) and `mergeArtifacts`. Keep the old functions until task 11.
10. `live-claude-smoke.mjs` (§I.6) and the `smoke:claude` script line (written in task 11 with the other package.json change); prove `--dry` works and that it refuses without `--live`.
11. Minds removal, last: `minds.js` becomes a shim with the same export names whose bodies are the current "not configured" branches (`mindsConfigured()` → false, `mindsHealth()` → `{ configured: false, ok: false }`, `proposeClipsWithMinds` → null, `requestAutonomousFollowUp` → null, `remember*` → no-op, `getMindHistory` → [], `sendMindMessage` throws its current not-set error, `getMindDesk` → its not-configured object, `equipBazaarSkill` throws "Minds was removed"), `buildReviewMemoryMessage` re-exported from `./claude/prompts.js`, and no import of the Minds package, `mind-turns.js` or `lib/mind-text.js`; remove `parseMindClipRecipes`/`parseMindArtifacts` and update their tests (§I.5); delete the four Minds files; `npx -y pnpm@10 remove @animocabrands/minds-client-lib`; add the `smoke:claude` script.

Acceptance: ≥ 60 new tests, full suite green; `grep -rn "minds-client-lib" backend package.json` → 0 hits; `@anthropic-ai/sdk` imported only by `client.js` (and `fake.js` for error classes); two builds of every prompt are byte-equal; the planPack and writeDrafts requests share their first two cacheable blocks byte for byte; `node backend/scripts/live-claude-smoke.mjs --dry` prints 4 planned calls without network; without `--live` it exits 2; the app still starts (`node backend/server.js`, `GET /api/health` 200) and a demo pack reaches `ready` on the fallback path.

### J.4 Runner 2B — skills (Sonnet 5.5 high; read §C first)

Owns: `backend/lib/json-schema.js` (+test), `backend/pipeline/skills/**`, `backend/skills/**`, `backend/http/skills.js` (+test), `backend/scripts/make-luts.mjs` (+test), and one line in `.gitignore`.

1. `lib/json-schema.js` + test (§C.3 validator; error format) — first; baton note when green.
2. `pipeline/skills/frontmatter.js`: `parseFrontmatter(text)` → `{ meta, body, errors }`, `serializeFrontmatter(meta, body)`; + test.
3. `pipeline/skills/validate.js`: `validatePreset(preset, { dir })` → `string[]` (schema + §C.2 semantic rules), `parseCube(text)` → `{ size, title, rows } | { error }`; + test.
4. `scripts/make-luts.mjs` (§C.6 formula, writes `backend/skills/cinematic-story/assets/teal-orange.cube`) + test.
5. The six built-in folders, transcribed exactly from §C.6 (preset values verbatim; bodies from the body points, 25–60 lines, six headings in order).
6. `pipeline/skills/registry.js` (§C.3, §C.4) + test.
7. `http/skills.js` (§C.7; same handler style as `http/job.js`: `export async function GET(request, params)` returning `json(...)` from `lib/http.js`; multipart via `request.formData()`) + test. Runner 3 adds the routes to `server.js`.
8. `.gitignore`: add `!backend/skills/*/SKILL.md` below `!**/README.md`. Without it the built-in skills never reach git (the file ignores every `*.md`), and a deploy from git would have no skill bodies. Do not add other patterns.

Acceptance: ≥ 45 new tests, full suite green; `listSkills()` returns 6 valid skills; every schema in `backend/schemas/` loads in `validate`; all six presets validate against `skill-preset.schema.json` and the §C.2 rules; `make-luts.mjs` output is byte-identical on two runs, 17³ = 4913 data rows; `git check-ignore backend/skills/clean-default/SKILL.md` prints nothing (not ignored).

### J.5 Runner 2C — edit engine (Sonnet 5.5 high; read §D–§G first)

Owns: `backend/pipeline/edit/**` (incl. `fixtures/` for captured stderr, kit stdout samples and a preset copy), `backend/lib/safe-zones.js` (+test), and in `backend/pipeline/ffmpeg.js` only: export `runFfmpeg` with signature `runFfmpeg(args, timeout, { cwd, maxBuffer = 16 * 1024 * 1024 } = {})` (existing callers keep working).

1. `ffmpeg.js` export; `edit/run.js`, `edit/tmp.js`, `edit/probe.js` + tests.
2. `lib/safe-zones.js` + test.
3. `analyze.js`, `words.js`, `segments.js`, `keywords.js` + tests (§D.2).
4. `edl.js` + test (§D.3–D.5) with injectable `deps` for 2B's helpers.
5. `ass.js`, `srt.js` + tests (§E.5).
6. `grade.js`, `graph.js` + tests (§E.3, §E.4, §E.6, §E.7).
7. `sounds.js` + test (§F.4).
8. `frames.js`, `render.js` + tests (§B.4, §E.2, §E.8, §I.4).
9. `checks.js`, `videokit.js` + tests (§F.1–F.3).
10. `storyboard.js` + test (§G.1).

Acceptance: ≥ 70 new tests, full suite green; `render.test.js` passes on this PC with ffmpeg-static 6.1 AND with `FFMPEG_PATH` pointing at the system ffmpeg 8.1 (run it once each way and report both timings); the §I.4 numbers hold (1080×1920, fps exact, duration ±0.10 s, loudness −14 ±1 LU, `verify.frames` pass); after the whole edit test run, `dataRoot()/tmp` of the test holds no `render-*` or `plan-*` dir; graph and ASS strings are asserted exactly; no `drawtext` anywhere (`grep -rn drawtext backend/pipeline/edit` → 0).

### J.6 Runner 3 — integration (Sonnet 5.5 high)

Owns everything else in `backend/` (process.js, new `pack-edit.js` and `reedit.js`, `db/client.js`, `http/*` except `skills.js`, `server.js`, `lib/*` not owned above), deletes `backend/http/mind.js` and the `minds.js` shim, plus `Dockerfile`, `.github/workflows/ci.yml`, `README.md` and `backend/README.md`.

1. `db/client.js`: §H.1 migration and functions; `mapClip`/`mapJob` new fields; `failInterruptedJobs` statuses of §A.3; `failInterruptedRenders`; `deleteJob` file cleanup. + `db/migration.test.js`.
2. `pack-edit.js`: per clip, §D.1 steps with `analysis → words → refineWindow → segments → frames → directorPlanEdits (all clips in one call) → buildEdl → validateEdl → planChecks`, store `edl`; then `renderClip` per clip (concurrently; the ffmpeg limiter bounds processes), store `assets`, `checks`, `render_rev = 1`, `render_status`. Planning temp dirs via `makeTempDir("plan-<jobId>-")`, removed in `finally`.
3. `process.js`: stages and progress of §A.3; overview frames → `directorPlanPack` → `directorWriteDrafts` (after) → clips inserted with skill fields and `title_card` → editing → `storyboard_review` gate (§G.3) → rendering → checking → ready → `directorFollowUp` (deferred). Fixture: saved answers + the EDL render cache of §E.8. Without a source video or ffmpeg: clips `render_status = 'skipped'` and the pack still reaches `ready` with copy.
4. `reedit.js` + `http/clip-reedit.js` (§G.2), `POST /api/jobs/:id/render` (§G.3), `GET /api/clips/:id/edl`.
5. `http/director.js` (§H.2) replacing `http/mind.js`; `http/health.js` (§H.2); `http/jobs.js` `skillId`; `http/clip-review.js` → `recordReview` / `maybeDistill`; `http/media.js` types; `server.js` routes (incl. 2B's skills handlers, `/api/sounds`), `sweepTempDirs()` and `failInterruptedRenders()` at start, `setDirectorSources({ listClipEdits })`. Delete `http/mind.js` and the `minds.js` shim; `grep -rni "minds" backend --include=*.js` → only the legacy labels `"minds"`/`"minds_saved"` in mapping code.
6. Tests of §I.3/§I.5 for runner 3.
7. `Dockerfile`: add `fonts-liberation2 fonts-dejavu-core` to the apt line (libass needs fonts; fontconfig substitutes "Arial" with Liberation Sans and "Georgia" with a serif from these packages; check with `fc-match Arial` and `fc-match Georgia` in the image); CI ffmpeg step; README + backend/README: new env table (§M.2), the Director, skills folder format, deliverables, the live smoke command; remove Minds setup text. `.env.example` files are off limits to runners: list the needed changes in the handoff for the user.
8. Run the live smoke test through the launcher (§I.6) and a real demo pack with the key (`reuseSaved` makes later demo packs free); record token totals in the baton log.

Acceptance: full suite green; `pnpm lint` and `pnpm build` green; demo pack with the fake Claude (test) and with no key (manual run) both reach `ready` with three rendered clips, each with `.mp4 .srt .ass .storyboard.jpg .checks.json`, checks not `fail`; cold demo pack ≤ 120 s on this PC, a second demo pack ≤ 15 s (render cache); re-edit of one clip ≤ 40 s and bumps `renderRev`; a copy of the pre-overhaul `data/repostai.db` (if one exists locally, else the migration test) loads and legacy clips still play; `/api/mind` → 404; live smoke acceptance of §I.6 met.

### J.7 Runner 4 — frontend (Opus 5.5; read §H.3, §H.4; load the `ui-ux` skill)

Owns `frontend/**` except `.env.example`. Tasks: the twelve items of §H.4 and the `api.ts` types of §H.3.

Acceptance: `pnpm lint` and `pnpm build` green; frontend tests green with the new `progress.test.ts`; against a local backend with no key: start a demo pack with a chosen skill, see processing stages in order, play a burned clip with no doubled title, open checks and storyboard, download .srt/.ass, re-edit one clip (skill + hook) and see the new revision; Skills page duplicates a skill into a user skill and deletes it; Director page shows status, memory and "Claude is not configured"; every changed screen at 375 px and 1280 px wide with no horizontal scroll, every control reachable by keyboard with a visible focus ring, no console errors.

---

## K. Skeleton already in place (runner 1)

- `package.json`: dependency `@anthropic-ai/sdk` `^1.10.0` (latest on npm on 2026-11-18; installed 1.10.0); `@animocabrands/minds-client-lib` kept until 2A task 11. Scripts: `"test": "node --test \"backend/**/*.test.js\" && tsx --test \"frontend/**/*.test.ts\""`, `"test:watch": "node --test --watch \"backend/**/*.test.js\""` (double quotes work in cmd and sh; Node expands the glob itself). Same 111 tests before and after (85 backend + 26 frontend). `pnpm-lock.yaml` updated by `pnpm add`.
- `backend/schemas/`: `skill-preset.schema.json`, `edl.schema.json`, `checks.schema.json`, `sound-library.schema.json`, and `claude/pack-plan.schema.json`, `claude/edit-plan.schema.json`, `claude/drafts.schema.json`, `claude/style-memory.schema.json`, `claude/follow-up.schema.json`. All parse; the five Claude schemas pass through `betaJSONSchemaOutputFormat` (SDK 1.10.0) without error. They use only the keywords `lib/json-schema.js` supports (§C.3).
- `docs/overhaul/SPEC.md`: this file. Note: `.gitignore` ignores every `*.md` except READMEs, so this file is untracked-and-ignored; committing it needs `git add -f docs/overhaul/SPEC.md` (the user's call, §M).

---

## L. Deviations from the orchestrator decisions and environment facts

1. **ffmpeg on this PC is 6.1.1 for the app, not 8.1.** `ffmpegPath()` prefers `ffmpeg-static` (installed, 6.1.1 essentials) over the system 8.1.2. The 6.1 build has every filter this spec uses (verified one by one), so the preference stays; renders are tested on both (§J.5). Docker uses Debian's 5.1, so graph scripts are passed with `-filter_complex_script` below version 7.
2. **No `drawtext`.** The environment facts list it as available, but with `font=` it segfaults here when fontconfig has no config (exit 139, reproduced). All text is ASS through libass, the storyboard labels included.
3. **No `xfade`.** Available, but a crossfade overlaps two pieces of speech. Transitions are dips (fade/flash), a blur whip and a zoom pulse on hard edges, so audio and video stay frame-exact.
4. **video-kit synth sounds are not usable.** `synth:*` entries are rendered by the kit's own Python mixer inside a video folder; RepostAI makes its own sound effects and beds with lavfi (§F.4) and reads only the recorded, licensed `kit:` sounds.
5. **Minds removal is sequenced.** 2A turns `minds.js` into a not-configured shim and removes the package as its last task; runner 3 deletes the shim when it rewires `process.js`. Removing it in one step would break `process.js`, `http/mind.js`, `health.js` and `clip-review.js` while 2B/2C are working in the same checkout.
6. **Two tests are deleted without a one-to-one replacement**: `mind-text.test.js` tests `mindPlainText`, which unwraps HTML replies from the Minds API and has no successor (structured outputs return JSON). Its JSON-extraction case moves to `lib/json.test.js`; the 11 `mind-turns` tests are re-proved in `queue.test.js`.
7. **`/api/mind…` is removed, not aliased**, so the TestSprite cases that open `/mind` or call `/api/mind` will fail until they are updated; `/mind` in the browser redirects to `/director`. The burned title replaces the CSS hook overlay (`data-testid="hook-overlay"` only on legacy clips), which may break a TestSprite case that looks for it.
8. **`.gitignore` blocks markdown.** `SKILL.md` files are functional, so 2B un-ignores exactly `backend/skills/*/SKILL.md`. This spec stays ignored unless the user decides otherwise (§M).
9. **`.env.example` cannot be edited by runners** (`.env*` is off limits), so the new variables are documented in the READMEs and listed for the user (§M.2).
10. **Routing note (not a codebase fact):** the user's routing rules make "polished user-facing frontend" an xhigh trigger; the chain gives runner 4 Opus · high. The orchestrator may want xhigh for runner 4.
11. **The demo sample is a test pattern with a sine tone** (`writeFixtureVideo`): no speech, no silences. On the demo, jump cuts never fire, the Director sees a test card, and only captions, hook, grade, zooms and sounds show. Tests that need silences make their own source (§I.4).

---

## M. Open questions (each has an interim default that the build uses)

### M.1 Decisions

| # | Question | Default used now |
|---|---|---|
| 1 | Ship an open-licence font (e.g. an OFL sans and serif) in `backend/assets/fonts/` so captions look the same everywhere? Needs a download the user approves. | No download. Presets name `Arial` / `Georgia`-style system fonts; Windows has them; Docker gets `fonts-liberation2` + `fonts-dejavu-core` and fontconfig substitutes. |
| 2 | Should preview (sandbox) packs call Claude? TestSprite creates many packs. | Yes, except the demo sample, which reuses saved answers. One switch: `CLAUDE_SANDBOX=off`. |
| 3 | Keep an `/api/mind` alias for old TestSprite cases? | No alias; the user updates those cases. |
| 4 | Storyboard approval before rendering? | Off (`STORYBOARD_APPROVAL=false`). |
| 5 | Music beds by default? | On in podcast-highlight, cinematic-story and hype-reel (code-made beds, ducked); off in the other three. |
| 6 | Loudness targets | Per skill (§C.6): −14 LUFS / −1.0 dBTP for clean-default, punchy-talking-head and educational-explainer; −16 / −1.5 for podcast-highlight and cinematic-story (quieter, more dynamic); −13 / −1.0 for hype-reel. |
| 7 | Efforts per task | plan high, edit high, drafts = plan, distill medium, follow-up low, chat medium (`CLAUDE_EFFORT_*`). |
| 8 | Old packs labelled `minds` | Shown as "Mind (earlier version)"; never migrated. |
| 9 | Transcript cap | 400 000 characters (`CLAUDE_TRANSCRIPT_MAX_CHARS`), with a note when cut. |
| 10 | Replace the demo test pattern with a real, openly licensed talking-head clip so the demo shows jump cuts and reframing? Needs a download the user approves. | Keep the test pattern. |
| 11 | Commit this spec to git (it is ignored by the `*.md` rule)? | Not committed by runners; the orchestrator may `git add -f` it if the user wants it in history. |
| 12 | CI installs ffmpeg (≈ 30–60 s extra) so render tests run there | Yes (runner 3). |

### M.2 Environment variables after the overhaul (for the READMEs and the user's `.env.example`)

Added: `ANTHROPIC_API_KEY` (or `ANTHROPIC_AUTH_TOKEN`), `CLAUDE_ENABLED` (true = use an `ant` profile with no key in env), `CLAUDE_MODEL` (claude-opus-5-5), `CLAUDE_FALLBACKS` (on|off, default on), `CLAUDE_MAX_PARALLEL` (3), `CLAUDE_TRANSCRIPT_MAX_CHARS` (400000), `CLAUDE_EFFORT_PLAN` (high), `CLAUDE_EFFORT_EDIT` (high), `CLAUDE_EFFORT_DISTILL` (medium), `CLAUDE_EFFORT_FOLLOWUP` (low), `CLAUDE_EFFORT_CHAT` (medium), `CLAUDE_SANDBOX` (on|off, default on), `DEFAULT_SKILL_ID` (clean-default), `SKILLS_DIR` (`<data>/skills`), `SOUNDS_DIR` (`<data>/sounds`), `VIDEO_KIT_DIR` (unset), `RENDER_TMP_DIR` (`<data>/tmp`), `STORYBOARD_APPROVAL` (false). Script only: `LIVE_CLAUDE` (1 = allow the live smoke test).
Unchanged: `DATA_DIR`, `DATABASE_URL`, `FFMPEG_PATH`, `FFMPEG_THREADS`, `FFMPEG_MAX_PARALLEL`, ports and origins, Railway/Vercel variables, `YOUTUBE_CHANNEL_URL`.
Removed: `MINDS_BUILDER_API_KEY`, `MINDS_MIND_ID`, `MINDS_CONVERSATION_ALIAS`.


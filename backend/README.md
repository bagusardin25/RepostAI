# Backend

Node.js (JavaScript) API server on **port 4000**.

## Structure

```
backend/
├── server.js              # HTTP server + routing (loads .env first, sweeps temp folders, fails interrupted work)
├── http/                  # Route handlers
│   ├── jobs.js            # GET /api/jobs, POST /api/jobs (optional skillId)
│   ├── job.js             # GET /api/jobs/:id, POST /api/jobs/:id (retry), POST /api/jobs/:id/render
│   ├── clip.js            # GET /api/clips/:id, GET /api/clips/:id/edl
│   ├── clip-review.js     # POST /api/clips/:id/review
│   ├── clip-reedit.js     # POST /api/clips/:id/re-edit
│   ├── skills.js          # /api/skills
│   ├── director.js        # /api/director...
│   ├── sounds.js          # GET /api/sounds
│   ├── health.js          # GET /api/health
│   ├── media.js           # GET /api/media/:kind/:file
│   ├── voice.js           # GET /api/voice
│   └── serialize.js       # Response shapes (edit summary, checks, asset links)
├── pipeline/
│   ├── process.js         # Pack orchestrator: stages queued -> ... -> ready
│   ├── pack-edit.js       # Per-clip edit plan -> EDL -> render -> deliverables (+ demo render cache)
│   ├── reedit.js          # Re-edit of one clip
│   ├── claude/            # The Director: Claude client, tasks, prompts, memory, rule-based fallback, fake client for tests
│   ├── skills/            # Skill registry, loader and validator
│   ├── edit/              # EDL, word timings, analysis, ASS captions, graph, render, checks, sounds, storyboard, video-kit adapter
│   ├── youtube.js, recipes.js, artifacts.js, voice.js, ffmpeg.js, ...
├── skills/                # Built-in skills: <id>/SKILL.md + preset.json (+ assets/)
├── schemas/               # JSON Schemas: skill preset, EDL, checks, sound library, Claude outputs
├── db/                    # SQLite via @libsql/client: client.js (core tables + migrations), director.js (Director tables)
├── scripts/               # live-claude-smoke.mjs, make-luts.mjs, mark-sandbox.mjs
└── lib/                   # constants, http, paths, ports, json-schema validator, safe zones, load-env, ...
```

## Pack stages

`queued → fetching_source → analyzing → editing → rendering → checking → ready | failed`, plus `storyboard_review` when `STORYBOARD_APPROVAL=true` (the pack waits there, with an EDL and a storyboard per clip, until `POST /api/jobs/:id/render`).

| Stage | What happens | Progress `step` |
|---|---|---|
| `fetching_source` | captions, download, probe | `captions`, `download`, `probe` |
| `analyzing` | overview frames; the Director plans the pack and writes the drafts **at the same time** (each task has its own output schema and therefore its own prompt-cache entry, so they share nothing to wait for) | `frames`, `director` or `fallback_plan` |
| `editing` | per clip: audio analysis, word timings, refined window, segments, frames, edit plan (one Claude call for all clips), EDL | `audio`, `edit_plan`, `edl` |
| `rendering` | per clip, concurrently (the ffmpeg limiter bounds processes): render passes, built-in checks, video-kit adapter, storyboard | `render`, `checks` |
| `checking` | the report of every clip is read back and failures are logged | `checks` |

A clip that cannot be edited or rendered is marked `failed` with its error; the pack still reaches `ready`. Without a source video, or without an ffmpeg that has the needed filters, clips are `skipped` and the pack ready with its copy. A retry (`POST /api/jobs/:id`) resumes: clips that already have an EDL or a render are not redone.

The demo sample's renders depend only on the EDL and the fixture video, so the first pack renders each EDL once and later packs copy `sources/fixture-edl-<hash>.*`. Saved Claude answers (`settings`, key `claude.answer.<hash>`) make the second demo pack cost no call.

## Director (Claude)

`pipeline/claude/director.js` is the only door: `directorPlanPack`, `directorWriteDrafts`, `directorPlanEdits`, `directorFollowUp`, `recordReview`, `maybeDistill` and the Director page functions. All Claude calls go through `client.js` (streaming, structured outputs, adaptive thinking, prompt caching, server-side refusal fallback) and are written to `director_calls` with their tokens. Tests never reach the network: `NODE_TEST_CONTEXT` blocks the real client and tests inject `fake.js`. Without a key every function returns a rule-based result labeled `fallback`.

## Skills

A skill is a folder: `SKILL.md` (front matter + six headings, what the Director reads) and `preset.json` (validated by `schemas/skill-preset.schema.json` plus semantic rules). Built-ins: `backend/skills/`. Yours: `SKILLS_DIR` (default `<data>/skills`); the same id overrides a built-in, `extends` inherits another skill's preset. The six built-ins are `clean-default`, `punchy-talking-head`, `podcast-highlight`, `cinematic-story`, `educational-explainer` and `hype-reel`.

## Deliverables

For each clip in `<data>/clips/`: `<clipId>.v<rev>.mp4`, `.srt`, `.ass`, `.storyboard.jpg`, `.checks.json`, and `.credits.md` only when a `kit:` or `lib:` sound was used. Temp work is one folder per render or planning step under `RENDER_TMP_DIR` (default `<data>/tmp`), removed afterwards; the server also sweeps leftovers older than an hour at start.

## API Endpoints

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/health` | db, ffmpeg (version, filters, missing; says when `FFMPEG_PATH` was ignored), Claude, video-kit, skills |
| `GET` | `/api/jobs` | List jobs with clip counts |
| `POST` | `/api/jobs` | Create a job (JSON or multipart with video); `skillId` optional, unknown is `400` |
| `GET` | `/api/jobs/:id` | Job detail with transcript and all clips |
| `POST` | `/api/jobs/:id` | Retry a failed job (`409` while it waits for storyboard approval) |
| `POST` | `/api/jobs/:id/render` | Approve storyboards and render (`409` unless the job is in `storyboard_review`) |
| `GET` | `/api/clips/:id` | Single clip |
| `GET` | `/api/clips/:id/edl` | `{ edl, summary }` |
| `POST` | `/api/clips/:id/review` | Review a clip (approve/reject/edit) |
| `POST` | `/api/clips/:id/re-edit` | `{ skillId?, tweaks?, hook?, instructions?, replan? }`; `202 { clip }`, `400`, `404`, `409`, `422` |
| `GET` `POST` `DELETE` | `/api/skills`, `/api/skills/:id` | Skills |
| `GET` | `/api/sounds` | Sounds with licences |
| `GET` | `/api/director`, `/history`, `/memory`, `/calls` | Director status, conversation, style memory, calls |
| `POST` | `/api/director/messages`, `/api/director/rules` | Chat message (`202`), add a rule |
| `DELETE` | `/api/director/rules/:id` | Delete a rule |
| `GET` | `/api/voice` | Voice memory + edit history |
| `GET` | `/api/media/:kind/:file` | Serve files (clips/sources/uploads) with the right content type |

There is no `/api/mind`; it answers `404`. With `MINDS_BUILDER_API_KEY` the Director page talks to the Mind through `/api/director` (`provider: "minds"`), and `/api/health` reports the Mind under `minds`.

## Database

SQLite via `@libsql/client`. Core tables: **jobs**, **clips** (with `skill_*`, `title_card`, `planner`, `edl`, `render_rev`, `render_status`, `checks`, `assets`), **voice_edits**, **clip_edits** (every re-edit request), **settings**. Director tables (`director_messages`, `director_memory`, `director_calls`) are created on first use by `db/director.js`. Every column added by the edit overhaul is nullable or has a default, so existing databases open unchanged (`db/migration.test.js`); old clips read as `renderStatus: "legacy"`.

## Tests

```bash
pnpm test     # backend (node --test) then frontend (tsx --test)
```

No test touches the network or the real `data/` folder. Render tests run the real ffmpeg and skip when it is missing.

### Live Claude check (spends credit, opt-in)

```bash
ANTHROPIC_API_KEY=... node backend/scripts/live-claude-smoke.mjs --live      # 4 calls, tokens and cache use per call
node backend/scripts/live-claude-smoke.mjs --dry                              # builds the requests, no network
```

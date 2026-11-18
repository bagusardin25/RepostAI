# Animated shorts — plan

2026-11-18. Status: **approved; 2D prototype built** (see "Prototype results" at the end).

## What it is

A new source kind, **animated short**. Instead of a YouTube link, the creator gives a **topic** ("why cats knock things off tables") or a **finished script**. RepostAI returns one 20–30 s vertical (9:16) cartoon with captions, music, sound effects and post copy for TikTok, Instagram and X, ready to repost.

2D cartoon comes first. 3D (Blender) uses the same plan format later.

## How it works

```
topic or script
  → Director (1 Claude call, structured JSON): script, scenes, title card, post copy
      chooses only from a fixed library: scene templates, original characters, poses, backdrops, props
  → short.json  (the whole video as data; no drawing code is written per video)
  → video-kit renders the frames: 2D Canvas in headless Edge (3D later: Blender EEVEE)
      → storyboard image first (one key frame per scene), then the silent animation mp4
  → existing edit engine: EDL with the script's words as captions, title card, sound effects at scene
    changes, a music bed, loudness, checks, storyboard, per-platform copy
  → clip mp4 + .srt + checks.json + copy, like any other RepostAI clip
```

### 1. Director: `planShort`

- One structured call (`backend/schemas/claude/short-plan.schema.json`, Opus 5.5, effort `high`).
- Claude writes the script line by line and gives each line a scene. For each scene it picks:
  - a **template**: `hook` (title + character entrance), `explain` (character acts on a backdrop with a prop), `list` (2–4 items appear one by one while a character points), `compare` (two sides, before/after), `outro` (character waves, follow line);
  - a **character** and **poses**: the kit's rig poses (stand, walk, look, point, wave, cheer, sit, bow);
  - a **backdrop** (studio, room, park, city, night sky) and **props** (lightbulb, phone, coin, clock, heart, check, cross, rocket, book, cup);
  - a few words of on-screen text where the template has a slot.
- Every choice is an enum in the schema. The code clamps the rest: total 20–30 s, each scene 2–8 s, 4–7 scenes, text lengths.
- The same answer carries the title card and the post copy per platform, so no second call is needed.
- **Without a key**, a rule-based plan turns a script into scenes (one sentence per scene, templates in a fixed order) and still renders. A bare topic without a key is refused with a plain message.

### 2. Original characters only

- The library ships its own characters: **Pip** (round head, orange hoodie) and **Juno** (tall, green jacket, glasses), drawn in a flat cartoon style on the kit's rig. 3D gets blocky versions of the same two.
- Claude can only pick from them; it never writes drawing code, so it cannot draw an existing show's character.
- The Director's instructions also say: no recreation of existing shows, films, games, mascots or brands (names, looks, catchphrases). A topic about one becomes original stand-ins, and the post copy does not claim to be that show.

### 3. Rendering the frames (video-kit, read-only)

- RepostAI keeps its own small animation library in `backend/anim/` (the page runtime, the scene templates, the characters' style). The kit stays untouched.
- Per short, the builder makes a temp kit folder under `RENDER_TMP_DIR` with `build.mjs new`, drops in the library and `short.json`, writes the timeline (1080×1920, 30 fps, scenes and key moments), then runs:
  - `board` → the storyboard image (shown before the full render);
  - `final --no-credits` → a silent mp4 (sound is added by the edit engine).
- The temp folder is always deleted. Renders go through the lease when `VIDEO_KIT_LEASE` points at `with-lease.mjs` (this PC); a server without it runs the kit directly.

### 4. Finishing (existing edit engine)

- The animation becomes the source of a normal EDL: one segment per scene, no crop or reframe (it is already 9:16).
- Caption words get exact times from the timeline (each line is laid over its scene), so no timing estimate is needed.
- The chosen skill (default `clean-default`; `hype-reel` for upbeat topics) gives the caption look, title card, sound effects on scene changes (`whoosh`, `pop`), a code-made music bed, loudness and the checks.
- The post copy from step 1 is stored with the clip.

### 5. Where it shows up

- **Prototype (this build):** behind the flag `ANIMATED_SHORTS=true`. A command `node backend/scripts/make-short.mjs --topic "..."` (or `--script file.txt`) runs everything and writes the storyboard, mp4, `.srt`, checks and copy into `DATA_DIR/shorts/<id>/`. `--board-only` stops after the storyboard.
- **Next step (after the prototype is liked):** "Animated short" as a second tab on the desk (topic box), the same job stages and clip cards, and re-edit with instructions ("make scene 3 a list") as a second `planShort` call with the previous plan.

## Cost and time for one 30 s short (estimates)

| Step | Calls | Time |
|---|---|---|
| `planShort` (script, scenes, copy) | 1 Opus 5.5 call: about 4–6k tokens in (system prompt with the library, cached after the first short), about 2–3k out | 20–40 s |
| Storyboard (`board`) | — | about 5 s |
| 2D frames (`final`, 900 frames at 1080×1920) | — | 20–30 s (the kit made 30 s of the heavier 关雎 ink-wash video in 26–29 s on this PC) |
| Edit engine (captions, sound, loudness, checks) | — | 15–40 s (`hype-reel` runs at about 1.3 s per output second) |
| **Total, 2D** | **1 call** | **about 1–2 min** |
| 3D later: Blender EEVEE, 900 frames | same 1 call | about 4 min of frames (0.25 s a frame) plus the edit pass; one at a time on this PC (the heavy lease) |

A re-edit is one more call. No call writes code, which keeps it fast and cheap.

## Tests (prototype)

- Schema and normalizer: enums, clamping of length and scene count, unknown values replaced.
- Rule-based plan from a script.
- Timeline writer and caption word timing: pure functions, exact outputs.
- EDL from a short: validates and has the right captions and sound effects.
- The real kit render runs only when `VIDEO_KIT_DIR` is set (skipped in CI). `pnpm test` stays green and never calls Claude.

## Not in the prototype

- The desk tab, API route and re-edit (next step above).
- Narration. The first version is captions + music + sound effects, the usual style for repostable explainers. A voice can come later.
- 3D. The plan format already has `renderer: "canvas" | "blender"`; the Blender templates are the follow-up.

## Prototype results (2026-11-18)

Built behind `ANIMATED_SHORTS=true`:

- `backend/pipeline/anim/`: `library.js` (the names Claude may pick), `plan.js` (`planShort`, normalizer, rule-based plan), `kit.js` (temp video-kit folder, `board`, `check`, `final`), `edl.js` (EDL bridge), `make-short.js` (the two steps), `anim.test.js` (22 tests).
- `backend/anim/page/`: `toon.js` (Pip, Juno, poses, 12 props, 5 backdrops) and `scenes.js` (the 5 templates). Both are pure functions of t.
- `backend/schemas/claude/short-plan.schema.json`, and the `planShort` task in `claude/config.js`.
- The command: `backend/scripts/make-short.mjs`.

Live run on the topic "Why do cats knock things off tables?", with Claude, the 1080×1920 output, `educational-explainer` chosen by Claude:

| Step | Measured |
|---|---|
| `planShort` (Opus 5.5, effort high) | 1 call, 24.2 s: 37 input tokens, 3,101 cache-write, 2,267 output |
| Storyboard | about 8 s |
| Frame check (every 2nd frame) | about 2 s |
| Drawing 894 frames | 27.3 s |
| Edit engine (captions, title, sound, loudness, checks) | 12.9 s |
| **Total** | **about 80 s** for a 29.8 s short; loudness −14.0 LUFS |

A second short reads the 3.1k-token system prompt from the cache, so it costs about 2.3k output tokens.

Known gaps:

- The edit engine skips its loudness, silence and clipping checks, because the drawn source has no sound. The music and effects are added afterwards. The loudness was measured by hand.
- The kit's frame check reports the cartoon pop-ins (props, bubbles, labels) as "jumps". They are deliberate; the report is kept in `render-run.json`.
- In `compare` the left side is always the "bad" side, so Claude has to phrase both sides to fit that.
- Not built yet: the desk tab, the API route and re-edit, narration, 3D.

## Music library and narration (2026-11-18)

**Music from MuseScore Studio.** Five original tracks, one for each mood Claude can pick (`music` in the plan):

| Mood | Track | What it sounds like |
|---|---|---|
| calm | `ms:calm-piano` | piano arpeggios over strings |
| playful | `ms:playful-pluck` | pizzicato and glockenspiel |
| upbeat | `ms:upbeat-pop` | piano offbeats, bass and marimba |
| curious | `ms:curious-woodwind` | clarinet, bassoon and pizzicato |
| chill | `ms:chill-keys` | electric piano, vibraphone and pad |

- **How a track is made.** `backend/pipeline/music/score.js` writes each one as MusicXML in code: a key, a tempo, a four-chord loop, the instruments, and a melody in A A B A form, made the same way on every run. No existing tune is used.
- **Rendering.** `node backend/scripts/make-music-library.mjs` renders the tracks with MuseScore Studio (`MUSESCORE_PATH`, or the usual install folder). Each is 32 bars, about 64–101 s, faded out and levelled to −18 LUFS. They go into `MUSIC_DIR` (default `DATA_DIR/music`) with a video-kit `sounds.json`. That took 15–23 s per track on this PC, and the five files come to 9.5 MB.
- **Licence.** The scores are ours and MuseScore's MS Basic sounds are MIT-licensed, so no attribution is needed. The credits file still names the track.
- **Playing them.** Clips use the tracks as `ms:<id>` sound ids, which the EDL and skill schemas accept. A server without the rendered files falls back to the code-made beds.

**ElevenLabs narration** (`--narrate`, needs `ELEVENLABS_API_KEY`):

- **Settings.** `backend/lib/elevenlabs.js` uses `with-timestamps`. You can choose the voice, model, language and speed with `ELEVENLABS_VOICE_ID`, `ELEVENLABS_MODEL`, `ELEVENLABS_LANGUAGE` and `ELEVENLABS_SPEED`. The defaults are the premade voice Bill and `eleven_multilingual_v2`.
- **Cache and key.** Each line is cached by its text and settings, so a re-render costs no credits. The key goes only in the request header, never into logs, files or error messages.
- **What the narration changes.** Each scene lasts as long as its spoken line, plus 0.3 s before and 0.35 s after. The captions use the spoken word times, and a character's mouth moves only while its line plays. The lines are laid under the animation as its sound track, so the edit engine treats them as the voice: it ducks the music under it, applies the high-pass filter, and runs the loudness and silence checks.
- **Cost.** A 30 s short is about 300–400 characters, so a few percent of the free tier's 10k credits a month.

Measured: the cat short re-rendered with `ms:curious-woodwind` in about 70 s, at −14.6 LUFS. Narration is tested with a fake API only: no live ElevenLabs call has been made yet.

# RepostAI

**One source. Three vertical cuts. Four text drafts. You review. Nothing publishes.**

RepostAI turns a YouTube video into a **content pack**: three automatically edited 9:16 clips (TikTok, Reels, X) plus a script, carousel, thread, and LinkedIn draft. The **Director**, powered by [Claude](https://www.anthropic.com/claude), looks at the transcript and sampled frames, picks the moments and chooses an **edit style** (a skill) per clip. The editor then cuts dead air, reframes on the speaker, adds punch-in zooms, burns animated captions and a title card, grades the picture and finishes the sound. You approve, rewrite, re-edit, or skip. Those decisions steer the next pack.

**Live app:** [repostai-nine.vercel.app](https://repostai-nine.vercel.app) · **Demo:** [3-minute video](https://youtu.be/BPagZq-LnMM) · **Tested on every pull request** by [TestSprite](https://www.testsprite.com), which has found [26 bugs so far](#every-bug-testsprite-found). See [How it's tested](#how-its-tested).

Built for [Creative Minds Jam #1](https://creativemindsjam.com/), track **Content Repurposing Across Platforms**. Extended for [TestSprite Hackathon Season 4](https://www.testsprite.com/hackathon-s4).

> The Director runs on the Minds platform by Animoca Brands or on the Claude API. With `MINDS_BUILDER_API_KEY` set, your Mind picks the moments, writes the copy and drafts, learns from your reviews in its own conversation, writes the follow-up and answers the Director chat. With `ANTHROPIC_API_KEY`, Claude does the same with frames from the video and also plans each clip's edit. With neither, rules pick the moments. Either way the skills edit every clip.

<p align="center">
  <img src="docs/screenshots/landing.png" alt="RepostAI landing: one source, three vertical cuts, four text drafts" width="920" />
</p>

## Links

| What | Link |
|---|---|
| Live app | [repostai-nine.vercel.app](https://repostai-nine.vercel.app) (no sign-up: open the desk and click **Run the sample**) |
| Demo video | [YouTube, 3 minutes](https://youtu.be/BPagZq-LnMM) |
| Write-up | [Medium: I planted a bug to test my merge gate](https://medium.com/@bagusardinp/i-planted-a-bug-to-test-my-merge-gate-the-test-written-for-it-passed-8dbc759ecf96) |
| X thread | [On X](https://x.com/ArdinPrayoga/status/2114890540626174296) |
| PR with the TestSprite check | [#6: a planted bug, the gate, and the fix](https://github.com/bagusardin25/RepostAI/pull/6) |
| TestSprite runs on #6 | [Run 1: 30/32, blocked](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/0aa88bf2-b030-4578-a6f3-3963a511e7be/execution/610c5981-e13c-4561-b100-e3e533a8e86c) · [Run 10: 32/32, merged](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/0aa88bf2-b030-4578-a6f3-3963a511e7be/execution/dffae7d7-cf56-4a94-b605-d8ec438c5d14) · [all ten](#what-the-loop-caught-pr-6) |
| Earlier loops | [#4: packs that stole each other's agent replies](https://github.com/bagusardin25/RepostAI/pull/4) · [#5: the redesign](https://github.com/bagusardin25/RepostAI/pull/5) |
| Every bug TestSprite found | [26 bugs: where each was found and the commit that fixed it](#every-bug-testsprite-found) |

---

## What you walk away with

Paste a public YouTube link (captions required). Review in minutes, not the afternoon recut.

| Output | What it is |
|---|---|
| 3 vertical clips | 9:16 cuts for TikTok, Instagram Reels, and X, each with the lines spoken in it and a `.srt` subtitle file |
| 4 text drafts | TikTok script, IG carousel, X thread, LinkedIn post |
| Your call | Approve, Save & approve, or Reject (or **A** / **R** on the keyboard), then **Copy pack** |

Nothing posts. MP4s and `.srt` files download one at a time.

---

## How a creator uses it

```
Pick a source  →  Wait  →  Review what is left  →  Take the pack
```

1. **Start** on `/desk` — paste a YouTube link, drop a video file plus its YouTube link for captions, or **Run the sample**.
2. **Wait** — getting the video, picking moments, cutting clips. The page updates by itself.
3. **Review** — sticky bar shows `ready / need review`. Edited clips count as **Ready**. Each clip plays in a phone-shaped 9:16 frame with its hook on screen, and **Safe zones** shades where TikTok, Reels, or X draws its own buttons and text. On a selected clip, **J** / **K** move, **A** approves, **R** rejects, **C** copies the post.
4. **Take** — **Copy pack** copies ready clips (hook, caption, tags, and the timed transcript) plus all four drafts. Download each MP4 and its `.srt` separately.

Optional: **Style** (`/voice`) is keep/stop rules from those reviews. **Director** (`/director`) is the status, memory and conversation of the Claude Director. **Skills** (`/skills`) lists the edit styles. You do not need any of these pages to finish a pack.

**Start** on the desk — one box takes everything. Paste a YouTube link (anywhere on the page works) to see its title and thumbnail, drag a video in and the box grows into a drop zone, or run the sample.

<p align="center">
  <img src="docs/screenshots/desk.png" alt="Desk — one box for a YouTube link, a dropped video file, or the sample" width="920" />
</p>

**Watch** it work — the bar follows the backend's real stage, download size and clip count, and the three 9:16 frames fill in as each cut finishes.

<p align="center">
  <img src="docs/screenshots/processing.png" alt="Processing — cutting clip 2 of 3, with live progress and the 9:16 frames filling in" width="920" />
</p>

**Review** the pack — three 9:16 clips, hooks, captions, and Copy pack. Nothing publishes.

<p align="center">
  <img src="docs/screenshots/pack.png" alt="Content pack — review three 9:16 clips before anything ships" width="920" />
</p>

---

## Why the Director matters

Without an Anthropic key everything still works: moments are picked by rule and the default skill edits the clips. The pack then says **Alternative processing** and explains how its clips were picked. On the happy path the Director is the product: it plans the pack with vision, picks a skill per clip, plans each edit (which fillers to cut, where to punch in, which words to emphasize), keeps a local memory that your reviews and re-edits rewrite, and writes a follow-up after every ready pack.

### Prove persistence (pack 1 → pack 2)

1. Open [`/desk`](http://localhost:3000/desk), click **Run the sample** or paste a **public YouTube URL with captions**.
2. Reject one clip with a note (for example `skip cold intros`) and/or save a shorter caption.
3. Open **Style** — keep/stop rules. Open **Director** for the style memory the Director wrote from them, and the conversation.
4. Run a second pack.
5. Compare (`/jobs/compare?a=<first>&b=<second>`) for hook / caption / window diffs.

The tenets live in every Director prompt (`backend/lib/tenets.js`). The Director page shows them read-only.

### Voice loop

```
Pack N: the Director proposes clips and edits
        │
        ▼
You reject TikTok: "skip cold intros"
You rewrite an Instagram caption shorter
You re-edit X with another skill
        │
        ▼
Next pack injects those notes (and the style memory distilled from them) before the Director plans again
```

<p align="center">
  <img src="docs/screenshots/style.png" alt="Style — keep and stop rules learned from your reviews" width="920" />
</p>

<p align="center">
  <img src="docs/screenshots/mind.png" alt="The earlier agent page (replaced by the Director page)" width="920" />
</p>

### Tenets

- **NEVER publish** — only propose packs for human review
- **NEVER change** the creator's core claim — adapt format and tone only
- **Prefer hook-first clips** — skip long intros unless you like them
- **Ground every timestamp** in the transcript — do not invent speech
- **Respect platform limits** — TikTok/IG ≤ 2200 chars, X ≤ 280 chars

---

## How it's tested

Every pull request is tested end to end by [TestSprite](https://www.testsprite.com) on its own Vercel preview, and `main` only takes a pull request whose TestSprite check passed.

```
Write a change  →  open a PR  →  Vercel builds a preview  →  TestSprite runs the suite on it
      ↑                                                                   │
      └────────  fix the root cause  ←  read the failure on the PR  ←─────┘
```

- **Trigger:** the TestSprite GitHub App fires on the Vercel **Preview** deployment of each PR and tests `https://repostai-git-{branch-slug}-bagusardinp-3679s-projects.vercel.app`. Previews call the production API, so a run exercises the real pipeline, the Director included.
- **Results:** a TestSprite comment on the PR (per-test video, steps, error, cause, and fix) and a `TestSprite V3` commit status.
- **CI:** GitHub Actions runs `pnpm lint`, `pnpm test`, and `pnpm build` on every pull request ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)).
- **Merge gate:** a ruleset on `main` requires a pull request, a passing `TestSprite V3` status, and a passing CI job, with no bypass. TestSprite reports failures as a failing status, so a failed test holds the merge. The one exception is a docs-only commit: the README update that added the demo links and the full bug list was pushed straight to `main`, outside the gate.

### Every bug TestSprite found

TestSprite has found **26 bugs** in RepostAI so far. Each one went through the same loop:

1. A run on the pull request fails or is blocked, and the required check holds the merge.
2. We read the run (video, steps, error) and, when packs are involved, the Railway logs.
3. We fix the root cause in its own commit. The commit message names the test that found it.
4. The next run on the pull request checks the fix.

| TestSprite project | Cases | Pull requests | Bugs found |
|---|---|---|---|
| First project | 59, then 91 | #2 to #5 | 21 |
| *RepostAI PR gate* | 32 | #6 | 5 |

**In the pipeline and the API**

| # | Bug | Found by | Fixed in |
|---|---|---|---|
| 1 | Packs started together took each other's Mind replies, timed out, and fell back to the non-AI picker | Runs on [#2](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/734e4b92-5ac8-432c-9270-df86c2c3cc32/execution/02509878-5e69-436d-81f4-d98f24a13fb7) and [#3](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/734e4b92-5ac8-432c-9270-df86c2c3cc32/execution/3ac723bd-8af9-4296-bcda-77f75757b31c) | [#4](https://github.com/bagusardin25/RepostAI/pull/4), [`0b90521`](https://github.com/bagusardin25/RepostAI/commit/0b90521) |
| 2 | Packs cut off by an API restart stayed on "Preparing clips" forever | Runs on [#2](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/734e4b92-5ac8-432c-9270-df86c2c3cc32/execution/02509878-5e69-436d-81f4-d98f24a13fb7) and [#3](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/734e4b92-5ac8-432c-9270-df86c2c3cc32/execution/3ac723bd-8af9-4296-bcda-77f75757b31c) | [#4](https://github.com/bagusardin25/RepostAI/pull/4), [`0b90521`](https://github.com/bagusardin25/RepostAI/commit/0b90521) |
| 3 | The API process died on an uncatchable `fetch` assertion, and 26 packs in progress failed | [#4, run 1](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/734e4b92-5ac8-432c-9270-df86c2c3cc32/execution/8b696b5f-7b8b-48d7-b164-bf2ab64db329) | [#4](https://github.com/bagusardin25/RepostAI/pull/4), [`b30c0c4`](https://github.com/bagusardin25/RepostAI/commit/b30c0c4) |
| 4 | ffmpeg ran out of threads (`pthread_create failed`) when several packs were cut at once | The first runs | [#2](https://github.com/bagusardin25/RepostAI/pull/2), [`d9df30e`](https://github.com/bagusardin25/RepostAI/commit/d9df30e) |
| 5 | The Nth pack waited about N × 3 minutes for the Mind | [#4, run 2](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/734e4b92-5ac8-432c-9270-df86c2c3cc32/execution/8689bf2c-2273-4799-8c5f-f2f37c36e666) and [a #5 run](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/734e4b92-5ac8-432c-9270-df86c2c3cc32/execution/eb4b890e-d4d7-44b6-a50d-e751de71846e) | [#4](https://github.com/bagusardin25/RepostAI/pull/4), [`4518e5c`](https://github.com/bagusardin25/RepostAI/commit/4518e5c) |
| 6 | Demo packs sat on "Preparing clips" because each one cut the same windows again | Runs on #4 | [#4](https://github.com/bagusardin25/RepostAI/pull/4), [`0b61b33`](https://github.com/bagusardin25/RepostAI/commit/0b61b33) |
| 7 | A pack deleted mid-run still inserted its clips (`FOREIGN KEY constraint failed`) | A #5 run, in the Railway logs | [#4](https://github.com/bagusardin25/RepostAI/pull/4), [`6eb1bd1`](https://github.com/bagusardin25/RepostAI/commit/6eb1bd1) |

**On the page**

| # | Bug | Found by | Fixed in |
|---|---|---|---|
| 8 | After one failed request, the pack page stopped polling and showed only "Failed to fetch" | [#4, run 1](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/734e4b92-5ac8-432c-9270-df86c2c3cc32/execution/8b696b5f-7b8b-48d7-b164-bf2ab64db329) | [#4](https://github.com/bagusardin25/RepostAI/pull/4), [`22ae6fb`](https://github.com/bagusardin25/RepostAI/commit/22ae6fb) |
| 9 | The landing page had no system status control | Runs on #4 and #5 | [#4](https://github.com/bagusardin25/RepostAI/pull/4), [`c8d0baa`](https://github.com/bagusardin25/RepostAI/commit/c8d0baa) |
| 10 | Compare could show the selected pack on the wrong side of its Earlier/Later control | Runs on #4 | [#4](https://github.com/bagusardin25/RepostAI/pull/4), [`0b61b33`](https://github.com/bagusardin25/RepostAI/commit/0b61b33) |
| 11 | An MP4 link played the clip instead of downloading it | [#4, run 3](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/734e4b92-5ac8-432c-9270-df86c2c3cc32/execution/9c7268ec-939b-4872-b7b5-c8382819a1cd) | [#5](https://github.com/bagusardin25/RepostAI/pull/5), [`73317a8`](https://github.com/bagusardin25/RepostAI/commit/73317a8) |
| 12 | Enter on a non-YouTube link did nothing and showed no error | [#5, run 1](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/734e4b92-5ac8-432c-9270-df86c2c3cc32/execution/6cbef7c9-2c53-4cdf-9082-76f4a2e952b0) | [#5](https://github.com/bagusardin25/RepostAI/pull/5), [`788682c`](https://github.com/bagusardin25/RepostAI/commit/788682c) |
| 13 | The "Download MP4s" section disappeared in the redesign merge | [#5, run 2](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/734e4b92-5ac8-432c-9270-df86c2c3cc32/execution/51e1ad2d-72b5-4de8-9d06-698449a456da) | [#5](https://github.com/bagusardin25/RepostAI/pull/5), [`4f592e9`](https://github.com/bagusardin25/RepostAI/commit/4f592e9) |
| 14 | "Cut this video" stayed disabled for a non-YouTube link, so a click did nothing | [#5, run 3](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/734e4b92-5ac8-432c-9270-df86c2c3cc32/execution/03509d9a-b03f-4d55-89f5-ffbdc3a63d53) | [#5](https://github.com/bagusardin25/RepostAI/pull/5), [`d690215`](https://github.com/bagusardin25/RepostAI/commit/d690215) |
| 15 | The pack page jumped 646 px about 1.2 s after the pack turned ready, under the user's click | [#6, run 3](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/0aa88bf2-b030-4578-a6f3-3963a511e7be/execution/89d8856e-85eb-45fe-94a8-94de25f8194b) | [#6](https://github.com/bagusardin25/RepostAI/pull/6), [`cd025b0`](https://github.com/bagusardin25/RepostAI/commit/cd025b0) |
| 16 | The Desk's delete button sat inside the row's link and stayed invisible until hover | [#6, run 4](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/0aa88bf2-b030-4578-a6f3-3963a511e7be/execution/aff0d635-55d4-47a3-bac3-b018c5f343e6) | [#6](https://github.com/bagusardin25/RepostAI/pull/6), [`1dfe597`](https://github.com/bagusardin25/RepostAI/commit/1dfe597) |
| 17 | The Mind page showed nothing while the Minds API was slow, then only an error | [#6, run 7](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/0aa88bf2-b030-4578-a6f3-3963a511e7be/execution/54065649-b779-4bee-935a-eb3166abd33f) | [#6](https://github.com/bagusardin25/RepostAI/pull/6), [`1ed6e5e`](https://github.com/bagusardin25/RepostAI/commit/1ed6e5e) |

**In labels and messages**

| # | Bug | Found by | Fixed in |
|---|---|---|---|
| 18 | Finished packs still read "Ready for review"; there was no "Completed" | [The run on #2](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/734e4b92-5ac8-432c-9270-df86c2c3cc32/execution/02509878-5e69-436d-81f4-d98f24a13fb7) | [#3](https://github.com/bagusardin25/RepostAI/pull/3), [`7e12986`](https://github.com/bagusardin25/RepostAI/commit/7e12986) |
| 19 | "Copied" reset after 2 s, so a copied clip had no state of its own | Runs on #4 and #5 | [#4](https://github.com/bagusardin25/RepostAI/pull/4), [`09212ca`](https://github.com/bagusardin25/RepostAI/commit/09212ca) |
| 20 | A pack never said whether the Mind or the fallback had picked its moments | Runs on #4 and #5 | [#4](https://github.com/bagusardin25/RepostAI/pull/4), [`415afcc`](https://github.com/bagusardin25/RepostAI/commit/415afcc) |
| 21 | Copy pack's "3 still need review" read as if the clips had been dropped | [#4, run 3](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/734e4b92-5ac8-432c-9270-df86c2c3cc32/execution/9c7268ec-939b-4872-b7b5-c8382819a1cd) | [#5](https://github.com/bagusardin25/RepostAI/pull/5), [`73317a8`](https://github.com/bagusardin25/RepostAI/commit/73317a8) |
| 22 | A search with no matches said "Nothing in this tab." | [#5, run 1](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/734e4b92-5ac8-432c-9270-df86c2c3cc32/execution/6cbef7c9-2c53-4cdf-9082-76f4a2e952b0) | [#5](https://github.com/bagusardin25/RepostAI/pull/5), [`788682c`](https://github.com/bagusardin25/RepostAI/commit/788682c) |
| 23 | Approved clips read "Approved" while the review bar counted them as ready | [#5, run 3](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/734e4b92-5ac8-432c-9270-df86c2c3cc32/execution/03509d9a-b03f-4d55-89f5-ffbdc3a63d53) | [#5](https://github.com/bagusardin25/RepostAI/pull/5), [`d690215`](https://github.com/bagusardin25/RepostAI/commit/d690215) |
| 24 | The status dialog said "Projects" instead of "Saved projects" | [#5, run 3](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/734e4b92-5ac8-432c-9270-df86c2c3cc32/execution/03509d9a-b03f-4d55-89f5-ffbdc3a63d53) | [#5](https://github.com/bagusardin25/RepostAI/pull/5), [`d690215`](https://github.com/bagusardin25/RepostAI/commit/d690215) |
| 25 | One clip had two names: Instagram on its card, Reels in the progress frames and downloads | [#6, run 5](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/0aa88bf2-b030-4578-a6f3-3963a511e7be/execution/0222564e-63ad-41d1-9e75-5761d676ff86) | [#6](https://github.com/bagusardin25/RepostAI/pull/6), [`98ef822`](https://github.com/bagusardin25/RepostAI/commit/98ef822), [`7c31972`](https://github.com/bagusardin25/RepostAI/commit/7c31972) |
| 26 | "Why this moment" inside a clip card read like the pack's "Why these moments" | [#6, run 5](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/0aa88bf2-b030-4578-a6f3-3963a511e7be/execution/0222564e-63ad-41d1-9e75-5761d676ff86) | [#6](https://github.com/bagusardin25/RepostAI/pull/6), [`98ef822`](https://github.com/bagusardin25/RepostAI/commit/98ef822) |

Two more turned up because of the runs, though no test failed on them:

- **The review API had no caption limit.** It saved a 300-character X caption with HTTP 200. We found it while checking why the case for the planted bug passed. The API now answers `422` ([#6](https://github.com/bagusardin25/RepostAI/pull/6), [`da9e32d`](https://github.com/bagusardin25/RepostAI/commit/da9e32d)).
- **Test runs wrote to production.** Previews call the production API, so the runs left 104 demo packs on the live desk and taught the saved style from test reviews. Sandbox mode keeps them out now ([#5](https://github.com/bagusardin25/RepostAI/pull/5), [`34e62a5`](https://github.com/bagusardin25/RepostAI/commit/34e62a5), [`1001eec`](https://github.com/bagusardin25/RepostAI/commit/1001eec), [`2cb906d`](https://github.com/bagusardin25/RepostAI/commit/2cb906d); see [Test runs stay out of production data](#test-runs-stay-out-of-production-data)).

One bug got through: the regression planted on purpose in #6. The case written for it passed without clicking Save & approve, and the bug was caught by hand. [PR #6](#what-the-loop-caught-pr-6) has the details.

The sections below have each pull request's runs and root causes.

### Test runs stay out of production data

Previews call the production API, so the first runs left about a hundred demo packs on the live desk and taught the saved style from test reviews. Now a pack started from a pull request preview (origin `<project>-git-<branch>-*.vercel.app`, any branch but `main`) is marked **sandbox**:

- The live desk, the Style page, and the style used for real packs leave sandbox packs and their reviews out. Previews still see them, so the suite runs unchanged.
- Reviews and follow-ups on sandbox packs are not sent to the Mind, so test runs do not teach it.
- The pack page and the desk mark them **Preview test pack**.
- Test packs from before this change were marked with a one-time, reversible script ([`backend/scripts/mark-sandbox.mjs`](backend/scripts/mark-sandbox.mjs): a dry run by default, `--apply`, and `--undo`). Nothing was deleted.

### What the suite covers

32 frontend UI cases built in the TestSprite 3.0 web portal, in the project *RepostAI PR gate*, with no sign-in. Every pull request runs all of them on its own preview.

| Area | Cases | What they check |
|---|---|---|
| Landing and navigation | 5 | Landing → desk, header navigation, a theme toggle that persists, the system status dialog, Style → back to the desk |
| Starting a pack and errors | 4 | The demo sample, a non-YouTube link is refused with a message, a failed pack shows its error and Retry, an unknown pack id shows "Job not found" |
| Review | 5 | Approve, edit the hook and Save & approve, reject with a note, Approve all remaining, an X caption over 280 characters cannot be approved |
| Pack workspace | 4 | A finished pack's clips and drafts, view presets, the source transcript and its search, Why these moments |
| Taking the pack | 4 | Copy one post, Copy pack, the four text drafts, the three MP4 download links |
| Desk | 4 | Open a pack, search, list filters, delete a project |
| Learning loop | 6 | Compare two packs, the learned style rules and their details, the Mind's status, its conversation, and its saved rules |

Cases that change a pack start their own from the demo sample. Cases that only read open a pack from the **Reviewed** tab, which no case changes.

`pnpm test` adds unit tests for the pipeline (Mind queue and time limits, transcript grounding, voice memory, ffmpeg, YouTube limits, interrupted packs), media downloads, the crash guard, sandbox detection and filtering, the backfill script, the caption limit, and frontend helpers (download links, Copy pack, clip transcripts and `.srt`, safe zones, the caption limit on review).

### What the loop caught: PR #2 and #3

The first runs, 59 cases on [PR #2](https://github.com/bagusardin25/RepostAI/pull/2) and [PR #3](https://github.com/bagusardin25/RepostAI/pull/3), found these problems. They also found the Mind reply race and the stuck packs that PR #4 fixes.

| Found in | What the tests saw | Root cause | Commit |
|---|---|---|---|
| PR #2 | Sample packs ended in Failed with "pthread_create failed: Resource temporarily unavailable" when several were cut at once | Every pack ran ffmpeg with no limit on processes or threads | `d9df30e` |
| PR #2 | The Completed filter listed finished packs, but every row still read "Ready for review" | No label for a pack with nothing left to review | `7e12986` |

### What the loop caught: PR #4

[PR #4](https://github.com/bagusardin25/RepostAI/pull/4) went through the loop. TestSprite ran before and after its fixes, 83 cases in the first run and 91 after:

| Run | Commit | Passed | Failed | Blocked |
|---|---|---|---|---|
| [PR #4, run 1](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/734e4b92-5ac8-432c-9270-df86c2c3cc32/execution/8b696b5f-7b8b-48d7-b164-bf2ab64db329) | `0b90521` | 50 | 15 | 18 |
| [PR #4, run 2](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/734e4b92-5ac8-432c-9270-df86c2c3cc32/execution/8689bf2c-2273-4799-8c5f-f2f37c36e666) | `22ae6fb` | 56 | 15 | 20 |
| [PR #5](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/734e4b92-5ac8-432c-9270-df86c2c3cc32/execution/eb4b890e-d4d7-44b6-a50d-e751de71846e) | `c3d2f12` | 64 | 17 | 10 |
| [PR #4, run 3](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/734e4b92-5ac8-432c-9270-df86c2c3cc32/execution/9c7268ec-939b-4872-b7b5-c8382819a1cd) | `c8d0baa` | 83 | 3 | 5 |

Each fix is its own commit, and its message says what TestSprite found:

| What the tests saw | Root cause | Commit |
|---|---|---|
| Fresh packs sat on "Finding moments", then fell back | Packs started together shared one Mind conversation and took each other's replies | `0b90521` |
| After an API restart, 21 packs stayed on "Preparing clips" forever | Nothing marked the packs a restart had cut off | `0b90521` |
| Packs failed mid-run with "Processing was interrupted by a server restart" | An uncatchable `fetch` socket assertion ended the API process | `b30c0c4` |
| The pack page showed only "Failed to fetch", even after the API was back | The page stopped polling after one failed request | `22ae6fb` |
| Demo packs sat on "Preparing clips" | Every demo pack cut the same windows again | `0b61b33` |
| Compare showed the selected pack on the other side of its Earlier/Later control | The compare query was not ordered by creation time | `0b61b33` |
| Packs sat on "Choosing three moments" past five minutes | A pack had no limit on its time in the Mind queue, so the Nth pack waited about N × 3 minutes | `4518e5c` |
| `FOREIGN KEY constraint failed` in the logs | A pack deleted mid-run still inserted its clips | `6eb1bd1` |
| After Copy post, every card read "Copy post" again | The copied state reset after 2 s | `09212ca` |
| "How this was chosen" listed style notes but not who picked the moments | The section never said whether the Mind or alternative processing chose them | `415afcc` |
| The status dialog could not be opened from the landing page | The landing page had no status control | `c8d0baa` |

### What the loop caught: PR #5

[PR #5](https://github.com/bagusardin25/RepostAI/pull/5) carries the redesign. Its runs, and the last run on #4, found these problems. Each fix is its own commit:

| Found in | What the tests saw | Root cause | Commit |
|---|---|---|---|
| [PR #4, run 3](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/734e4b92-5ac8-432c-9270-df86c2c3cc32/execution/9c7268ec-939b-4872-b7b5-c8382819a1cd) | An MP4 link played the clip instead of saving it | The media route sent no `Content-Disposition`, so the browser opened the video | `73317a8` |
| [PR #4, run 3](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/734e4b92-5ac8-432c-9270-df86c2c3cc32/execution/9c7268ec-939b-4872-b7b5-c8382819a1cd) | "Copied 4 drafts. 3 still need review." read as if the clips had been dropped | The message did not say that clips wait for approval | `73317a8` |
| [PR #5, run 1](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/734e4b92-5ac8-432c-9270-df86c2c3cc32/execution/6cbef7c9-2c53-4cdf-9082-76f4a2e952b0) | Enter on a non-YouTube link did nothing, with no "Invalid YouTube URL" | A disabled submit button also blocks Enter, and the hint waited for the field to lose focus | `788682c` |
| [PR #5, run 1](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/734e4b92-5ac8-432c-9270-df86c2c3cc32/execution/6cbef7c9-2c53-4cdf-9082-76f4a2e952b0) | A search with no matches said "Nothing in this tab." | The empty state did not tell a search apart from an empty tab | `788682c` |
| [PR #5, run 2](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/734e4b92-5ac8-432c-9270-df86c2c3cc32/execution/51e1ad2d-72b5-4de8-9d06-698449a456da) | A finished pack had no "Download MP4s" section | Merging #4 into the redesign renamed the section "Downloads" | `4f592e9` |
| [PR #5, run 3](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/734e4b92-5ac8-432c-9270-df86c2c3cc32/execution/03509d9a-b03f-4d55-89f5-ffbdc3a63d53) | Approved clips read "Approved" while the review bar counted them as ready | The redesign renamed the live app's "Ready" label | `d690215` |
| [PR #5, run 3](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/734e4b92-5ac8-432c-9270-df86c2c3cc32/execution/03509d9a-b03f-4d55-89f5-ffbdc3a63d53) | The status dialog said "Projects" instead of "Saved projects" | The redesign renamed the live app's label | `d690215` |
| [PR #5, run 3](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/734e4b92-5ac8-432c-9270-df86c2c3cc32/execution/03509d9a-b03f-4d55-89f5-ffbdc3a63d53) | "Cut this video" stayed disabled for a non-YouTube link, so clicking it did nothing | The button was enabled only for a YouTube link, so a click never reached the check that explains why | `d690215` |

Run 2 confirmed the run 1 fixes: both copies of "Reject an invalid YouTube link" and "Search projects in the Desk list" passed. Run 3 confirmed the run 2 fix: both copies of "Review a finished pack workspace" passed. The other failures in these runs came from older cases written for the pre-redesign UI (the Upload video and Try sample tabs, a "CONTENT PACK" label, Copy pack including clips still under review) or from the shared preview data, such as deleting one of a hundred sample packs with the same title.

PR #5 was merged with a one-time admin bypass, because its trigger replayed an old list of 91 test IDs, including cases deleted from the plan. Since PR #6, pull requests run on a TestSprite project whose plan holds only the 32 current cases, and the ruleset has no bypass.

### What the loop caught: PR #6

[PR #6](https://github.com/bagusardin25/RepostAI/pull/6) tested the gate itself. Its first commit planted a regression on purpose: Approve skipped the caption limit, so a 300-character X caption was saved and the clip turned Ready. Unit tests and the build still passed.

- **The gate held.** The first run went red, 30 of 32, and the required check blocked the merge.
- **The two failures were test wording, not the app.** One case read the small MP4 links inside the clip cards instead of the "Download MP4s" list. The other searched the transcript for "the" and misread lines that contain it. Both cases were rewritten.
- **The case written for the planted bug passed by mistake.** Its generated script filled the caption but never clicked Save & approve, and the run's AI judge passed it. No caption over 280 characters was saved by any run, which we checked against the API. The case now has to make the click and see the over-limit message. The same had happened on PR #4, where a delete case passed with no delete click in its run log.
- **The real gap was on the server.** The review API accepted a 300-character X caption with HTTP 200, so the limit lived only in one branch of the clip card's handler.

The fix checks the limit for every action but Reject, in the card ([`frontend/lib/caption-limit.ts`](frontend/lib/caption-limit.ts)) and in the API, which now answers `422` for an over-limit caption. Unit tests cover both, so CI catches this without the browser suite.

All ten runs, in order. Every red run held the merge, and each fix is its own commit:

| Run | Commit tested | Result | What it showed | Fix |
|---|---|---|---|---|
| [1](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/0aa88bf2-b030-4578-a6f3-3963a511e7be/execution/610c5981-e13c-4561-b100-e3e533a8e86c) | `235a85a` | 30/32 | Two cases misread the page, and the case for the planted bug passed without clicking Save & approve | `da9e32d`; two cases rewritten |
| [2](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/0aa88bf2-b030-4578-a6f3-3963a511e7be/execution/feb64fe0-42bc-415f-8d2a-b67ae371eea7) | `da9e32d` | 31/32 | The delete case misread a search that lists one row | Case clarified |
| [3](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/0aa88bf2-b030-4578-a6f3-3963a511e7be/execution/89d8856e-85eb-45fe-94a8-94de25f8194b) | `1fa03a0` | 31/32, 1 blocked | The X caption was never filled: the clip cards rendered while the progress panel was still fading out, then jumped 646 px up about 1.2 s later | `cd025b0` |
| [4](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/0aa88bf2-b030-4578-a6f3-3963a511e7be/execution/aff0d635-55d4-47a3-bac3-b018c5f343e6) | `cd025b0` | 30/32, 2 blocked | The delete button sat inside the row's link and stayed at opacity 0 until hover. The X case would not type 300 characters itself. | `1dfe597`; the case now gives the text |
| [5](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/0aa88bf2-b030-4578-a6f3-3963a511e7be/execution/0222564e-63ad-41d1-9e75-5761d676ff86) | `1dfe597` | 30/32 | The cards said Instagram while the progress frames and the downloads said Reels, and "Why this moment" read like "Why these moments" | `98ef822` |
| [6](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/0aa88bf2-b030-4578-a6f3-3963a511e7be/execution/ef37ecb1-a294-4934-8dad-5903170b56b2), [8](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/0aa88bf2-b030-4578-a6f3-3963a511e7be/execution/d137d8e7-df69-4863-9182-b9f23b8fd8f4), [9](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/0aa88bf2-b030-4578-a6f3-3963a511e7be/execution/b1bc5604-ecd0-49e4-aae3-c9fd44b45e5b) | `98ef822`, `1ed6e5e`, `c8ec413` | 31/32, 31/32, 30/32 | The MP4 case and the page disagreed on the Instagram download's name | `7c31972`: one name everywhere |
| [7](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/0aa88bf2-b030-4578-a6f3-3963a511e7be/execution/54065649-b779-4bee-935a-eb3166abd33f) | `7407a3b` | 31/32, 1 blocked | The Mind page waited for a slow Minds API (32 s, then a 500) before it rendered anything, Rules and setup included | `1ed6e5e` |
| [10](https://www.testsprite.com/dashboard-v3/o/47417264-6ae1-5d5c-a8bc-37e828bd052e/projects/0aa88bf2-b030-4578-a6f3-3963a511e7be/execution/dffae7d7-cf56-4a94-b605-d8ec438c5d14) | `7c31972` | **32/32** | | Merged with no bypass |

Runs 6, 8 and 9 were our own mistake rather than a bug: we renamed that download twice (`c8ec413`, `7c31972`) while the case expected the other name.

---

## Architecture

```
pnpm dev
```

Starts two processes:

```
┌──────────────────────┐          ┌──────────────────────┐
│   Next.js Frontend   │  /api/*  │   Node.js Backend    │
│      :3000           │ ──────── │      :4000           │
│                      │  rewrite │                      │
│  Landing (/)         │          │  HTTP handlers       │
│  Desk (/desk)        │          │  Pipeline:           │
│  Content pack        │          │   YouTube → Director │
│  Style / Director    │          │   → edit → render    │
│  Skills              │          │                      │
└──────────────────────┘          └──────────────────────┘
                                          │
                                          ▼
                                  ┌──────────────────┐
                                  │  Claude API      │
                                  │  (optional)      │
                                  └──────────────────┘
                                  Memory in SQLite ◄── reviews, re-edits
```

```
Source ──► captions / transcript + probe + overview frames
              │
              ▼
        Director (Claude, structured outputs, vision)  ◄── style memory from prior reviews
        (rule-based planner if there is no key)
              │   moments · copy · a skill per clip · four drafts
              ▼
        per clip: audio analysis → word timings → segments → edit plan → EDL (one timeline JSON)
              │
              ▼
        ffmpeg render: jump cuts · reframe · zooms · burned captions + title · grade · sound mix
              │
              ▼
        checks (built-in, + video-kit when configured) → storyboard → Ready for review
```

---

## Getting started

### Prerequisites

- Node.js 22+
- pnpm

### Install

```bash
git clone https://github.com/bagusardin25/RepostAI.git
cd RepostAI
pnpm install
```

### Configure

Copy `.env.example` to `.env.local` at the project root:

```env
FRONTEND_PORT=3000
BACKEND_PORT=4000

# one of these (or both; DIRECTOR_PROVIDER picks)
MINDS_BUILDER_API_KEY=your_builder_key
ANTHROPIC_API_KEY=your_key_here
```

Get a key from the [Anthropic Console](https://console.anthropic.com/). Without a key the editor still runs the whole pipeline on the demo sample and on any video: moments are picked by rule and the default skill edits every clip, and the pack is labeled **Alternative processing**.

All settings (everything but the key is optional):

| Variable | Default | What it does |
|---|---|---|
| `DIRECTOR_PROVIDER` | `auto` | `claude`, `minds`, `rules`, or `auto` (Claude when its key is set, else Minds when its key is set, else rules). Edit plans use Claude whenever it is configured, else the skill's rules. |
| `MINDS_BUILDER_API_KEY` | unset | Turns the Minds Director on (Animoca Brands Minds Builder key). |
| `MINDS_MIND_ID` | first Mind on the account | Which Mind to talk to. |
| `MINDS_CONVERSATION_ALIAS` | `main` | The conversation every pack, review and chat message goes to. |
| `ANTHROPIC_API_KEY` (or `ANTHROPIC_AUTH_TOKEN`) | unset | Turns the Claude Director on. `CLAUDE_ENABLED=true` uses an `ant` profile when no key is in the environment. |
| `CLAUDE_MODEL` | `claude-opus-5-5` | Model for every Director task. |
| `CLAUDE_FALLBACKS` | `on` | Server-side refusal fallback; `off` turns it off. |
| `CLAUDE_MAX_PARALLEL` | `3` | Claude calls in flight at once. |
| `CLAUDE_TRANSCRIPT_MAX_CHARS` | `400000` | Longer transcripts are cut at a line, and the pack says so. |
| `CLAUDE_EFFORT_PLAN` / `_EDIT` / `_DISTILL` / `_FOLLOWUP` / `_CHAT` | `high` / `high` / `medium` / `low` / `medium` | Effort per task (the drafts use the plan's). |
| `CLAUDE_SANDBOX` | `on` | `off` stops preview-deployment packs from calling Claude. The demo sample reuses saved answers either way. |
| `DEFAULT_SKILL_ID` | `clean-default` | The skill used when none is chosen and Claude is off. |
| `SKILLS_DIR` | `<data>/skills` | Your own skills (a folder per skill). A skill with a built-in's id overrides it. |
| `SOUNDS_DIR` | `<data>/sounds` | Your licensed sound library (`sounds.json` in video-kit's format). |
| `VIDEO_KIT_DIR` | unset | Folder of the video-kit. When set, its `check` and `verify` run on every clip and its licensed sounds are available. |
| `RENDER_TMP_DIR` | `<data>/tmp` | Where renders and planning steps work; always emptied afterwards. |
| `STORYBOARD_APPROVAL` | `false` | `true` stops each pack after the edit plan, shows a storyboard per clip and waits for **Render final videos**. |
| `FFMPEG_PATH` | bundled ffmpeg | Use another ffmpeg (a path without `.exe` works on Windows). `/api/health` says when it was ignored. |
| `FFMPEG_THREADS`, `FFMPEG_MAX_PARALLEL` | `2`, `2` | Threads per ffmpeg run and runs at once. |
| `DATA_DIR`, `DATABASE_URL`, ports, origins | as before | Unchanged. |

The editor needs an ffmpeg with the `ass` (libass) filter. The bundled `ffmpeg-static` has it; in Docker the image installs Debian's ffmpeg plus `fonts-liberation2` and `fonts-dejavu-core` so captions have fonts.

### Run

```bash
pnpm dev
```

| URL | What |
|---|---|
| [http://localhost:3000](http://localhost:3000) | Landing |
| [http://localhost:3000/desk](http://localhost:3000/desk) | Start a content pack |
| [http://localhost:3000/jobs/…](http://localhost:3000/desk) | Review and copy |
| [http://localhost:3000/voice](http://localhost:3000/voice) | Style (keep / stop) |
| [http://localhost:3000/director](http://localhost:3000/director) | Director status, memory, conversation |
| [http://localhost:3000/skills](http://localhost:3000/skills) | Edit styles |
| [http://localhost:3000/jobs/compare](http://localhost:3000/jobs/compare) | Compare two packs |

YouTube jobs need **captions**. Upload-only has no speech-to-text, so after you drop a file the desk asks for that video's captioned YouTube link.

### Demo sample

On the desk, click **Run the sample**. It runs one built-in demo source: *Stop posting the same YouTube video everywhere*. It skips YouTube download, uses the built-in transcript, and writes local 9:16 files.

### Other commands

| Command | Description |
|---|---|
| `pnpm test` | Backend unit tests (`node:test`) and frontend helper tests (`tsx`) |
| `pnpm lint` | TypeScript check |
| `pnpm build` | Production build |
| `pnpm start` | Production frontend |

---

## Pages

### Landing (`/`)

One source → 3 clips + 4 drafts. You stay the publisher.

### Desk (`/desk`)

YouTube link, an uploaded video plus its YouTube link (for the captions), or the demo sample. **Projects** lists packs, with To review, Running and Reviewed tabs. Channel watch sits in a collapsed **Watch a channel** row.

### Content pack (`/jobs/[id]`)

Sticky review bar (`ready / need review`, Review next, Approve all remaining, Copy pack) with keyboard review: **J** / **K** move, **A** approves, **R** rejects, **C** copies the post. View presets: All platforms, Video-first, Copy-first (display only — all three clips are still produced). Each clip card has a phone-shaped 9:16 preview with the hook on screen for its first 3 seconds, a **Safe zones** overlay for the platform's own UI, the clip's transcript with **Copy transcript** and **Download .srt**, and an MP4 download. **Why these moments** says whether the Director or alternative processing picked them; the source transcript sits below.

Edited and approved clips are **Ready**. Needs-review clips are not copied without a warning.

### Compare (`/jobs/compare`)

Earlier pack left, later pack right. Hook / caption / window diffs.

### Style (`/voice`)

Keep doing / stop doing from desk reviews. History, score, and JSON export are behind details.

### Director (`/director`)

Status (configured, model, last error), the tenets, the style memory the Director wrote from your reviews (rules you can delete or add), the conversation, and the recent Claude calls with their token use.

### Skills (`/skills`)

The edit styles. Each skill is a folder: `SKILL.md` (when to use it, in plain words for Claude and for you) and `preset.json` (the machine-readable edit: cut pacing, reframing, zooms, transitions, caption look and effect, title card, grade, sound). Built-ins live in `backend/skills/`; yours in `SKILLS_DIR`, and a skill with the same id replaces the built-in one.

---

## API

Backend on `:4000`. The frontend proxies `/api/*`.

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/health` | db, ffmpeg (version, filters, missing), Claude, video-kit, skills. Never calls the Claude API. |
| `GET` | `/api/jobs` | List packs with clip counts |
| `POST` | `/api/jobs` | Create (JSON or multipart with video); optional `skillId` fixes the edit style |
| `GET` | `/api/jobs/:id` | Detail, clips (skill, edit summary, checks, assets), drafts, lineage |
| `GET` | `/api/jobs/compare?a=&b=` | Side-by-side |
| `POST` | `/api/jobs/:id` | Retry a failed pack (resumes: only unfinished clips are redone) |
| `POST` | `/api/jobs/:id/render` | Approve the storyboards and render (`STORYBOARD_APPROVAL=true`) |
| `POST` | `/api/clips/:id/review` | `{ action, caption?, hook?, note? }` |
| `POST` | `/api/clips/:id/re-edit` | `{ skillId?, tweaks?, hook?, instructions?, replan? }` → a new render revision |
| `GET` | `/api/clips/:id/edl` | The timeline the clip was rendered from, and its summary |
| `GET` / `POST` / `DELETE` | `/api/skills`, `/api/skills/:id` | List, read, save and delete skills |
| `GET` | `/api/sounds` | Sounds an edit may use, with licences |
| `GET` | `/api/director` | Director status, tenets, memory, 24 h usage |
| `GET` | `/api/director/history`, `/memory`, `/calls` | Conversation, style memory with versions, recent Claude calls |
| `POST` | `/api/director/messages` | `{ text }` → `202`; the reply appears in the history |
| `POST` / `DELETE` | `/api/director/rules`, `/api/director/rules/:id` | Add or remove a style rule |
| `GET` | `/api/voice` | Style memory + review history |
| `GET` | `/api/watch` | Channel watch config |
| `GET` | `/api/media/:kind/:file` | Source / clip files: `.mp4` (supports Range), `.srt`, `.ass`, `.jpg`, `.json`, `.md` |

### Create a pack

```bash
curl -X POST http://localhost:4000/api/jobs \
  -H "Content-Type: application/json" \
  -d '{"youtubeUrl": "https://www.youtube.com/watch?v=..."}'

curl -X POST http://localhost:4000/api/jobs \
  -H "Content-Type: application/json" \
  -d '{"fixture": true}'
```

`202` with `{ job }`. Work continues in the background.

Status: `queued → fetching_source → analyzing → editing → rendering → checking → ready | failed` (plus `storyboard_review` when `STORYBOARD_APPROVAL=true`; `clipping` only appears on packs made by the earlier version).

### What a clip is made of

Each ready clip has, in `data/clips/` (served by `/api/media/clips/<file>`): `<clipId>.v<rev>.mp4`, `.srt` (output-time captions), `.ass` (the animated captions), `.storyboard.jpg` (one tile per segment), `.checks.json`, and `.credits.md` when a licensed sound was used. A re-edit writes the next revision and deletes the old one after the new one exists. The timeline (`GET /api/clips/:id/edl`) is the single source all of them are made from; the built-in checks (size, fps, length, frame count, black frames, freezes, silences, loudness, true peak, caption fit) and, when `VIDEO_KIT_DIR` is set, the video-kit's `check` and `verify` run on every render.

### Review a clip

```bash
curl -X POST http://localhost:4000/api/clips/{id}/review \
  -H "Content-Type: application/json" \
  -d '{"action": "edit", "caption": "New caption", "hook": "New hook", "note": "shorter please"}'
```

Actions: `approve`, `reject`, `edit`. Each review is stored; when every clip of a pack has been reviewed, the Director distills them into its style memory for the next pack.

### Re-edit a clip

```bash
curl -X POST http://localhost:4000/api/clips/{id}/re-edit \
  -H "Content-Type: application/json" \
  -d '{"skillId": "hype-reel", "hook": "Stop copy-pasting", "instructions": "punchier"}'
```

`202 { clip }` with `renderStatus: "rendering"`; the previous revision stays playable until the new one exists. `instructions` need a Claude key; the other fields do not. A re-edit sends the clip back to review.

### Live check of the Claude calls

```bash
ANTHROPIC_API_KEY=... node backend/scripts/live-claude-smoke.mjs --live
```

Makes four real calls (pack plan, drafts, edit plan, follow-up) with three frames of the demo video in a throw-away data folder, validates every reply against its JSON Schema and prints a table of model, stop reason, tokens (including cache reads and writes) and time. `--dry` builds the requests without a network call; without `--live` it refuses to run because it spends credit. The key is never printed or stored.

---

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | Next.js 15 (App Router), TypeScript, Tailwind CSS v4 |
| Backend | Node.js (`http.createServer`), JavaScript |
| Director | [Claude](https://www.anthropic.com/claude) via `@anthropic-ai/sdk` (structured outputs, vision, prompt caching), local memory in SQLite |
| Database | SQLite via `@libsql/client` (file locally, Railway volume in production) |
| Video | ffmpeg (`ffmpeg-static`, or yours): filter graph + libass for 9:16 edits, captions, grades and sound |
| YouTube | `youtubei.js` (meta, captions, download) |
| Package manager | pnpm |

---

## Repository

```
RepostAI/
├── backend/               # API (:4000)
│   ├── server.js
│   ├── http/              # Route handlers
│   ├── pipeline/          # YouTube, claude/ (Director), skills/ (registry), edit/ (EDL, render, checks), process, re-edit
│   ├── skills/            # Built-in edit styles: a folder per skill (SKILL.md + preset.json)
│   ├── schemas/           # JSON Schemas: skill preset, EDL, checks, Claude outputs
│   ├── db/                # SQLite
│   └── lib/
├── frontend/              # UI (:3000)
│   ├── app/               # /, /desk, /jobs/[id], /jobs/compare, /voice, /director, /skills
│   ├── components/
│   ├── lib/               # API client, content-pack copy helpers
│   └── styles/
├── docs/screenshots/      # Product shots in this README
├── data/                  # Runtime (gitignored)
├── .env.example
├── package.json
└── LICENSE
```

---

## Platform limits

| Platform | Max duration | Aspect | Caption |
|---|---|---|---|
| TikTok | 60s | 9:16 | 2200 chars |
| Instagram | 90s | 9:16 | 2200 chars |
| X | 140s | 9:16 | 280 chars |

---

## Production deploy (Vercel + Railway)

Frontend on **Vercel**. Backend (ffmpeg, YouTube, SQLite, MP4s) on **Railway**. That split is required: Vercel is serverless and cannot run the cutter.

### Do we need PostgreSQL?

**No.** Keep SQLite. This API is one process that writes local MP4s; Postgres would not store those files and would not let you run multiple replicas anyway. Production needs a **Railway volume** at `/data` so `repostai.db`, sources, and clips survive deploys.

Do not set `DATABASE_URL` to a Postgres URL — the client is `@libsql/client`.

### 1. Railway (API)

1. Create a project and deploy this repo (Dockerfile + `railway.toml`).
2. Attach a **volume** mounted at `/data`.
3. Generate a public domain.
4. Set variables:

```env
FRONTEND_ORIGIN=https://your-app.vercel.app
ANTHROPIC_API_KEY=...
```

`PORT` and `RAILWAY_VOLUME_MOUNT_PATH` are injected. Keep **one replica**.

Health check: `GET /api/health`.

### 2. Vercel (UI)

Import the GitHub repo.

| Setting | Value |
|---|---|
| Framework | Next.js |
| Install | `pnpm install` |
| Build | `pnpm build` (`next build frontend`) |
| Root Directory | repository root (leave default) |

Environment variables (use the Railway domain from step 1):

```env
NEXT_PUBLIC_BACKEND_ORIGIN=https://your-api.up.railway.app
BACKEND_ORIGIN=https://your-api.up.railway.app
```

JSON and uploads go to Railway (avoids Vercel body limits). Relative `/api/media/...` URLs still rewrite through Vercel for same-origin playback.

After the Vercel URL exists, set `FRONTEND_ORIGIN` on Railway to that URL and redeploy the API if needed.

### 3. Order

Railway first (domain) → Vercel env + deploy → put the Vercel origin on Railway CORS → confirm `/api/health` from the live UI.

## License

[MIT](LICENSE)

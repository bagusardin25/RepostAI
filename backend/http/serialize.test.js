import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { handEdl } from "../pipeline/edit/testkit.js";
import { publicChecks, publicClip, publicJob } from "./serialize.js";

const base = {
  id: "c1",
  jobId: "j1",
  platform: "tiktok",
  startSec: 8,
  endSec: 26,
  durationSec: 18,
  aspectRatio: "9:16",
  reason: "r",
  hook: "h",
  caption: "c",
  hashtags: [],
  videoPath: "/data/clips/c1.v2.mp4",
  status: "needs_review",
  editedCaption: null,
  editedHook: null,
  reviewNote: null,
  skillId: "hype-reel",
  skillVersion: "1.0.0",
  skillReason: "loud",
  titleCard: "Card",
  planner: "claude",
  renderRev: 2,
  renderStatus: "ready",
  renderError: null,
  createdAt: 1,
  reviewedAt: null,
};

const report = {
  schemaVersion: 1,
  clipId: "c1",
  rev: 2,
  ranAt: 1,
  status: "warn",
  renderMode: "safe",
  checks: [
    { id: "verify.size", status: "pass", value: "1080x1920", threshold: "1080x1920", message: "Size 1080x1920" },
    { id: "render.mode", status: "warn", value: "safe", threshold: "full", message: "Rendered in safe mode" },
  ],
  videoKit: null,
};

describe("publicClip for an edited clip", () => {
  const edl = handEdl();
  const clip = publicClip(
    {
      ...base,
      edl,
      checks: report,
      assets: { srt: "c1.v2.srt", ass: "c1.v2.ass", storyboard: "c1.v2.storyboard.jpg", checks: "c1.v2.checks.json", credits: null, storyboardTiles: [{ t: 0.5, segment: "s1" }] },
    },
    { skillNames: new Map([["hype-reel", "Hype reel"]]) },
  );

  it("names the skill and the planner and points at the rendered revision", () => {
    assert.equal(clip.skillId, "hype-reel");
    assert.equal(clip.skillName, "Hype reel");
    assert.equal(clip.skillReason, "loud");
    assert.equal(clip.planner, "claude");
    assert.equal(clip.renderRev, 2);
    assert.equal(clip.renderStatus, "ready");
    assert.equal(clip.videoUrl, "/api/media/clips/c1.v2.mp4");
    assert.equal(clip.titleCard, "Card");
  });

  it("summarizes the edit instead of sending the whole timeline", () => {
    assert.equal("edl" in clip, false);
    assert.equal(clip.edit.durationSec, edl.durationSec);
    assert.equal(typeof clip.edit.cuts, "number");
    assert.equal(clip.hookBurned, edl.hook.enabled === true);
  });

  it("gives the checks as status, render mode and plain items", () => {
    assert.deepEqual(clip.checks, {
      status: "warn",
      renderMode: "safe",
      items: [
        { id: "verify.size", status: "pass", message: "Size 1080x1920" },
        { id: "render.mode", status: "warn", message: "Rendered in safe mode" },
      ],
    });
  });

  it("links every deliverable that exists and the timeline route", () => {
    assert.deepEqual(clip.assets, {
      srtUrl: "/api/media/clips/c1.v2.srt",
      assUrl: "/api/media/clips/c1.v2.ass",
      storyboardUrl: "/api/media/clips/c1.v2.storyboard.jpg",
      checksUrl: "/api/media/clips/c1.v2.checks.json",
      creditsUrl: null,
      edlUrl: "/api/clips/c1/edl",
    });
    assert.deepEqual(clip.storyboardTiles, [{ t: 0.5, segment: "s1" }]);
  });

  it("gives the caption lines in output time for the content pack", () => {
    assert.ok(Array.isArray(clip.transcriptCues) && clip.transcriptCues.length > 0);
    assert.deepEqual(Object.keys(clip.transcriptCues[0]).sort(), ["end", "start", "text"]);
  });

  it("uses the skill id as the name when the skill is gone, and nothing without a skill", () => {
    assert.equal(publicClip({ ...base, edl: null, checks: null, assets: {} }, { skillNames: new Map() }).skillName, "hype-reel");
    assert.equal(publicClip({ ...base, skillId: null, edl: null, checks: null, assets: {} }).skillName, null);
  });
});

describe("publicChecks", () => {
  it("is null without a report", () => {
    assert.equal(publicChecks(null), null);
    assert.equal(publicChecks({}), null);
  });
});

describe("publicJob", () => {
  it("keeps the stored plan and probe out of the browser's copy and keeps the new fields", () => {
    const job = publicJob({
      id: "j1",
      sourceVideoPath: "/data/sources/j1.mp4",
      transcript: "t",
      plan: { clips: [] },
      sourceMeta: { width: 1 },
      artifacts: null,
      skillId: "hype-reel",
      analyzerNote: "note",
      sourceKind: "talking_head",
      storyboardApproval: true,
    });
    assert.equal("plan" in job, false);
    assert.equal("sourceMeta" in job, false);
    assert.equal(job.skillId, "hype-reel");
    assert.equal(job.analyzerNote, "note");
    assert.equal(job.sourceKind, "talking_head");
    assert.equal(job.storyboardApproval, true);
    assert.equal(job.sourceVideoUrl, "/api/media/sources/j1.mp4");
  });
});

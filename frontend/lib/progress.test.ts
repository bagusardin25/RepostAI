import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { JobProgress } from "./api";
import {
  ACTIVE_STATUSES,
  PROCESS_STAGES,
  PROGRESS_SPANS,
  isActiveStatus,
  snapshotFrom,
  stageIndex,
  stepDetail,
  stepHeadline,
  targetProgress,
} from "./progress";

const NOW = 1_800_000_000_000;

function snap(status: string, progress: JobProgress | null = null) {
  return snapshotFrom(status, progress, undefined, NOW);
}

describe("progress spans (spec A.3)", () => {
  it("match the spec numbers", () => {
    assert.deepEqual(PROGRESS_SPANS.queued, [0, 0.04]);
    assert.deepEqual(PROGRESS_SPANS.fetching_source, [0.04, 0.22]);
    assert.deepEqual(PROGRESS_SPANS.analyzing, [0.22, 0.4]);
    assert.deepEqual(PROGRESS_SPANS.editing, [0.4, 0.52]);
    assert.deepEqual(PROGRESS_SPANS.storyboard_review, [0.52, 0.52]);
    assert.deepEqual(PROGRESS_SPANS.rendering, [0.52, 0.92]);
    assert.deepEqual(PROGRESS_SPANS.checking, [0.92, 0.99]);
    assert.deepEqual(PROGRESS_SPANS.ready, [1, 1]);
  });

  it("follow each other without gaps in pipeline order", () => {
    const order = ["queued", "fetching_source", "analyzing", "editing", "storyboard_review", "rendering", "checking"];
    for (let i = 1; i < order.length; i += 1) {
      assert.equal(PROGRESS_SPANS[order[i]][0], PROGRESS_SPANS[order[i - 1]][1], `${order[i - 1]} -> ${order[i]}`);
    }
  });
});

describe("targetProgress", () => {
  it("stays inside the span of the current stage", () => {
    for (const status of ["queued", "fetching_source", "analyzing", "editing", "rendering", "checking"]) {
      const [lo, hi] = PROGRESS_SPANS[status];
      const early = targetProgress(snap(status, { stage: status, stageStartedAt: NOW }), NOW);
      const late = targetProgress(snap(status, { stage: status, stageStartedAt: NOW - 3_600_000 }), NOW);
      assert.ok(early >= lo && early <= hi, `${status} early ${early}`);
      assert.ok(late >= lo && late <= hi, `${status} late ${late}`);
      assert.ok(late >= early, `${status} moves forward over time`);
    }
  });

  it("is 1 when ready and 0 for an unknown status", () => {
    assert.equal(targetProgress(snap("ready"), NOW), 1);
    assert.equal(targetProgress(snap("failed"), NOW), 0);
  });

  it("holds still while waiting for storyboard approval", () => {
    assert.equal(targetProgress(snap("storyboard_review", { stage: "storyboard_review" }), NOW), 0.52);
  });

  it("moves through rendering as clips finish", () => {
    const at = (done: number) =>
      targetProgress(snap("rendering", { stage: "rendering", stageStartedAt: NOW, done, total: 3 }), NOW);
    assert.ok(at(1) > at(0));
    assert.ok(at(2) > at(1));
    assert.equal(at(3), PROGRESS_SPANS.rendering[1]);
  });

  it("never runs past the rendering span when the backend over-counts", () => {
    const value = targetProgress(snap("rendering", { stage: "rendering", stageStartedAt: NOW, done: 5, total: 3 }), NOW);
    assert.equal(value, PROGRESS_SPANS.rendering[1]);
  });

  it("ignores progress that belongs to another stage", () => {
    const stale = targetProgress(snap("rendering", { stage: "editing", done: 3, total: 3, stageStartedAt: NOW }), NOW);
    assert.ok(stale < PROGRESS_SPANS.rendering[1]);
  });
});

describe("stages and labels", () => {
  it("lists the six steps in order", () => {
    assert.deepEqual(
      PROCESS_STAGES.map((stage) => stage.label),
      ["Read source", "Choose moments", "Plan edits", "Render", "Check", "Review"],
    );
  });

  it("maps every job status to a step in pipeline order", () => {
    const order = ["queued", "fetching_source", "analyzing", "editing", "storyboard_review", "rendering", "checking", "ready"];
    const indexes = order.map(stageIndex);
    assert.deepEqual(indexes, [0, 0, 1, 2, 2, 3, 4, 5]);
    assert.equal(stageIndex("clipping"), 3);
    assert.equal(stageIndex("something-new"), 0);
  });

  it("says what happens in creator words", () => {
    assert.equal(stepHeadline("fetching_source", { stage: "fetching_source", step: "captions" }), "Reading source");
    assert.equal(stepHeadline("analyzing", { stage: "analyzing", step: "director" }), "Choosing moments");
    assert.equal(
      stepHeadline("editing", { stage: "editing", step: "edl", done: 1, total: 3 }),
      "Planning edits (clip 2 of 3)",
    );
    assert.equal(stepHeadline("editing", { stage: "editing", step: "audio" }), "Planning edits");
    assert.equal(stepHeadline("rendering", { stage: "rendering", done: 0, total: 3 }), "Rendering clip 1 of 3");
    assert.equal(stepHeadline("rendering", { stage: "rendering", done: 3, total: 3 }), "Rendering finished");
    assert.equal(stepHeadline("checking", { stage: "checking" }), "Checking");
    assert.equal(stepHeadline("storyboard_review", null), "Storyboards ready");
    assert.equal(stepHeadline("ready", null), "Ready to review");
  });

  it("caps the clip number at the total", () => {
    assert.equal(stepHeadline("editing", { stage: "editing", done: 3, total: 3 }), "Planning edits (clip 3 of 3)");
  });

  it("names the Director only on the Director step", () => {
    assert.match(stepDetail("analyzing", { stage: "analyzing", step: "director" }) ?? "", /Director/);
    assert.doesNotMatch(stepDetail("analyzing", { stage: "analyzing", step: "fallback_plan" }) ?? "", /Director/);
    assert.equal(stepDetail("analyzing", null), null);
  });

  it("treats storyboard review as waiting for the creator, not working", () => {
    assert.equal(isActiveStatus("storyboard_review"), false);
    for (const status of ["queued", "fetching_source", "analyzing", "editing", "rendering", "checking"]) {
      assert.ok(ACTIVE_STATUSES.has(status), status);
    }
    assert.equal(isActiveStatus("ready"), false);
    assert.equal(isActiveStatus(null), false);
  });
});

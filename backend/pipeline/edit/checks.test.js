import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { detectionGraph, evaluateDetection, parseDetection, planChecks, worstStatus } from "./checks.js";
import { allCaps, fixture, handEdl } from "./testkit.js";

const NONE = { black: [], freeze: [], loudness: { i: -14, lra: 5, truePeak: -3 }, silences: [], meanVolumeDb: -20, maxVolumeDb: -3 };
const evalWith = (over = {}, edl = handEdl(), opts = {}) => evaluateDetection(edl, { ...NONE, ...over }, opts);
const get = (items, id) => items.find((i) => i.id === id);

describe("detection pass parsing from captured ffmpeg output", () => {
  for (const build of ["6.1", "8.1"]) {
    it(`reads black, freeze, silence, volume and the loudness summary (${build})`, () => {
      const d = parseDetection(fixture(`detect-${build}.txt`));
      assert.equal(d.black.length, 1);
      assert.deepEqual(d.black[0], { start: 3, end: 4, duration: 1 });
      assert.equal(d.freeze.length, 1);
      assert.ok(Math.abs(d.freeze[0].start - 5.0667) < 0.001);
      assert.equal(d.freeze[0].duration, null);
      assert.equal(d.silences.length, 1);
      assert.ok(Math.abs(d.silences[0].start - 5.013) < 0.01 && Math.abs(d.silences[0].end - 7.019) < 0.01);
      assert.equal(d.meanVolumeDb, -32.8);
      assert.equal(d.maxVolumeDb, -27.6);
      assert.equal(d.loudness.i, -32.5);
      assert.equal(d.loudness.lra, 4.8);
      assert.equal(d.loudness.truePeak, -27.6);
    });
  }

  it("pairs freeze start, duration and end lines", () => {
    const d = parseDetection(
      "[freezedetect @ 0x1] lavfi.freezedetect.freeze_start: 2.5\n[freezedetect @ 0x1] lavfi.freezedetect.freeze_duration: 3.1\n[freezedetect @ 0x1] lavfi.freezedetect.freeze_end: 5.6\n",
    );
    assert.deepEqual(d.freeze, [{ start: 2.5, duration: 3.1, end: 5.6 }]);
  });

  it("reads -inf loudness of a silent file", () => {
    const d = parseDetection("[Parsed_ebur128_0 @ 0x1] Summary:\n\n  Integrated loudness:\n    I:         -inf LUFS\n  True peak:\n    Peak:      -inf dBFS\n");
    assert.equal(d.loudness.i, -Infinity);
    assert.equal(d.loudness.truePeak, -Infinity);
  });

  it("returns empty findings for empty output", () => {
    const d = parseDetection("");
    assert.deepEqual([d.black, d.freeze, d.silences], [[], [], []]);
    assert.equal(d.loudness.i, null);
  });
});

describe("detection graph", () => {
  it("is the graph of the spec when every filter exists", () => {
    const g = detectionGraph(allCaps());
    assert.equal(
      g.graph,
      "[0:v]blackdetect=d=0.25:pix_th=0.10:pic_th=0.98,freezedetect=n=-60dB:d=2[vo];[0:a]asplit=3[x][y][z];" +
        "[x]ebur128=peak=true:framelog=quiet[ao1];[y]silencedetect=n=-45dB:d=1.5[ao2];[z]volumedetect[ao3]",
    );
    assert.deepEqual(g.maps, ["[vo]", "[ao1]", "[ao2]", "[ao3]"]);
    assert.deepEqual(g.skipped, []);
  });

  it("leaves out detectors whose filters are missing and lists them as skipped", () => {
    const g = detectionGraph(allCaps({ off: ["freezedetect", "ebur128"] }));
    assert.ok(g.graph.startsWith("[0:v]blackdetect=d=0.25:pix_th=0.10:pic_th=0.98[vo];"));
    assert.ok(!g.graph.includes("ebur128"));
    assert.deepEqual(g.maps, ["[vo]", "[ao2]", "[ao3]"]);
    assert.deepEqual(g.skipped.sort(), ["ebur128", "freezedetect"]);
  });
});

describe("black frame check", () => {
  it("passes with none, warns under one second, fails at one second or over 10 % of the clip", () => {
    assert.equal(get(evalWith(), "video.black").status, "pass");
    assert.equal(get(evalWith({ black: [{ start: 2.6, end: 2.9, duration: 0.3 }] }), "video.black").status, "warn");
    assert.equal(get(evalWith({ black: [{ start: 2.6, end: 3.6, duration: 1.0 }] }), "video.black").status, "fail");
    assert.equal(get(evalWith({ black: [{ start: 2.6, end: 3.4, duration: 0.8 }] }), "video.black").status, "fail");
  });

  it("ignores black that overlaps a fade transition or an intro or outro fade", () => {
    const edl = handEdl({ intro: { type: "fade", durationSec: 0.5 }, outro: { type: "fade", durationSec: 0.4 } });
    const ranges = [
      { start: 4.9, end: 5.1, duration: 0.2 + 0.1 },
      { start: 0, end: 0.45, duration: 0.45 },
      { start: 6.7, end: 7, duration: 0.3 },
    ];
    assert.equal(get(evalWith({ black: ranges }, edl), "video.black").status, "pass");
  });

  it("does not ignore black next to a flash (white) transition", () => {
    const edl = handEdl({ transitions: [{ afterSegment: "s2", at: 5, type: "flash", durationSec: 0.2 }] });
    assert.equal(get(evalWith({ black: [{ start: 4.9, end: 5.1, duration: 0.3 }] }, edl), "video.black").status, "warn");
  });
});

describe("freeze check", () => {
  it("passes with none and warns on frozen picture", () => {
    assert.equal(get(evalWith(), "video.freeze").status, "pass");
    assert.equal(get(evalWith({ freeze: [{ start: 1, duration: 2.5, end: 3.5 }] }), "video.freeze").status, "warn");
  });

  it("fails when half the clip or more is frozen", () => {
    assert.equal(get(evalWith({ freeze: [{ start: 1, duration: 3.6, end: 4.6 }] }), "video.freeze").status, "fail");
  });

  it("a freeze with no end line runs to the end of the clip", () => {
    const item = get(evalWith({ freeze: [{ start: 2, duration: null, end: null }] }), "video.freeze");
    assert.equal(item.status, "fail");
    assert.equal(item.value, 5);
  });

  it("is fine for a slide or screen in fit-blur mode", () => {
    const edl = handEdl({ reframe: { mode: "fit-blur", blurSigma: 36 } });
    const item = get(evalWith({ freeze: [{ start: 1, duration: 2.5, end: 3.5 }] }, edl), "video.freeze");
    assert.equal(item.status, "pass");
    assert.match(item.message, /normal for a slide/);
  });
});

describe("audio checks", () => {
  it("silence: warns about long silences only when jump cuts are on", () => {
    const silent = { silences: [{ start: 2, end: 4 }] };
    assert.equal(get(evalWith(silent), "audio.silence").status, "warn");
    assert.equal(get(evalWith(silent, handEdl(), { jumpCuts: false }), "audio.silence").status, "pass");
  });

  it("silence: fails when the mean volume is under -60 dB although the source had sound", () => {
    assert.equal(get(evalWith({ meanVolumeDb: -70 }), "audio.silence").status, "fail");
  });

  it("loudness: pass within 1 LU, warn within 2, fail beyond", () => {
    const status = (i) => get(evalWith({ loudness: { i, lra: 5, truePeak: -3 } }), "audio.loudness").status;
    assert.equal(status(-14.9), "pass");
    assert.equal(status(-13.1), "pass");
    assert.equal(status(-15.5), "warn");
    assert.equal(status(-12.2), "warn");
    assert.equal(status(-17), "fail");
    assert.equal(status(-Infinity), "fail");
  });

  it("loudness: the message names the measurement and the target", () => {
    assert.equal(get(evalWith({ loudness: { i: -14.2, lra: 5, truePeak: -3 } }), "audio.loudness").message, "Loudness -14.2 LUFS (target -14)");
  });

  it("true peak: pass up to the target plus 0.5 dB, warn up to 0 dBTP, fail above", () => {
    const status = (truePeak) => get(evalWith({ loudness: { i: -14, lra: 5, truePeak } }), "audio.true_peak").status;
    assert.equal(status(-1.4), "pass");
    assert.equal(status(-0.5), "pass");
    assert.equal(status(-0.4), "warn");
    assert.equal(status(0), "warn");
    assert.equal(status(0.4), "fail");
  });

  it("clipping: warns above -0.3 dB", () => {
    assert.equal(get(evalWith({ maxVolumeDb: -0.3 }), "audio.clipping").status, "pass");
    assert.equal(get(evalWith({ maxVolumeDb: -0.1 }), "audio.clipping").status, "warn");
  });

  it("every audio check is skipped for a source with no sound", () => {
    const items = evalWith({}, handEdl(), { sourceHadAudio: false });
    for (const id of ["audio.silence", "audio.loudness", "audio.true_peak", "audio.clipping"]) assert.equal(get(items, id).status, "skipped");
  });

  it("detectors that were not available are skipped, not failed", () => {
    const items = evalWith({}, handEdl(), { skipped: ["blackdetect", "freezedetect", "ebur128"] });
    assert.equal(get(items, "video.black").status, "skipped");
    assert.equal(get(items, "video.freeze").status, "skipped");
    assert.equal(get(items, "audio.loudness").status, "skipped");
    assert.equal(get(items, "audio.true_peak").status, "skipped");
  });
});

describe("plan checks", () => {
  it("plan.edl: pass, warn with the first three notes, fail with the error", () => {
    const edl = handEdl();
    assert.equal(planChecks(edl, { notes: [], errors: [] }).find((i) => i.id === "plan.edl").status, "pass");
    const warn = planChecks(edl, { notes: ["a", "b", "c", "d"], errors: [] }).find((i) => i.id === "plan.edl");
    assert.equal(warn.status, "warn");
    assert.equal(warn.message, "4 adjustments: a; b; c");
    const fail = planChecks(edl, { notes: [], errors: ["Empty edit"] }).find((i) => i.id === "plan.edl");
    assert.deepEqual([fail.status, fail.message], ["fail", "Empty edit"]);
  });

  it("plan.duration: pass inside the limits, warn under the minimum or over the platform maximum", () => {
    const at = (durationSec, platform = "tiktok") => planChecks(handEdl({ durationSec, platform })).find((i) => i.id === "plan.duration").status;
    assert.equal(at(20), "pass");
    assert.equal(at(5), "warn");
    assert.equal(at(70), "warn");
    assert.equal(at(70, "instagram"), "pass");
  });

  it("plan.safe_area: pass for subtitles that fit, warn for one that cannot", () => {
    assert.equal(planChecks(handEdl()).find((i) => i.id === "plan.safe_area").status, "pass");
    const edl = handEdl();
    edl.subtitles.cues[0].lines = ["THISISAVERYLONGWORDTHATCANNOTBESPLITANYWHEREATALLXX"];
    assert.equal(planChecks(edl).find((i) => i.id === "plan.safe_area").status, "warn");
    const off = handEdl();
    off.subtitles.enabled = false;
    assert.equal(planChecks(off).find((i) => i.id === "plan.safe_area").status, "skipped");
  });

  it("plan.hook_fit: pass, warn when it does not fit, skipped without a hook", () => {
    assert.equal(planChecks(handEdl()).find((i) => i.id === "plan.hook_fit").status, "pass");
    const long = handEdl();
    long.hook.lines = ["SUPERCALIFRAGILISTICEXPIALIDOCIOUSSUPERCALI"];
    assert.equal(planChecks(long).find((i) => i.id === "plan.hook_fit").status, "warn");
    const off = handEdl();
    off.hook.enabled = false;
    assert.equal(planChecks(off).find((i) => i.id === "plan.hook_fit").status, "skipped");
  });
});

describe("overall status", () => {
  it("is the worst status and skipped counts as pass", () => {
    assert.equal(worstStatus([{ status: "pass" }, { status: "skipped" }]), "pass");
    assert.equal(worstStatus([{ status: "pass" }, { status: "warn" }, { status: "skipped" }]), "warn");
    assert.equal(worstStatus([{ status: "warn" }, { status: "fail" }]), "fail");
    assert.equal(worstStatus([]), "pass");
  });
});

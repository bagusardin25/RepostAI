import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { GRADE_PRESETS, gradeFilters } from "./grade.js";
import { allCaps } from "./testkit.js";

const grade = (over = {}) => ({ preset: "neutral", lut: null, vignette: 0, grain: 0, sharpen: 0, ...over });
const lut = (strength = 1) => ({ skillId: "cinematic-story", file: "assets/teal-orange.cube", path: "/x/teal-orange.cube", strength });

describe("grade presets (exact filter strings)", () => {
  const caps = allCaps();
  const expected = {
    neutral: [],
    clean: ["eq=contrast=1.04:saturation=1.05"],
    punchy: ["eq=contrast=1.12:saturation=1.22:brightness=0.01", "curves=preset=medium_contrast"],
    warm: ["colortemperature=temperature=5600", "eq=contrast=1.04:saturation=1.08"],
    cool: ["colortemperature=temperature=7600", "eq=contrast=1.05:saturation=0.98"],
    cinematic: [
      "colorbalance=rs=-0.06:gs=-0.02:bs=0.08:rh=0.08:gh=0.02:bh=-0.06",
      "eq=contrast=1.10:saturation=0.92:gamma=0.97",
      "curves=preset=medium_contrast",
    ],
    vivid: ["eq=contrast=1.08:saturation=1.35:brightness=0.01"],
    mono: ["hue=s=0", "eq=contrast=1.15"],
    vintage: ["curves=preset=vintage", "eq=saturation=0.9:contrast=1.03"],
  };
  for (const [preset, chain] of Object.entries(expected)) {
    it(`${preset}`, () => {
      assert.deepEqual(gradeFilters(grade({ preset }), caps), { chain, notes: [] });
    });
  }

  it("covers every preset in the schema enum", () => {
    assert.deepEqual(Object.keys(GRADE_PRESETS).sort(), Object.keys(expected).sort());
  });
});

describe("LUT, vignette, grain and sharpen", () => {
  const caps = allCaps();

  it("applies a full-strength LUT with tetrahedral interpolation", () => {
    assert.deepEqual(gradeFilters(grade({ lut: lut(1) }), caps, { lutFile: "look.cube" }).chain, ["lut3d=file=look.cube:interp=tetrahedral"]);
  });

  it("blends a weaker LUT with a split, with labels made unique by uid", () => {
    assert.deepEqual(gradeFilters(grade({ lut: lut(0.6) }), caps, { lutFile: "look.cube" }).chain, [
      "split=2[gA][gB];[gB]lut3d=file=look.cube:interp=tetrahedral[gL];[gA][gL]blend=all_mode=normal:all_opacity=0.6",
    ]);
    assert.ok(gradeFilters(grade({ lut: lut(0.5) }), caps, { lutFile: "look.cube", uid: "2" }).chain[0].startsWith("split=2[gA2][gB2];[gB2]"));
  });

  it("skips a LUT of strength 0 and one whose file is not available", () => {
    assert.deepEqual(gradeFilters(grade({ lut: lut(0) }), caps, { lutFile: "look.cube" }).chain, []);
    const r = gradeFilters(grade({ lut: lut(1) }), caps, { lutFile: null });
    assert.deepEqual(r.chain, []);
    assert.equal(r.notes.length, 1);
  });

  it("writes vignette, grain and sharpen after the grade in that order", () => {
    const r = gradeFilters(grade({ preset: "clean", vignette: 0.45, grain: 6, sharpen: 0.3 }), caps);
    assert.deepEqual(r.chain, [
      "eq=contrast=1.04:saturation=1.05",
      "vignette=angle=0.405",
      "noise=alls=6:allf=t",
      "unsharp=lx=5:ly=5:la=0.3:cx=5:cy=5:ca=0",
    ]);
  });

  it("leaves out vignette under 0.05, grain under 1 and sharpen under 0.05", () => {
    assert.deepEqual(gradeFilters(grade({ vignette: 0.04, grain: 0.9, sharpen: 0.04 }), caps).chain, []);
  });

  it("rounds grain to a whole number", () => {
    assert.deepEqual(gradeFilters(grade({ grain: 2.6 }), caps).chain, ["noise=alls=3:allf=t"]);
  });
});

describe("degradation when a filter is missing", () => {
  it("drops only the missing filter of a preset and says so", () => {
    const r = gradeFilters(grade({ preset: "punchy" }), allCaps({ off: ["curves"] }));
    assert.deepEqual(r.chain, ["eq=contrast=1.12:saturation=1.22:brightness=0.01"]);
    assert.match(r.notes[0], /"curves" filter is missing/);
  });

  it("skips the LUT without lut3d, and a blended LUT without blend", () => {
    assert.deepEqual(gradeFilters(grade({ lut: lut(1) }), allCaps({ off: ["lut3d"] }), { lutFile: "look.cube" }).chain, []);
    const r = gradeFilters(grade({ lut: lut(0.5) }), allCaps({ off: ["blend"] }), { lutFile: "look.cube" });
    assert.deepEqual(r.chain, []);
    assert.match(r.notes[0], /blend filter is missing/);
  });

  it("skips vignette, grain and sharpen when their filters are missing", () => {
    const r = gradeFilters(grade({ vignette: 0.5, grain: 5, sharpen: 0.5 }), allCaps({ off: ["vignette", "noise", "unsharp"] }));
    assert.deepEqual(r.chain, []);
    assert.equal(r.notes.length, 3);
  });
});

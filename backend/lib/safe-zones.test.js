import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { hookMarginV, SAFE_AREAS, subtitleMargins } from "./safe-zones.js";

/** Reads COVERED_AREAS out of the frontend file so a change there fails this test (drift guard). */
function parseFrontend() {
  const text = fs.readFileSync(new URL("../../frontend/lib/safe-zones.ts", import.meta.url), "utf8");
  const block = text.slice(text.indexOf("COVERED_AREAS"));
  const result = {};
  for (const platform of ["tiktok", "instagram", "x"]) {
    const start = block.indexOf(`${platform}: [`);
    const end = block.indexOf("],", start);
    const areas = [];
    for (const m of block.slice(start, end).matchAll(/label: "([^"]+)", x: ([\d.]+), y: ([\d.]+), w: ([\d.]+), h: ([\d.]+)/g)) {
      areas.push({ label: m[1], x: Number(m[2]), y: Number(m[3]), w: Number(m[4]), h: Number(m[5]) });
    }
    result[platform] = areas;
  }
  return result;
}

describe("safe zones", () => {
  it("matches the frontend COVERED_AREAS exactly", () => {
    assert.deepEqual(SAFE_AREAS, parseFrontend());
  });

  it("puts lower-third subtitles above each app's caption area", () => {
    assert.equal(subtitleMargins("tiktok").marginV, 442);
    assert.equal(subtitleMargins("instagram").marginV, 538);
    assert.equal(subtitleMargins("x").marginV, 346);
    assert.equal(subtitleMargins("tiktok").alignment, 2);
  });

  it("keeps clear of the side buttons: 160 px, and 90 on X", () => {
    assert.equal(subtitleMargins("tiktok").marginL, 160);
    assert.equal(subtitleMargins("instagram").marginR, 160);
    assert.equal(subtitleMargins("x").marginL, 90);
  });

  it("centres with alignment 5 and ignores the vertical margin", () => {
    assert.deepEqual(subtitleMargins("tiktok", "center"), { alignment: 5, marginL: 160, marginR: 160, marginV: 0 });
  });

  it("places the hook just below each app's top bar", () => {
    assert.equal(hookMarginV("tiktok"), 211);
    assert.equal(hookMarginV("instagram"), 288);
    assert.equal(hookMarginV("x"), 173);
  });

  it("falls back to TikTok numbers for an unknown platform", () => {
    assert.equal(hookMarginV("mastodon"), 211);
    assert.equal(subtitleMargins("mastodon").marginV, 442);
  });
});

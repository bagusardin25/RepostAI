import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { parseCube } from "../pipeline/skills/validate.js";
import { buildTealOrangeCube, DEFAULT_OUT, LUT_SIZE, tealOrange, writeLuts } from "./make-luts.mjs";

const scriptPath = fileURLToPath(new URL("./make-luts.mjs", import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-luts-"));
after(() => {
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    // ignore
  }
});

// Independent copy of the spec formula (C.6), written differently on purpose.
function expected(r, g, b) {
  const L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const ws = (1 - L) * (1 - L);
  const wh = L * L;
  const s = (x) => {
    const c = Math.max(0, Math.min(1, x));
    return 0.75 * c + 0.25 * c * c * (3 - 2 * c);
  };
  return [s(r + 0.06 * wh - 0.05 * ws), s(g + 0.01 * wh + 0.02 * ws), s(b - 0.06 * wh + 0.07 * ws)];
}

describe("make-luts", () => {
  const text = buildTealOrangeCube();
  const lines = text.split("\n");

  it("two builds are identical, and two script runs write byte-identical files", () => {
    assert.equal(buildTealOrangeCube(), text);
    const a = path.join(tmp, "a.cube");
    const b = path.join(tmp, "b.cube");
    for (const out of [a, b]) {
      const run = spawnSync(process.execPath, [scriptPath, "--out", out], { encoding: "utf8" });
      assert.equal(run.status, 0, run.stderr);
    }
    assert.ok(fs.readFileSync(a).equals(fs.readFileSync(b)));
    assert.equal(fs.readFileSync(a, "utf8"), text);
  });

  it("header lines are TITLE and LUT_3D_SIZE 17", () => {
    assert.equal(lines[0], 'TITLE "RepostAI teal-orange"');
    assert.equal(lines[1], "LUT_3D_SIZE 17");
    assert.equal(LUT_SIZE, 17);
  });

  it("has 17^3 = 4913 data rows, six decimals, LF endings and a final newline", () => {
    const rows = lines.slice(2, -1);
    assert.equal(rows.length, 4913);
    assert.equal(lines.at(-1), "");
    for (const row of rows) assert.match(row, /^\d\.\d{6} \d\.\d{6} \d\.\d{6}$/);
    assert.ok(!text.includes("\r"));
  });

  it("first row is black graded to teal shadows, last row is white with a slightly cooler blue", () => {
    const first = lines[2].split(" ").map(Number);
    const last = lines[4914].split(" ").map(Number);
    const wantFirst = expected(0, 0, 0);
    const wantLast = expected(1, 1, 1);
    first.forEach((v, i) => assert.ok(Math.abs(v - wantFirst[i]) < 1e-6));
    last.forEach((v, i) => assert.ok(Math.abs(v - wantLast[i]) < 1e-6));
    assert.equal(first[0], 0);
    assert.ok(first[1] > 0.0152 && first[1] < 0.0154);
    assert.ok(first[2] > first[1]);
    assert.deepEqual(last.slice(0, 2), [1, 1]);
    assert.ok(Math.abs(last[2] - 0.952408) < 1e-6);
  });

  it("red changes fastest, then green, then blue", () => {
    const at = (ri, gi, bi) => lines[2 + ri + 17 * gi + 289 * bi].split(" ").map(Number);
    for (const [ri, gi, bi] of [[3, 0, 0], [0, 5, 0], [0, 0, 7], [16, 2, 9], [4, 16, 16]]) {
      const want = expected(ri / 16, gi / 16, bi / 16);
      at(ri, gi, bi).forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 1e-6, `${ri},${gi},${bi}`));
    }
  });

  it("tealOrange matches the spec formula on a grid", () => {
    for (const r of [0, 0.3, 1]) {
      for (const g of [0, 0.5, 1]) {
        for (const b of [0.1, 0.9]) {
          assert.deepEqual(tealOrange(r, g, b), expected(r, g, b));
        }
      }
    }
  });

  it("the file parses with parseCube (all values in 0..1.5)", () => {
    const parsed = parseCube(text);
    assert.equal(parsed.error, undefined);
    assert.equal(parsed.size, 17);
    assert.equal(parsed.title, "RepostAI teal-orange");
    assert.equal(parsed.rows.length, 4913);
  });

  it("writeLuts creates missing folders and returns the path", () => {
    const out = path.join(tmp, "nested", "dir", "x.cube");
    assert.equal(writeLuts(out), out);
    assert.equal(fs.readFileSync(out, "utf8"), text);
  });

  it("the committed cinematic-story LUT equals a fresh build", () => {
    assert.ok(fs.existsSync(DEFAULT_OUT), "run node backend/scripts/make-luts.mjs");
    assert.equal(fs.readFileSync(DEFAULT_OUT, "utf8").replaceAll("\r\n", "\n"), text);
  });
});

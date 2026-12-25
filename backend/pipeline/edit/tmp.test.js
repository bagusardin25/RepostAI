import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-tmp-"));
process.env.DATA_DIR = root;
delete process.env.RENDER_TMP_DIR;
const { makeTempDir, removeTempDir, sweepTempDirs, tmpRoot } = await import("./tmp.js");

describe("temp folders", () => {
  after(() => fs.rmSync(root, { recursive: true, force: true }));

  it("puts temp folders under <data>/tmp by default and RENDER_TMP_DIR when set", () => {
    assert.equal(tmpRoot(), path.join(root, "tmp"));
    const other = path.join(root, "elsewhere");
    process.env.RENDER_TMP_DIR = other;
    try {
      assert.equal(tmpRoot(), other);
      const dir = makeTempDir("render-x-");
      assert.equal(path.dirname(dir), other);
    } finally {
      delete process.env.RENDER_TMP_DIR;
    }
  });

  it("makes a unique folder with the prefix and removes it with its contents", async () => {
    const a = makeTempDir("render-clip-");
    const b = makeTempDir("render-clip-");
    assert.notEqual(a, b);
    assert.match(path.basename(a), /^render-clip-/);
    fs.writeFileSync(path.join(a, "x.txt"), "x");
    assert.equal(await removeTempDir(a), true);
    assert.equal(fs.existsSync(a), false);
    await removeTempDir(b);
  });

  it("cleans odd characters out of the prefix", () => {
    const dir = makeTempDir("render-a/b c:d-");
    assert.equal(path.dirname(dir), tmpRoot());
    assert.match(path.basename(dir), /^render-a_b_c_d-/);
    fs.rmSync(dir, { recursive: true });
  });

  it("sweeps only old render- and plan- folders", async () => {
    const oldRender = makeTempDir("render-old-");
    const oldPlan = makeTempDir("plan-old-");
    const fresh = makeTempDir("render-fresh-");
    const other = path.join(tmpRoot(), "keep-me");
    fs.mkdirSync(other, { recursive: true });
    const longAgo = new Date(Date.now() - 2 * 3_600_000);
    fs.utimesSync(oldRender, longAgo, longAgo);
    fs.utimesSync(oldPlan, longAgo, longAgo);
    fs.utimesSync(other, longAgo, longAgo);
    const removed = await sweepTempDirs();
    assert.deepEqual(removed.sort(), [path.basename(oldPlan), path.basename(oldRender)].sort());
    assert.ok(fs.existsSync(fresh));
    assert.ok(fs.existsSync(other));
  });

  it("sweeping a missing folder is not an error", async () => {
    process.env.RENDER_TMP_DIR = path.join(root, "does-not-exist");
    try {
      assert.deepEqual(await sweepTempDirs(), []);
    } finally {
      delete process.env.RENDER_TMP_DIR;
    }
  });

  it("removing nothing or something already gone does not throw", async () => {
    assert.equal(await removeTempDir(null), true);
    assert.equal(await removeTempDir(path.join(root, "never-existed")), true);
  });
});

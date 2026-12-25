import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "repostai-media-"));
process.env.DATA_DIR = dataDir;
fs.mkdirSync(path.join(dataDir, "clips"), { recursive: true });
fs.writeFileSync(path.join(dataDir, "clips", "abc.mp4"), Buffer.alloc(32, 1));
for (const name of ["abc.v1.srt", "abc.v1.ass", "abc.v1.storyboard.jpg", "abc.v1.checks.json", "abc.v1.credits.md"]) {
  fs.writeFileSync(path.join(dataDir, "clips", name), "x");
}

const { GET } = await import("./media.js");

after(() => {
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    // Windows can hold a just-closed file briefly; a leftover temp dir is harmless.
  }
});

async function fetchClip(query = "", headers = {}) {
  const request = new Request(`http://localhost/api/media/clips/abc.mp4${query}`, { headers });
  const response = await GET(request, { kind: "clips", filename: "abc.mp4" });
  await response.body?.cancel();
  return response;
}

describe("GET /api/media", () => {
  it("streams inline when no download is asked for", async () => {
    const response = await fetchClip();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-disposition"), null);
  });

  it("sends an attachment with the requested file name", async () => {
    const response = await fetchClip("?download=tiktok-ab12cd.mp4");
    assert.equal(response.headers.get("content-disposition"), 'attachment; filename="tiktok-ab12cd.mp4"');
  });

  it("strips characters that could break the header or the path", async () => {
    const response = await fetchClip(`?download=${encodeURIComponent('../x"y\r\nz.mp4')}`);
    assert.equal(response.headers.get("content-disposition"), 'attachment; filename="xyz.mp4"');
  });

  it("falls back to the stored file name for an empty download value", async () => {
    const response = await fetchClip("?download=");
    assert.equal(response.headers.get("content-disposition"), 'attachment; filename="abc.mp4"');
  });

  it("keeps the attachment on range requests", async () => {
    const response = await fetchClip("?download=x-clip.mp4", { range: "bytes=0-9" });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get("content-disposition"), 'attachment; filename="x-clip.mp4"');
  });

  it("serves each deliverable with its own content type", async () => {
    const types = {};
    for (const name of ["abc.mp4", "abc.v1.srt", "abc.v1.ass", "abc.v1.storyboard.jpg", "abc.v1.checks.json", "abc.v1.credits.md"]) {
      const response = await GET(new Request(`http://localhost/api/media/clips/${name}`), { kind: "clips", filename: name });
      await response.body?.cancel();
      assert.equal(response.status, 200, name);
      types[name] = response.headers.get("content-type");
    }
    assert.deepEqual(types, {
      "abc.mp4": "video/mp4",
      "abc.v1.srt": "application/x-subrip; charset=utf-8",
      "abc.v1.ass": "text/plain; charset=utf-8",
      "abc.v1.storyboard.jpg": "image/jpeg",
      "abc.v1.checks.json": "application/json",
      "abc.v1.credits.md": "text/markdown; charset=utf-8",
    });
  });

  it("keeps the video type on a range request", async () => {
    const response = await fetchClip("", { range: "bytes=0-9" });
    assert.equal(response.headers.get("content-type"), "video/mp4");
  });
});

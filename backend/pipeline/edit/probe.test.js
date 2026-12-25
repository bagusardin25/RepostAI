import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { capabilitiesForHealth, ffmpegCapabilities, missingRequired, parseFilterList, parseProbe, parseVersion, resetCapabilitiesForTests, REQUIRED_FILTERS } from "./probe.js";
import { allCaps, fixture } from "./testkit.js";

describe("probe parsing from captured ffmpeg output", () => {
  for (const build of ["6.1", "8.1"]) {
    it(`reads size, fps, duration and audio from the ${build} banner`, () => {
      const info = parseProbe(fixture(`probe-${build}.txt`));
      assert.equal(info.width, 1280);
      assert.equal(info.height, 720);
      assert.equal(info.fps, 30);
      assert.equal(info.durationSec, 12);
      assert.equal(info.hasAudio, true);
      assert.equal(info.hasVideo, true);
    });
  }

  it("falls back to tbr and reports no audio", () => {
    const info = parseProbe(
      "  Duration: 00:01:02.50, start: 0.000000, bitrate: 900 kb/s\n  Stream #0:0: Video: h264 (High), yuv420p, 640x360, 900 kb/s, 25 tbr, 1k tbn\n",
    );
    assert.equal(info.fps, 25);
    assert.equal(info.durationSec, 62.5);
    assert.equal(info.hasAudio, false);
    assert.equal(info.width, 640);
  });

  it("does not mistake the 0x codec tag for a size", () => {
    const info = parseProbe("  Stream #0:0: Video: h264 (avc1 / 0x31637661), yuv420p, 1920x1080, 30 fps\n  Duration: 00:00:01.00");
    assert.equal(info.width, 1920);
    assert.equal(info.height, 1080);
  });

  it("reads the version and major number of ffmpeg 5.1, 6.1 and 8.1", () => {
    assert.deepEqual(parseVersion(fixture("version-5.1.txt")), { version: "5.1.6-0+deb12u1", major: 5 });
    assert.equal(parseVersion(fixture("version-6.1.txt")).major, 6);
    assert.equal(parseVersion(fixture("version-8.1.txt")).major, 8);
    assert.equal(parseVersion("ffmpeg version N-118000-gabcdef Copyright").major, 8);
    assert.equal(parseVersion("garbage").major, 0);
  });

  it("lists filters in both the 3-column (6.1) and 2-column (8.1) layouts", () => {
    for (const build of ["6.1", "8.1"]) {
      const names = parseFilterList(fixture(`filters-${build}.txt`));
      for (const name of ["perspective", "ass", "lut3d", "sidechaincompress", "tile", "ebur128", "zoompan"]) {
        assert.ok(names.has(name), `${name} on ${build}`);
      }
    }
  });

  it("ignores the legend lines of the filter list", () => {
    const names = parseFilterList("Filters:\n  T.. = Timeline support\n  A = Audio input/output\n ... crop             V->V       Crop the input video.\n");
    assert.deepEqual([...names], ["crop"]);
  });
});

describe("capabilities", () => {
  after(() => resetCapabilitiesForTests(null));

  it("returns a forced capabilities object and probes again after a reset", async () => {
    const caps = allCaps();
    resetCapabilitiesForTests(caps);
    assert.equal(await ffmpegCapabilities(), caps);
    resetCapabilitiesForTests(null);
    const real = await ffmpegCapabilities();
    assert.notEqual(real, caps);
  });

  it("reports missing required filters and the health shape", () => {
    const caps = allCaps({ off: ["loudnorm", "perspective"] });
    assert.deepEqual(missingRequired(caps), ["loudnorm"]);
    const health = capabilitiesForHealth(caps);
    assert.equal(health.available, true);
    assert.deepEqual(health.missing.sort(), ["loudnorm", "perspective"]);
    assert.ok(REQUIRED_FILTERS.includes("concat"));
  });

  it("describes an absent binary", () => {
    const health = capabilitiesForHealth({ path: null, filters: {} });
    assert.equal(health.available, false);
    assert.ok(health.missing.includes("trim"));
  });
});

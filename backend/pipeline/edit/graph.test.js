import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildAudioGraph, buildVideoGraph, fmt, zoomExpression } from "./graph.js";
import { allCaps, handEdl } from "./testkit.js";

const NEUTRAL = { preset: "neutral", lut: null, vignette: 0, grain: 0, sharpen: 0 };
const seg = (id, a, b, out0, over = {}) => ({ id, srcStart: a, srcEnd: b, outStart: out0, outEnd: out0 + (b - a), crop: { cx: 0.5, cy: 0.5, zoom: 1 }, panTo: null, ...over });
const oneSegment = (over = {}) => handEdl({ segments: [seg("s1", 1, 3, 0)], zooms: [], transitions: [], durationSec: 2, grade: NEUTRAL, ...over });
const threeSegments = (over = {}) => handEdl({ zooms: [], transitions: [], grade: NEUTRAL, ...over });
const lines = (text) => text.split("\n");

describe("number formatting", () => {
  it("keeps at most three decimals and drops trailing zeros", () => {
    assert.equal(fmt(1.5), "1.5");
    assert.equal(fmt(0.1 + 0.2), "0.3");
    assert.equal(fmt(2), "2");
    assert.equal(fmt(1 / 3), "0.333");
    assert.equal(fmt(-0.0001), "0");
  });
});

describe("video graph, exact strings", () => {
  const caps = allCaps();

  it("one segment, neutral grade, no subtitles", () => {
    const g = buildVideoGraph(oneSegment(), { caps, off: 0.5 });
    assert.equal(
      g.text,
      [
        "[0:v]fps=30,setsar=1[vs0];",
        "[vs0]trim=start=0.5:end=2.5,setpts=PTS-STARTPTS,crop=w=404:h=720:x=438:y=0,scale=1080:1920:flags=lanczos,setsar=1[v0];",
        "[v0]null[vc];",
        "[vc]null[vz];",
        "[vz]format=yuv420p[vout]",
      ].join("\n"),
    );
    assert.deepEqual(g.inputs, []);
    assert.deepEqual(g.notes, []);
    assert.equal(g.burned, null);
  });

  it("three segments split the input and concat the pieces", () => {
    const g = buildVideoGraph(threeSegments(), { caps, off: 0 });
    assert.deepEqual(lines(g.text), [
      "[0:v]fps=30,setsar=1,split=3[vs0][vs1][vs2];",
      "[vs0]trim=start=1:end=3,setpts=PTS-STARTPTS,crop=w=404:h=720:x=438:y=0,scale=1080:1920:flags=lanczos,setsar=1[v0];",
      "[vs1]trim=start=5:end=8,setpts=PTS-STARTPTS,crop=w=336:h=600:x=344:y=60,scale=1080:1920:flags=lanczos,setsar=1[v1];",
      "[vs2]trim=start=9:end=11,setpts=PTS-STARTPTS,crop=w=404:h=720:x=438:y=0,scale=1080:1920:flags=lanczos,setsar=1[v2];",
      "[v0][v1][v2]concat=n=3:v=1:a=0[vc];",
      "[vc]null[vz];",
      "[vz]format=yuv420p[vout]",
    ]);
  });

  it("subtracts the input offset from every segment time", () => {
    const g = buildVideoGraph(threeSegments(), { caps, off: 0.5 });
    assert.ok(g.text.includes("trim=start=0.5:end=2.5"));
    assert.ok(g.text.includes("trim=start=4.5:end=7.5"));
  });

  it("pans with a linear crop expression", () => {
    const edl = oneSegment({ segments: [seg("s1", 1, 5, 0, { crop: { cx: 0.3, cy: 0.5, zoom: 1 }, panTo: { cx: 0.42, cy: 0.5 } })], durationSec: 4 });
    assert.equal(
      lines(buildVideoGraph(edl, { caps, off: 0 }).text)[1],
      "[vs0]trim=start=1:end=5,setpts=PTS-STARTPTS,crop=w=404:h=720:x='182+(336-182)*min(t/4,1)':y='0+(0-0)*min(t/4,1)',scale=1080:1920:flags=lanczos,setsar=1[v0];",
    );
  });

  it("fit-blur: a blurred fill behind the whole frame", () => {
    const g = buildVideoGraph(oneSegment({ reframe: { mode: "fit-blur", blurSigma: 36 } }), { caps, off: 0 });
    assert.deepEqual(lines(g.text).slice(0, 5), [
      "[0:v]fps=30,setsar=1[vs0];",
      "[vs0]trim=start=1:end=3,setpts=PTS-STARTPTS,split=2[bg0][fg0];",
      "[bg0]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,gblur=sigma=36,eq=brightness=-0.06[bb0];",
      "[fg0]scale=1080:-2:flags=lanczos[ff0];",
      "[bb0][ff0]overlay=(W-w)/2:(H-h)/2,setsar=1[v0];",
    ]);
  });

  it("fit-blur of a source narrower than 9:16 scales by height", () => {
    const edl = oneSegment({ reframe: { mode: "fit-blur", blurSigma: 36 }, source: { width: 600, height: 1200, fps: 30, durationSec: 12, hasAudio: true } });
    assert.ok(buildVideoGraph(edl, { caps, off: 0 }).text.includes("[fg0]scale=-2:1920:flags=lanczos[ff0];"));
  });

  it("intro and outro fades go on the first and last segment", () => {
    const g = buildVideoGraph(threeSegments({ intro: { type: "fade", durationSec: 0.5 }, outro: { type: "fade", durationSec: 0.4 } }), { caps, off: 0 });
    assert.ok(lines(g.text)[1].endsWith("setsar=1,fade=t=in:st=0:d=0.5[v0];"));
    assert.ok(lines(g.text)[3].endsWith("setsar=1,fade=t=out:st=1.6:d=0.4[v2];"));
  });

  it("caps a fade at half the segment length", () => {
    const g = buildVideoGraph(oneSegment({ intro: { type: "fade", durationSec: 1.5 } }), { caps, off: 0 });
    assert.ok(g.text.includes("fade=t=in:st=0:d=1[v0]"));
  });
});

describe("transitions on hard edges", () => {
  const caps = allCaps();
  const withTransition = (type) => threeSegments({ transitions: [{ afterSegment: "s1", at: 2, type, durationSec: 0.2 }] });

  it("fade dips to black across the boundary", () => {
    const l = lines(buildVideoGraph(withTransition("fade"), { caps, off: 0 }).text);
    assert.ok(l[1].endsWith("setsar=1,fade=t=out:st=1.9:d=0.1:color=black[v0];"));
    assert.ok(l[2].endsWith("setsar=1,fade=t=in:st=0:d=0.1:color=black[v1];"));
  });

  it("flash dips to white", () => {
    const l = lines(buildVideoGraph(withTransition("flash"), { caps, off: 0 }).text);
    assert.ok(l[1].endsWith("fade=t=out:st=1.9:d=0.1:color=white[v0];"));
    assert.ok(l[2].endsWith("fade=t=in:st=0:d=0.1:color=white[v1];"));
  });

  it("whip blurs both sides", () => {
    const l = lines(buildVideoGraph(withTransition("whip"), { caps, off: 0 }).text);
    assert.ok(l[1].endsWith("gblur=sigma=40:sigmaV=0.01:enable='gte(t,1.9)'[v0];"));
    assert.ok(l[2].endsWith("gblur=sigma=40:sigmaV=0.01:enable='lte(t,0.1)'[v1];"));
  });

  it("whip becomes flash without gblur or in safe mode", () => {
    for (const opts of [{ caps: allCaps({ off: ["gblur"] }), mode: "full" }, { caps, mode: "safe" }]) {
      const l = lines(buildVideoGraph(withTransition("whip"), { off: 0, ...opts }).text);
      assert.ok(l[1].endsWith("color=white[v0];"));
    }
  });

  it("zoom adds a pulse of 1.10 around the boundary instead of an edge effect", () => {
    const g = buildVideoGraph(withTransition("zoom"), { caps, off: 0 });
    assert.ok(!lines(g.text)[1].includes("fade"));
    const vz = lines(g.text).find((l) => l.startsWith("[vc]perspective="));
    assert.ok(vz.includes("between(in/30,1.9,2.1)"));
    assert.ok(vz.includes("0.1*clip((in/30-1.9)/0.1,0,1)*clip((2.1-in/30)/0.1,0,1)"));
  });

  it("a zoom pulse that overlaps a running zoom is skipped", () => {
    const g = buildVideoGraph(handEdl({ zooms: [{ start: 1.8, end: 2.5, scale: 1.2, style: "punch", ease: 0.06, focus: { cx: 0.5, cy: 0.42 } }], transitions: [{ afterSegment: "s1", at: 2, type: "zoom", durationSec: 0.2 }], grade: NEUTRAL }), { caps, off: 0 });
    assert.match(g.notes.join("|"), /zoom transition was skipped/);
  });
});

describe("zoom expressions", () => {
  const f = { cx: 0.4, cy: 0.3 };

  it("builds Z, FX and FY from the zoom list with T = in/fps", () => {
    const zooms = [
      { start: 3, end: 4, scale: 1.2, style: "push", ease: 0.1, focus: f },
      { start: 6, end: 6.5, scale: 1.1, style: "punch", ease: 0.06, focus: { cx: 0.5, cy: 0.42 } },
    ];
    assert.deepEqual(zoomExpression(zooms, 30), {
      Z: "1+0.2*clip((in/30-3)/0.9,0,1)*clip((4-in/30)/0.1,0,1)+0.1*clip((in/30-6)/0.06,0,1)*clip((6.5-in/30)/0.06,0,1)",
      FX: "0.4*between(in/30,3,4)+0.5*between(in/30,6,6.5)+0.5*(1-(between(in/30,3,4)+between(in/30,6,6.5)))",
      FY: "0.3*between(in/30,3,4)+0.42*between(in/30,6,6.5)+0.42*(1-(between(in/30,3,4)+between(in/30,6,6.5)))",
    });
  });

  it("never ramps faster than one frame", () => {
    const e = zoomExpression([{ start: 1, end: 2, scale: 1.1, style: "punch", ease: 0, focus: f }], 30);
    assert.ok(e.Z.includes("/0.0333,0,1)"));
  });

  it("writes the perspective filter with the expressions substituted and every option quoted", () => {
    const edl = handEdl({ zooms: [{ start: 3, end: 4, scale: 1.2, style: "punch", ease: 0.06, focus: { cx: 0.5, cy: 0.42 } }], transitions: [], grade: NEUTRAL });
    const text = buildVideoGraph(edl, { caps: allCaps(), off: 0 }).text;
    const Z = "(1+0.2*clip((in/30-3)/0.06,0,1)*clip((4-in/30)/0.06,0,1))";
    const FX = "(0.5*between(in/30,3,4)+0.5*(1-(between(in/30,3,4))))";
    const FY = "(0.42*between(in/30,3,4)+0.42*(1-(between(in/30,3,4))))";
    const X0 = `clip(${FX}*W-W/(2*${Z}),0,W-W/${Z})`;
    const Y0 = `clip(${FY}*H-H/(2*${Z}),0,H-H/${Z})`;
    const expected =
      `[vc]perspective=x0='${X0}':y0='${Y0}':x1='${X0}+W/${Z}':y1='${Y0}':x2='${X0}':y2='${Y0}+H/${Z}':` +
      `x3='${X0}+W/${Z}':y3='${Y0}+H/${Z}':sense=source:interpolation=linear:eval=frame[vz];`;
    assert.ok(text.includes(expected));
  });

  it("falls back to zoompan with escaped commas when perspective is missing", () => {
    const edl = handEdl({ zooms: [{ start: 3, end: 4, scale: 1.2, style: "punch", ease: 0.06, focus: { cx: 0.5, cy: 0.42 } }], transitions: [], grade: NEUTRAL });
    const g = buildVideoGraph(edl, { caps: allCaps({ off: ["perspective"] }), off: 0 });
    const line = lines(g.text).find((l) => l.startsWith("[vc]zoompan="));
    assert.ok(line.startsWith("[vc]zoompan=z='1+0.2*clip((in/30-3)/0.06\\,0\\,1)"));
    assert.ok(line.endsWith(":d=1:s=1080x1920:fps=30[vz];"));
  });

  it("drops zooms with a note when neither perspective nor zoompan exists", () => {
    const edl = handEdl({ zooms: [{ start: 3, end: 4, scale: 1.2, style: "punch", ease: 0.06, focus: { cx: 0.5, cy: 0.42 } }], transitions: [], grade: NEUTRAL });
    const g = buildVideoGraph(edl, { caps: allCaps({ off: ["perspective", "zoompan"] }), off: 0 });
    assert.ok(g.text.includes("[vc]null[vz];"));
    assert.match(g.notes[0], /zooms were skipped/);
  });

  it("safe mode leaves out zooms", () => {
    const edl = handEdl({ transitions: [], grade: NEUTRAL });
    assert.ok(buildVideoGraph(edl, { caps: allCaps(), off: 0, mode: "safe" }).text.includes("[vc]null[vz];"));
  });
});

describe("degradation of the video graph", () => {
  const edl = oneSegment({ reframe: { mode: "fit-blur", blurSigma: 36 } });

  it("fit-blur uses boxblur without gblur", () => {
    const g = buildVideoGraph(edl, { caps: allCaps({ off: ["gblur"] }), off: 0 });
    assert.ok(g.text.includes("crop=1080:1920,boxblur=20:2,eq=brightness=-0.06[bb0];"));
  });

  it("fit-blur pads with black when no blur filter exists", () => {
    const g = buildVideoGraph(edl, { caps: allCaps({ off: ["gblur", "boxblur"] }), off: 0 });
    assert.equal(lines(g.text)[1], "[vs0]trim=start=1:end=3,setpts=PTS-STARTPTS,scale=1080:-2,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:black,setsar=1[v0];");
  });

  it("ass, then subtitles, then nothing", () => {
    const withAss = buildVideoGraph(oneSegment(), { caps: allCaps(), off: 0, assFile: "subs.ass" });
    assert.ok(withAss.text.endsWith("[vz]ass=filename=subs.ass,format=yuv420p[vout]"));
    assert.equal(withAss.burned, "ass");
    const sub = buildVideoGraph(oneSegment(), { caps: allCaps({ off: ["ass"] }), off: 0, assFile: "subs.ass" });
    assert.ok(sub.text.endsWith("[vz]subtitles=filename=subs.ass,format=yuv420p[vout]"));
    assert.equal(sub.burned, "subtitles");
    const none = buildVideoGraph(oneSegment(), { caps: allCaps({ off: ["ass", "subtitles"] }), off: 0, assFile: "subs.ass" });
    assert.ok(none.text.endsWith("[vz]format=yuv420p[vout]"));
    assert.equal(none.burned, null);
    assert.match(none.notes[0], /not burned/);
  });

  it("passes the fonts folder to the subtitle filter", () => {
    const g = buildVideoGraph(oneSegment(), { caps: allCaps(), off: 0, assFile: "subs.ass", fontsDir: "fonts" });
    assert.ok(g.text.includes("ass=filename=subs.ass:fontsdir=fonts,"));
  });

  it("puts the grade chain before the subtitles so text stays crisp", () => {
    const g = buildVideoGraph(handEdl({ zooms: [], transitions: [] }), { caps: allCaps(), off: 0, assFile: "subs.ass" });
    assert.ok(
      g.text.endsWith(
        "[vz]eq=contrast=1.12:saturation=1.22:brightness=0.01,curves=preset=medium_contrast,vignette=angle=0.135,unsharp=lx=5:ly=5:la=0.5:cx=5:cy=5:ca=0,ass=filename=subs.ass,format=yuv420p[vout]",
      ),
    );
  });

  it("safe mode keeps the grade chain of the EDL it is given (the caller strips it)", () => {
    const g = buildVideoGraph(oneSegment({ grade: { ...NEUTRAL, preset: "clean" } }), { caps: allCaps(), off: 0, mode: "safe" });
    assert.ok(g.text.includes("[vz]eq=contrast=1.04:saturation=1.05,format=yuv420p[vout]"));
  });

  it("never uses xfade or the text-drawing filter", () => {
    const g = buildVideoGraph(handEdl(), { caps: allCaps(), off: 0, assFile: "subs.ass" });
    assert.ok(!/xfade|draw[t]ext/.test(g.text));
  });
});

describe("audio graph, exact strings", () => {
  const caps = allCaps();
  const hit = { id: "sfx:hit", origin: "code", path: "/c/hit.wav", from: 0, dur: 0.6 };
  const tick = { id: "sfx:tick", origin: "code", path: "/c/tick.wav", from: 0, dur: 0.05 };
  const resolved = { sfx: new Map([["sfx:hit", hit], ["sfx:tick", tick]]), music: null };

  it("three segments with voice cleanup and two sound effects", () => {
    const g = buildAudioGraph(handEdl(), { caps, off: 0, len: 11, sourcePath: "src.mp4", resolved });
    assert.deepEqual(lines(g.text), [
      "[0:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,asplit=3[as0][as1][as2];",
      "[as0]atrim=start=1:end=3,asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.012,afade=t=out:st=1.988:d=0.012[a0];",
      "[as1]atrim=start=5:end=8,asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.012,afade=t=out:st=2.988:d=0.012[a1];",
      "[as2]atrim=start=9:end=11,asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.012,afade=t=out:st=1.988:d=0.012[a2];",
      "[a0][a1][a2]concat=n=3:v=0:a=1[voice0];",
      "[voice0]highpass=f=90,acompressor=threshold=-18dB:ratio=3:attack=10:release=150:makeup=2[voice];",
      "[1:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,volume=-16dB,adelay=delays=0:all=1[sfx0];",
      "[2:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,volume=-16dB,adelay=delays=3000:all=1[sfx1];",
      "[voice][sfx0][sfx1]amix=inputs=3:duration=first:normalize=0:dropout_transition=0[aout]",
    ]);
    assert.deepEqual(g.inputs, ["-ss", "0", "-t", "11", "-i", "src.mp4", "-i", "/c/hit.wav", "-i", "/c/tick.wav"]);
    assert.deepEqual(g.used.map((u) => [u.sound.id, u.at]), [["sfx:hit", 0], ["sfx:tick", 3]]);
  });

  it("no sound effects and no music: the voice goes straight out", () => {
    const edl = handEdl({ segments: [seg("s1", 1, 3, 0)], transitions: [], zooms: [], durationSec: 2, audio: { ...handEdl().audio, sfx: [], highpassHz: 0, compressor: false } });
    const g = buildAudioGraph(edl, { caps, off: 0.5, len: 4, sourcePath: "src.mp4", resolved: {} });
    assert.deepEqual(lines(g.text), [
      "[0:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[as0];",
      "[as0]atrim=start=0.5:end=2.5,asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.012,afade=t=out:st=1.988:d=0.012[a0];",
      "[a0]anull[voice0];",
      "[voice0]anull[voice];",
      "[voice]anull[aout]",
    ]);
  });

  it("a ducked music bed: sidechain compression keyed by the voice", () => {
    const edl = handEdl({ audio: { ...handEdl().audio, sfx: [], music: { id: "bed:pad", gainDb: -30, duckDb: 12, fadeInSec: 1, fadeOutSec: 1.5 } } });
    const bed = { id: "bed:pad", origin: "code", path: "/c/bed.wav", from: 0, dur: 7 };
    const g = buildAudioGraph(edl, { caps, off: 0, len: 11, sourcePath: "src.mp4", resolved: { sfx: new Map(), music: bed } });
    const l = lines(g.text);
    assert.equal(l[l.length - 4], "[1:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,atrim=end=7,volume=-30dB,afade=t=in:st=0:d=1,afade=t=out:st=5.5:d=1.5[bed];");
    assert.equal(l[l.length - 3], "[voice]asplit=2[vmix][vkey];");
    assert.equal(l[l.length - 2], "[bed][vkey]sidechaincompress=threshold=0.02:ratio=7:attack=20:release=350:makeup=1[bedduck];");
    assert.equal(l[l.length - 1], "[vmix][bedduck]amix=inputs=2:duration=first:normalize=0:dropout_transition=0[aout]");
    assert.deepEqual(g.inputs.slice(-2), ["-i", "/c/bed.wav"]);
  });

  it("without sidechaincompress, and in safe mode, the bed is 6 dB quieter with no ducking", () => {
    const edl = handEdl({ audio: { ...handEdl().audio, sfx: [], music: { id: "bed:pad", gainDb: -30, duckDb: 12, fadeInSec: 1, fadeOutSec: 1.5 } } });
    const bed = { id: "bed:pad", origin: "code", path: "/c/bed.wav", from: 0, dur: 7 };
    for (const opts of [{ caps: allCaps({ off: ["sidechaincompress"] }), mode: "full" }, { caps, mode: "safe" }]) {
      const g = buildAudioGraph(edl, { off: 0, len: 11, sourcePath: "src.mp4", resolved: { sfx: new Map(), music: bed }, ...opts });
      assert.ok(g.text.includes("volume=-36dB"));
      assert.ok(!g.text.includes("sidechaincompress"));
      assert.ok(g.text.endsWith("[voice][bed]amix=inputs=2:duration=first:normalize=0:dropout_transition=0[aout]"));
    }
  });

  it("loops a library bed that is shorter than the clip", () => {
    const edl = handEdl({ audio: { ...handEdl().audio, sfx: [], music: { id: "lib:rain", gainDb: -30, duckDb: 10, fadeInSec: 1, fadeOutSec: 1 } } });
    const bed = { id: "lib:rain", origin: "library", path: "/lib/rain.wav", from: 0, dur: 3 };
    const g = buildAudioGraph(edl, { caps, off: 0, len: 11, sourcePath: "src.mp4", resolved: { sfx: new Map(), music: bed } });
    assert.ok(g.text.includes("aloop=loop=-1:size=2147483647,atrim=end=7"));
  });

  it("a library sound with a region is read with -ss and -t", () => {
    const edl = handEdl({ audio: { ...handEdl().audio, sfx: [{ id: "lib:osprey:pair08", at: 1, gainDb: -10, origin: "plan" }] } });
    const sound = { id: "lib:osprey:pair08", origin: "library", path: "/lib/osprey.ogg", from: 12.5, dur: 1.5 };
    const g = buildAudioGraph(edl, { caps, off: 0, len: 11, sourcePath: "src.mp4", resolved: { sfx: new Map([[sound.id, sound]]), music: null } });
    assert.deepEqual(g.inputs.slice(-6), ["-ss", "12.5", "-t", "1.5", "-i", "/lib/osprey.ogg"]);
  });

  it("a source with no sound uses a silent input", () => {
    const g = buildAudioGraph(handEdl(), { caps, off: 0, len: 11, sourcePath: "src.mp4", hasAudio: false, resolved });
    assert.deepEqual(g.inputs.slice(0, 6), ["-f", "lavfi", "-t", "11", "-i", "anullsrc=r=48000:cl=stereo"]);
  });

  it("an unknown sound is skipped with a note", () => {
    const g = buildAudioGraph(handEdl(), { caps, off: 0, len: 11, sourcePath: "src.mp4", resolved: { sfx: new Map([["sfx:hit", hit]]), music: null } });
    assert.match(g.notes.join("|"), /sfx:tick is not available/);
    assert.ok(g.text.includes("amix=inputs=2:"));
  });

  it("skips voice filters that are missing, with notes", () => {
    const g = buildAudioGraph(handEdl({ audio: { ...handEdl().audio, denoise: true } }), { caps: allCaps({ off: ["highpass", "afftdn", "acompressor"] }), off: 0, len: 11, sourcePath: "src.mp4", resolved });
    assert.ok(g.text.includes("[voice0]anull[voice];"));
    assert.equal(g.notes.length, 3);
  });

  it("intro and outro fades replace the click-guard fades at the edges", () => {
    const g = buildAudioGraph(handEdl({ intro: { type: "fade", durationSec: 0.5 }, outro: { type: "fade", durationSec: 0.4 } }), { caps, off: 0, len: 11, sourcePath: "src.mp4", resolved });
    const l = lines(g.text);
    assert.ok(l[1].includes("afade=t=in:st=0:d=0.5,afade=t=out:st=1.988:d=0.012"));
    assert.ok(l[3].includes("afade=t=in:st=0:d=0.012,afade=t=out:st=1.6:d=0.4"));
  });
});

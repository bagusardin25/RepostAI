import { cropRect } from "./edl.js";
import { gradeFilters } from "./grade.js";

/** Filter graphs for the video and audio passes (SPEC §E.3, §E.6). Pure: strings in, strings out. */

const AFORMAT = "aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo";

function has(caps, name) {
  return caps?.filters ? caps.filters[name] === true : true;
}

/** A number with at most `decimals` decimals and no trailing zeros. */
export function fmt(x, decimals = 3) {
  const n = Number(Number(x).toFixed(decimals));
  return String(Object.is(n, -0) ? 0 : n);
}

const clipExpr = (expr, lo, hi) => `clip(${expr},${lo},${hi})`;

/**
 * Zoom expressions of the output frame over time (SPEC §E.3). `T` is `in/<fps>` because the perspective
 * filter exposes the input frame number. Returns `{ Z, FX, FY }` as strings with T substituted.
 * Zooms must not overlap (validateEdl guarantees it), so the sums never stack.
 */
export function zoomExpression(zooms, fps) {
  const T = `in/${fps}`;
  const frame = 1 / fps;
  const zTerms = [];
  const betweens = [];
  const fxTerms = [];
  const fyTerms = [];
  for (const zoom of zooms) {
    const a = fmt(zoom.start, 4);
    const b = fmt(zoom.end, 4);
    const ease = Math.max(zoom.ease, frame);
    const rampIn = zoom.style === "push" ? Math.max(ease, zoom.end - zoom.start - ease) : ease;
    const rampOut = Math.max(zoom.ease, frame);
    zTerms.push(
      `${fmt(zoom.scale - 1, 4)}*${clipExpr(`(${T}-${a})/${fmt(rampIn, 4)}`, 0, 1)}*${clipExpr(`(${b}-${T})/${fmt(rampOut, 4)}`, 0, 1)}`,
    );
    const between = `between(${T},${a},${b})`;
    betweens.push(between);
    fxTerms.push(`${fmt(zoom.focus.cx, 4)}*${between}`);
    fyTerms.push(`${fmt(zoom.focus.cy, 4)}*${between}`);
  }
  const sum = betweens.join("+");
  return {
    Z: `1+${zTerms.join("+")}`,
    FX: `${fxTerms.join("+")}+0.5*(1-(${sum}))`,
    FY: `${fyTerms.join("+")}+0.42*(1-(${sum}))`,
  };
}

/** The perspective filter that applies the zoom expressions, with Z, FX and FY written into every use. */
function perspectiveFilter(zooms, fps) {
  const { Z, FX, FY } = zoomExpression(zooms, fps);
  const z = `(${Z})`;
  const x0 = `clip((${FX})*W-W/(2*${z}),0,W-W/${z})`;
  const y0 = `clip((${FY})*H-H/(2*${z}),0,H-H/${z})`;
  return (
    `perspective=x0='${x0}':y0='${y0}':x1='${x0}+W/${z}':y1='${y0}':x2='${x0}':y2='${y0}+H/${z}':` +
    `x3='${x0}+W/${z}':y3='${y0}+H/${z}':sense=source:interpolation=linear:eval=frame`
  );
}

/** Fallback when perspective is missing: zoompan; commas inside expressions are escaped. */
function zoompanFilter(zooms, fps) {
  const { Z, FX, FY } = zoomExpression(zooms, fps);
  const esc = (s) => s.replace(/,/g, "\\,").replace(/\bin\//g, "in/");
  return `zoompan=z='${esc(Z)}':x='(${esc(FX)})*iw-iw/zoom/2':y='(${esc(FY)})*ih-ih/zoom/2':d=1:s=1080x1920:fps=${fps}`;
}

/** Zoom events including the pulses of `zoom` transitions; a pulse that overlaps another zoom is dropped. */
function zoomEvents(edl, mode, notes) {
  if (mode === "safe") return [];
  const events = edl.zooms.map((z) => ({ ...z }));
  for (const t of edl.transitions) {
    if (t.type !== "zoom") continue;
    const start = Math.max(0, t.at - t.durationSec / 2);
    const end = Math.min(edl.durationSec, t.at + t.durationSec / 2);
    if (events.some((e) => start < e.end && end > e.start)) {
      notes.push("A zoom transition was skipped: a zoom is already running there");
      continue;
    }
    events.push({ start, end, scale: 1.1, style: "punch", ease: t.durationSec / 2, focus: { cx: 0.5, cy: 0.42 } });
  }
  return events.sort((a, b) => a.start - b.start);
}

function edgeFilters({ edl, index, len, caps, mode }) {
  const out = [];
  const segs = edl.segments;
  const last = index === segs.length - 1;
  if (index === 0 && edl.intro.type === "fade" && edl.intro.durationSec > 0) {
    out.push(`fade=t=in:st=0:d=${fmt(Math.min(edl.intro.durationSec, len / 2))}`);
  }
  const incoming = index > 0 ? edl.transitions.find((t) => t.afterSegment === segs[index - 1].id) : null;
  const outgoing = !last ? edl.transitions.find((t) => t.afterSegment === segs[index].id) : null;
  const edge = (t, side) => {
    const d = t.durationSec / 2;
    if (d <= 0) return null;
    let type = t.type;
    if (type === "whip" && (mode === "safe" || !has(caps, "gblur"))) type = "flash";
    if (type === "zoom") return null;
    if (type === "fade" || type === "flash") {
      const color = type === "fade" ? "black" : "white";
      return side === "in"
        ? `fade=t=in:st=0:d=${fmt(d)}:color=${color}`
        : `fade=t=out:st=${fmt(Math.max(0, len - d))}:d=${fmt(d)}:color=${color}`;
    }
    if (type === "whip") {
      return side === "in"
        ? `gblur=sigma=40:sigmaV=0.01:enable='lte(t,${fmt(d)})'`
        : `gblur=sigma=40:sigmaV=0.01:enable='gte(t,${fmt(Math.max(0, len - d))})'`;
    }
    return null;
  };
  if (incoming) {
    const f = edge(incoming, "in");
    if (f) out.push(f);
  }
  if (outgoing) {
    const f = edge(outgoing, "out");
    if (f) out.push(f);
  }
  if (last && edl.outro.type === "fade" && edl.outro.durationSec > 0) {
    const f = Math.min(edl.outro.durationSec, len / 2);
    out.push(`fade=t=out:st=${fmt(Math.max(0, len - f))}:d=${fmt(f)}`);
  }
  return out;
}

/**
 * Per-segment reframe as filter statements. Returns `{ statements, label }`: the segment's chain ends in `[label]`.
 * `head` is the text that reads the trimmed segment (`[vsK]trim=…,setpts=…`).
 */
function reframeSegment({ edl, segment, index, head, edge, caps, mode }) {
  const label = `v${index}`;
  const len = segment.outEnd - segment.outStart;
  const tail = edge.length > 0 ? `,${edge.join(",")}` : "";
  if (edl.reframe.mode === "fit-blur" && mode !== "plain") {
    const { width: W, height: H } = edl.source;
    const narrow = W / H < 9 / 16;
    const fg = narrow ? "scale=-2:1920:flags=lanczos" : "scale=1080:-2:flags=lanczos";
    const canBlur = has(caps, "gblur") || has(caps, "boxblur");
    if (canBlur) {
      const blur = has(caps, "gblur") ? `gblur=sigma=${fmt(edl.reframe.blurSigma)}` : "boxblur=20:2";
      const dim = has(caps, "eq") ? ",eq=brightness=-0.06" : "";
      return [
        `${head},split=2[bg${index}][fg${index}]`,
        `[bg${index}]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,${blur}${dim}[bb${index}]`,
        `[fg${index}]${fg}[ff${index}]`,
        `[bb${index}][ff${index}]overlay=(W-w)/2:(H-h)/2,setsar=1${tail}[${label}]`,
      ];
    }
    const pad = narrow ? "scale=-2:1920,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:black" : "scale=1080:-2,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:black";
    return [`${head},${pad},setsar=1${tail}[${label}]`];
  }
  const rect = cropRect(edl, segment);
  let x = String(rect.x);
  let y = String(rect.y);
  if (segment.panTo && mode !== "plain") {
    const end = cropRect(edl, { crop: { ...segment.crop, cx: segment.panTo.cx, cy: segment.panTo.cy } });
    const l = fmt(len);
    x = `'${rect.x}+(${end.x}-${rect.x})*min(t/${l},1)'`;
    y = `'${rect.y}+(${end.y}-${rect.y})*min(t/${l},1)'`;
  }
  return [`${head},crop=w=${rect.w}:h=${rect.h}:x=${x}:y=${y},scale=1080:1920:flags=lanczos,setsar=1${tail}[${label}]`];
}

/**
 * The video filter graph of a full or safe render: trim each segment, reframe, edge effects, concat, zoom,
 * grade, burn subtitles. `ctx = { caps, off, assFile, lutFile, fontsDir, mode, burn }`.
 * Returns `{ text, inputs: [], notes, burned }`; `burned` says whether an ass/subtitles filter is in the graph.
 */
export function buildVideoGraph(edl, ctx = {}) {
  const { caps = null, off = 0, assFile = null, lutFile = null, fontsDir = null, mode = "full" } = ctx;
  const notes = [];
  const fps = edl.output.fps;
  const segs = edl.segments;
  const N = segs.length;
  const lines = [];

  const names = Array.from({ length: N }, (_, k) => `[vs${k}]`);
  lines.push(`[0:v]fps=${fps},setsar=1${N > 1 ? `,split=${N}${names.join("")}` : "[vs0]"};`);
  segs.forEach((segment, index) => {
    const len = segment.outEnd - segment.outStart;
    const a = fmt(segment.srcStart - off);
    const b = fmt(segment.srcEnd - off);
    const head = `[vs${index}]trim=start=${a}:end=${b},setpts=PTS-STARTPTS`;
    const edge = edgeFilters({ edl, index, len, caps, mode });
    for (const statement of reframeSegment({ edl, segment, index, head, edge, caps, mode })) lines.push(`${statement};`);
  });
  if (N > 1) lines.push(`${segs.map((_, k) => `[v${k}]`).join("")}concat=n=${N}:v=1:a=0[vc];`);
  else lines.push("[v0]null[vc];");

  const events = zoomEvents(edl, mode, notes);
  if (events.length === 0) {
    lines.push("[vc]null[vz];");
  } else if (has(caps, "perspective")) {
    lines.push(`[vc]${perspectiveFilter(events, fps)}[vz];`);
  } else if (has(caps, "zoompan")) {
    lines.push(`[vc]${zoompanFilter(events, fps)}[vz];`);
  } else {
    notes.push("The perspective and zoompan filters are missing, so zooms were skipped");
    lines.push("[vc]null[vz];");
  }

  const tail = [];
  if (mode !== "plain") {
    const grade = { ...edl.grade };
    const gradeResult = gradeFilters(grade, caps, { lutFile });
    tail.push(...gradeResult.chain);
    notes.push(...gradeResult.notes);
  }
  let burned = null;
  if (assFile && mode !== "plain") {
    const fonts = fontsDir ? `:fontsdir=${fontsDir}` : "";
    if (has(caps, "ass")) {
      tail.push(`ass=filename=${assFile}${fonts}`);
      burned = "ass";
    } else if (has(caps, "subtitles")) {
      tail.push(`subtitles=filename=${assFile}${fonts}`);
      burned = "subtitles";
    } else {
      notes.push("No subtitle filter (ass or subtitles) is available, so the text was not burned in");
    }
  }
  tail.push("format=yuv420p");
  lines.push(`[vz]${tail.join(",")}[vout]`);
  return { text: lines.join("\n"), inputs: [], notes, burned };
}

/**
 * The audio graph: cut the voice to the segments, clean it, add sound effects and a ducked music bed.
 * `ctx = { caps, off, len, sourcePath, hasAudio, resolved: { sfx: Map(id → SoundInfo & path), music }, mode }`.
 * Returns `{ text, inputs, notes, used }`: `inputs` are the ffmpeg input arguments in order (the source first),
 * `used` lists `{ sound, at }` for every sound that made it into the mix (for the credits file).
 */
export function buildAudioGraph(edl, ctx = {}) {
  const { caps = null, off = 0, len = edl.durationSec, sourcePath = "source", hasAudio = true, resolved = {}, mode = "full" } = ctx;
  const notes = [];
  const used = [];
  const inputs = [];
  const segs = edl.segments;
  const N = segs.length;
  const dur = edl.durationSec;
  const lines = [];

  if (hasAudio) inputs.push("-ss", fmt(off), "-t", fmt(len), "-i", sourcePath);
  else inputs.push("-f", "lavfi", "-t", fmt(len), "-i", "anullsrc=r=48000:cl=stereo");
  let nextInput = 1;

  const asplit = N > 1 ? `,asplit=${N}${segs.map((_, k) => `[as${k}]`).join("")}` : "[as0]";
  lines.push(`[0:a]${AFORMAT}${asplit};`);
  segs.forEach((segment, index) => {
    const a = fmt(segment.srcStart - off);
    const b = fmt(segment.srcEnd - off);
    const segLen = segment.outEnd - segment.outStart;
    const parts = [`atrim=start=${a}:end=${b}`, "asetpts=PTS-STARTPTS"];
    const first = index === 0;
    const last = index === N - 1;
    if (first && edl.intro.type === "fade" && edl.intro.durationSec > 0) {
      parts.push(`afade=t=in:st=0:d=${fmt(Math.min(edl.intro.durationSec, segLen / 2))}`);
    } else {
      parts.push("afade=t=in:st=0:d=0.012");
    }
    if (last && edl.outro.type === "fade" && edl.outro.durationSec > 0) {
      const f = Math.min(edl.outro.durationSec, segLen / 2);
      parts.push(`afade=t=out:st=${fmt(Math.max(0, segLen - f))}:d=${fmt(f)}`);
    } else {
      parts.push(`afade=t=out:st=${fmt(Math.max(0, segLen - 0.012))}:d=0.012`);
    }
    lines.push(`[as${index}]${parts.join(",")}[a${index}];`);
  });
  if (N > 1) lines.push(`${segs.map((_, k) => `[a${k}]`).join("")}concat=n=${N}:v=0:a=1[voice0];`);
  else lines.push("[a0]anull[voice0];");

  const voice = [];
  if (edl.audio.highpassHz > 0) {
    if (has(caps, "highpass")) voice.push(`highpass=f=${fmt(edl.audio.highpassHz)}`);
    else notes.push("The highpass filter is missing, so low-frequency rumble was not removed");
  }
  if (edl.audio.denoise) {
    if (has(caps, "afftdn")) voice.push("afftdn=nf=-25");
    else notes.push("The afftdn filter is missing, so noise reduction was skipped");
  }
  if (edl.audio.compressor) {
    if (has(caps, "acompressor")) voice.push("acompressor=threshold=-18dB:ratio=3:attack=10:release=150:makeup=2");
    else notes.push("The acompressor filter is missing, so the voice was not compressed");
  }
  lines.push(`[voice0]${voice.length > 0 ? voice.join(",") : "anull"}[voice];`);

  const sfxLabels = [];
  edl.audio.sfx.forEach((cue, k) => {
    const sound = resolved.sfx?.get?.(cue.id);
    if (!sound) {
      notes.push(`Sound ${cue.id} is not available and was skipped`);
      return;
    }
    if (sound.origin !== "code" || (sound.from ?? 0) > 0) {
      inputs.push("-ss", fmt(sound.from ?? 0), "-t", fmt(sound.dur ?? 5), "-i", sound.path);
    } else {
      inputs.push("-i", sound.path);
    }
    const idx = nextInput;
    nextInput += 1;
    lines.push(
      `[${idx}:a]${AFORMAT},volume=${fmt(cue.gainDb, 2)}dB,adelay=delays=${Math.round(cue.at * 1000)}:all=1[sfx${k}];`,
    );
    sfxLabels.push(`[sfx${k}]`);
    used.push({ sound, at: cue.at });
  });

  let bedLabel = null;
  const music = edl.audio.music;
  if (music) {
    const sound = resolved.music;
    if (!sound) {
      notes.push(`Music ${music.id} is not available and was skipped`);
    } else {
      if (sound.origin !== "code" && (sound.from ?? 0) > 0) inputs.push("-ss", fmt(sound.from), "-t", fmt(sound.dur ?? dur), "-i", sound.path);
      else inputs.push("-i", sound.path);
      const idx = nextInput;
      nextInput += 1;
      const canDuck = has(caps, "sidechaincompress") && mode !== "safe";
      const gain = canDuck ? music.gainDb : music.gainDb - 6;
      if (!canDuck) notes.push(mode === "safe" ? "Music is not ducked in the safe render" : "The sidechaincompress filter is missing, so the music is not ducked");
      const loop = sound.origin !== "code" && sound.dur && sound.dur < dur ? "aloop=loop=-1:size=2147483647," : "";
      const fadeIn = Math.min(music.fadeInSec, dur / 2);
      const fadeOut = Math.min(music.fadeOutSec, dur / 2);
      lines.push(
        `[${idx}:a]${AFORMAT},${loop}atrim=end=${fmt(dur)},volume=${fmt(gain, 2)}dB,` +
          `afade=t=in:st=0:d=${fmt(fadeIn)},afade=t=out:st=${fmt(Math.max(0, dur - fadeOut))}:d=${fmt(fadeOut)}[bed];`,
      );
      bedLabel = "[bed]";
      used.push({ sound, at: 0 });
      if (canDuck) {
        lines.push(`[voice]asplit=2[vmix][vkey];`);
        lines.push(
          `[bed][vkey]sidechaincompress=threshold=0.02:ratio=${fmt(1 + music.duckDb / 2, 2)}:attack=20:release=350:makeup=1[bedduck];`,
        );
        bedLabel = "[bedduck]";
      }
    }
  }
  const voiceLabel = bedLabel === "[bedduck]" ? "[vmix]" : "[voice]";
  const mixInputs = [voiceLabel, ...sfxLabels, ...(bedLabel ? [bedLabel] : [])];
  if (mixInputs.length === 1) lines.push(`${voiceLabel}anull[aout]`);
  else lines.push(`${mixInputs.join("")}amix=inputs=${mixInputs.length}:duration=first:normalize=0:dropout_transition=0[aout]`);
  return { text: lines.join("\n"), inputs, notes, used };
}

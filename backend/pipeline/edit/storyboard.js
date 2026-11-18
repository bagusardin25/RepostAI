import fs from "node:fs";
import path from "node:path";
import { prepareAssets } from "./assets.js";
import { buildVideoGraph } from "./graph.js";
import { ffmpegCapabilities } from "./probe.js";
import { floorToGrid } from "./segments.js";
import { graphFlag, runFfmpegIn } from "./run.js";

const TILE_W = 270;
const TILE_H = 480;
const PAD = 6;

function assTimeLabel(t) {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, "0")}`;
}

/** Output seconds shown on the board: the hook frame plus each segment's midpoint (at most 12). */
export function storyboardTimes(edl) {
  const fps = edl.output.fps;
  const d = edl.durationSec;
  const t0 = Math.min(0.5, d / 2);
  const mids = edl.segments.map((s) => ({ t: (s.outStart + s.outEnd) / 2, segment: s.id }));
  let picks = [{ t: t0, segment: null }, ...mids];
  if (picks.length > 12) {
    const rest = mids;
    const chosen = [];
    const want = 11;
    for (let k = 0; k < want; k += 1) chosen.push(rest[Math.round((k * (rest.length - 1)) / (want - 1))]);
    picks = [{ t: t0, segment: null }, ...chosen];
  }
  const maxFrame = Math.max(0, Math.round(d * fps) - 1);
  const used = new Set();
  return picks.map((p) => {
    let frame = Math.min(maxFrame, Math.max(0, Math.round(p.t * fps)));
    while (used.has(frame) && frame < maxFrame) frame += 1;
    used.add(frame);
    const seg = p.segment ?? edl.segments.find((s) => p.t >= s.outStart && p.t < s.outEnd)?.id ?? edl.segments[0].id;
    return { t: Math.round((frame / fps) * 1000) / 1000, frame, segment: seg };
  });
}

/** Sheet geometry for `n` tiles: columns, rows and the pixel size (SPEC §G.1). */
export function boardLayout(n) {
  const cols = Math.min(4, n);
  const rows = Math.ceil(n / cols);
  return {
    cols,
    rows,
    width: 2 * PAD + cols * TILE_W + (cols - 1) * PAD,
    height: 2 * PAD + rows * TILE_H + (rows - 1) * PAD,
  };
}

/** The ASS file that labels each tile (never the text-drawing filter: it segfaults on this PC's ffmpeg). */
export function boardAss(tiles, layout) {
  const head = [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${layout.width}`,
    `PlayResY: ${layout.height}`,
    "WrapStyle: 2",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    "Style: Label,Arial,22,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,1,0,0,0,1",
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];
  const events = tiles.map((tile, i) => {
    const col = i % layout.cols;
    const row = Math.floor(i / layout.cols);
    const x = PAD + col * (TILE_W + PAD);
    const y = PAD + row * (TILE_H + PAD);
    return `Dialogue: 0,0:00:00.00,9:00:00.00,Label,,0,0,0,,{\\pos(${x + 10},${y + TILE_H - 10})}${tile.segment} · ${assTimeLabel(tile.t)}`;
  });
  return `${[...head, ...events].join("\n")}\n`;
}

/** The filter that picks the frames and tiles them: `select=…,scale=…,tile=…,ass=filename=board.ass`. */
export function boardFilter(tiles, layout) {
  const select = tiles.map((t) => `eq(n\\,${t.frame})`).join("+");
  return `select='${select}',scale=${TILE_W}:${TILE_H},tile=layout=${layout.cols}x${layout.rows}:nb_frames=${tiles.length}:padding=${PAD}:margin=${PAD}:color=0x1E1E1E,ass=filename=board.ass`;
}

/**
 * Storyboard JPEG for approval or for the clip card.
 * `videoPath` set: tiles come from the rendered mp4. null: the EDL's own graph is run on `sourcePath` (before any render).
 * Returns `{ path, tiles, width, height }`, or null when the tile filter is missing.
 */
export async function makeStoryboard({ edl, videoPath = null, sourcePath = null, outPath, tmpDir }) {
  const caps = await ffmpegCapabilities();
  if (!caps.path || !caps.filters.tile || !caps.filters.select) return null;
  if (!(caps.filters.ass || caps.filters.subtitles)) return null;
  const tiles = storyboardTimes(edl);
  const layout = boardLayout(tiles.length);
  fs.writeFileSync(path.join(tmpDir, "board.ass"), boardAss(tiles, layout));
  const filter = boardFilter(tiles, layout);
  const outName = path.basename(outPath);
  const workName = `board-${process.pid}-${Date.now()}.jpg`;

  if (videoPath) {
    const rel = path.relative(tmpDir, videoPath);
    const input = rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : videoPath;
    await runFfmpegIn(tmpDir, ["-i", input, "-vf", filter, "-frames:v", "1", "-update", "1", workName], { timeoutMs: 120_000 });
  } else {
    if (!sourcePath) throw new Error("makeStoryboard needs a video or a source file");
    const assets = prepareAssets({ edl, tmpDir, caps });
    const off = Math.round(floorToGrid(Math.max(0, edl.window.startSec - 1), edl.output.fps) * 1000) / 1000;
    const len = edl.window.endSec - off + 1;
    const graph = buildVideoGraph(edl, { caps, off, assFile: assets.assFile, lutFile: assets.lutFile, fontsDir: assets.fontsDir, mode: "full" });
    const text = graph.text.replace(/\[vout\]$/, `,${filter}[board]`);
    fs.writeFileSync(path.join(tmpDir, "board-graph.txt"), text);
    await runFfmpegIn(
      tmpDir,
      ["-ss", String(off), "-t", String(len), "-i", sourcePath, ...graphFlag(caps, "board-graph.txt"), "-map", "[board]", "-frames:v", "1", "-update", "1", workName],
      { timeoutMs: 180_000 },
    );
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const produced = path.join(tmpDir, workName);
  try {
    fs.renameSync(produced, outPath);
  } catch {
    fs.copyFileSync(produced, outPath);
    fs.rmSync(produced, { force: true });
  }
  void outName;
  return { path: outPath, tiles: tiles.map((t) => ({ t: t.t, segment: t.segment })), width: layout.width, height: layout.height };
}

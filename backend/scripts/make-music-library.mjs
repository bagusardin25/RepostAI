// Renders RepostAI's original music library with MuseScore Studio into MUSIC_DIR (default DATA_DIR/music).
//   node backend/scripts/make-music-library.mjs                 all tracks
//   node backend/scripts/make-music-library.mjs --only calm-piano,upbeat-pop
// Needs MuseScore Studio (or MUSESCORE_PATH). Clips then use the tracks as ms:<id>; see backend/pipeline/music/score.js.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { musicLibraryDir, renderLibrary } from "../pipeline/music/library.js";

const argv = process.argv.slice(2);
const at = argv.indexOf("--only");
const ids = at >= 0 ? String(argv[at + 1] ?? "").split(",").map((s) => s.trim()).filter(Boolean) : null;
const root = process.env.RENDER_TMP_DIR || os.tmpdir();
fs.mkdirSync(root, { recursive: true });
const tmpDir = fs.mkdtempSync(path.join(root, "music-"));
try {
  const entries = await renderLibrary({ ids, tmpDir, log: (line) => console.log(`[music] ${line}`) });
  console.log(`[music] ${entries.length} track(s) in ${musicLibraryDir()}`);
} catch (error) {
  console.error(`[music] failed: ${String(error?.message ?? error).split("\n").slice(0, 6).join("\n")}`);
  process.exitCode = 1;
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

// Animated shorts prototype (docs/animated-shorts/PLAN.md). Needs ANIMATED_SHORTS=true and VIDEO_KIT_DIR.
//   node backend/scripts/make-short.mjs --topic "why cats knock things off tables" --board-only   -> plan + storyboard
//   node backend/scripts/make-short.mjs --render <id>                                             -> the finished mp4
//   node backend/scripts/make-short.mjs --script story.txt                                        -> both steps at once
// Options: --script-text "...", --instructions "...", --skill hype-reel, --platform tiktok|instagram|x,
// --narrate (an ElevenLabs narrator reads the lines; needs ELEVENLABS_API_KEY, spends about one credit per character).
// Music: the MuseScore track for the plan's mood when backend/scripts/make-music-library.mjs has been run, else a code bed.
// A topic needs Claude (ANTHROPIC_API_KEY in the environment or .env). A script works without.
// Outputs go to DATA_DIR/shorts/<id>/. It never prints the key and never calls process.exit.
import "../lib/load-env.js";
import fs from "node:fs";
import { planAndBoard, renderShort } from "../pipeline/anim/make-short.js";

const argv = process.argv.slice(2);
const option = (name) => {
  const at = argv.indexOf(name);
  return at >= 0 ? argv[at + 1] : null;
};
const flag = (name) => argv.includes(name);
const log = (line) => console.log(`[short] ${line}`);

async function main() {
  const renderId = option("--render");
  const platform = option("--platform") ?? "tiktok";
  const skillId = option("--skill");
  let id = renderId;
  if (!renderId) {
    const scriptFile = option("--script");
    const script = scriptFile ? fs.readFileSync(scriptFile, "utf8") : option("--script-text") ?? "";
    const planned = await planAndBoard({ topic: option("--topic") ?? "", script, instructions: option("--instructions") ?? "", narrate: flag("--narrate"), log });
    id = planned.id;
    log(`id ${planned.id}`);
    if (planned.note) log(planned.note);
    if (planned.usage) log(`Claude tokens: in ${planned.usage.inputTokens}, out ${planned.usage.outputTokens}, cache read ${planned.usage.cacheReadTokens}, cache write ${planned.usage.cacheCreationTokens}`);
    log(`storyboard ${planned.storyboard}`);
    if (flag("--board-only")) return;
  }
  const done = await renderShort({ id, platform, skillId, log });
  log(`video ${done.dir}/${done.files.mp4}`);
  log(`checks ${done.checks?.status ?? "?"}; frame check ${done.kitCheck.ok ? "ok" : "flagged"}; draw ${done.timings.drawSec.toFixed(1)} s, edit ${done.timings.editSec.toFixed(1)} s`);
}

main().catch((error) => {
  console.error(`[short] failed: ${String(error?.message ?? error).replace(/sk-ant-[A-Za-z0-9_-]+/g, "[redacted]")}`);
  process.exitCode = 1;
});

// Deletes the test packs that TestSprite runs left behind (packs marked sandbox: started from
// a pull request preview, or marked by mark-sandbox.mjs), with their clips, source videos and
// reviews, to free space on the data volume. Production packs are never touched, nor are packs
// still processing. Deleting is permanent: there is no undo.
//
//   node backend/scripts/prune-sandbox.mjs                         dry run: count packs and bytes
//   node backend/scripts/prune-sandbox.mjs --apply --expect=<n>    delete them; <n> is the dry
//                                                                  run's count, and the script
//                                                                  stops if it finds another
//   --older-than=<days>                                            only packs older than that
//
// Run it where the data volume is mounted (on Railway: `railway ssh`, then the command).

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { deleteJob, getDb, listClipsForJob, listJobs } from "../db/client.js";
import { clipsDir, sourcesDir, uploadsDir } from "../lib/paths.js";

const RUNNING = new Set(["queued", "fetching_source", "analyzing", "clipping"]);

// Only files inside the data folders are removed, whatever path the database holds.
function ownedFile(filePath) {
  if (!filePath) return null;
  const resolved = path.resolve(filePath);
  const inside = [clipsDir(), sourcesDir(), uploadsDir()].some(
    (dir) => path.dirname(resolved) === path.resolve(dir),
  );
  return inside ? resolved : null;
}

function fileSize(filePath) {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
}

/** The sandbox packs this run would delete, with their files and sizes. */
export async function findPrunable({ olderThanDays = null, now = Date.now() } = {}) {
  const cutoff = olderThanDays === null ? null : Math.floor(now / 1000) - olderThanDays * 86400;
  const jobs = (await listJobs({ includeSandbox: true })).filter(
    (job) => job.sandbox && !RUNNING.has(job.status) && (cutoff === null || job.createdAt < cutoff),
  );
  const packs = [];
  for (const job of jobs) {
    const clips = await listClipsForJob(job.id);
    const files = [job.sourceVideoPath, ...clips.map((clip) => clip.videoPath)].map(ownedFile).filter(Boolean);
    packs.push({
      id: job.id,
      title: job.sourceTitle,
      sourceType: job.sourceType,
      createdAt: job.createdAt,
      files,
      bytes: files.reduce((sum, file) => sum + fileSize(file), 0),
    });
  }
  return packs;
}

export async function prune({ expect, olderThanDays = null } = {}) {
  const packs = await findPrunable({ olderThanDays });
  if (packs.length !== expect) {
    throw new Error(`Found ${packs.length} test packs, expected ${expect}. Nothing deleted; run a dry run first.`);
  }
  let files = 0;
  let bytes = 0;
  for (const pack of packs) {
    for (const file of pack.files) {
      const size = fileSize(file);
      try {
        fs.rmSync(file, { force: true });
        files += 1;
        bytes += size;
      } catch (error) {
        console.warn(`Could not delete ${file}: ${error instanceof Error ? error.message : error}`);
      }
    }
    await deleteJob(pack.id);
  }
  return { packs: packs.length, files, bytes };
}

function megabytes(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(0)} MB`;
}

function wib(unixSec) {
  return new Date((unixSec + 7 * 3600) * 1000).toISOString().replace("T", " ").slice(0, 16);
}

async function main() {
  const args = process.argv.slice(2);
  const value = (name) => args.find((arg) => arg.startsWith(`--${name}=`))?.split("=")[1];
  const olderThanDays = value("older-than") === undefined ? null : Number(value("older-than"));
  if (olderThanDays !== null && !(olderThanDays >= 0)) throw new Error("--older-than needs a number of days");
  const db = await getDb();

  const packs = await findPrunable({ olderThanDays });
  const total = Number((await db.execute("SELECT COUNT(*) AS n FROM jobs")).rows[0].n);
  const bytes = packs.reduce((sum, pack) => sum + pack.bytes, 0);
  const byType = packs.reduce((counts, pack) => ({ ...counts, [pack.sourceType]: (counts[pack.sourceType] ?? 0) + 1 }), {});

  console.log(`Packs in the database: ${total}`);
  console.log(
    `Test packs to delete${olderThanDays === null ? "" : ` (older than ${olderThanDays} days)`}: ${packs.length} ${JSON.stringify(byType)}`,
  );
  if (packs.length > 0) {
    const times = packs.map((pack) => pack.createdAt).sort((a, b) => a - b);
    console.log(`  created ${wib(times[0])} to ${wib(times.at(-1))} WIB`);
  }
  console.log(`  files: ${packs.reduce((sum, pack) => sum + pack.files.length, 0)}, ${megabytes(bytes)}`);
  for (const pack of packs.filter((item) => item.sourceType !== "fixture")) {
    console.log(`    ${wib(pack.createdAt)}  ${pack.sourceType}  ${pack.title.slice(0, 60)}`);
  }

  if (!args.includes("--apply")) {
    console.log(`Dry run: nothing deleted. To delete them for good, run again with --apply --expect=${packs.length}`);
    db.close();
    return;
  }

  const expect = Number(value("expect"));
  if (!Number.isInteger(expect)) throw new Error("--apply needs --expect=<count from the dry run>");
  const result = await prune({ expect, olderThanDays });
  console.log(`Deleted ${result.packs} test packs and ${result.files} files (${megabytes(result.bytes)}).`);
  db.close();
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}

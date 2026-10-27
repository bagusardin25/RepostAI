import fs from "node:fs";

const MB = 1024 * 1024;

/** Free and total bytes on the disk that holds `dir`, or nulls when the platform cannot say. */
export function freeBytes(dir) {
  try {
    const stats = fs.statfsSync(dir);
    return { free: stats.bavail * stats.bsize, total: stats.blocks * stats.bsize };
  } catch {
    return { free: null, total: null };
  }
}

/** Disk space for the health check, in whole megabytes. */
export function diskSpace(dir) {
  const { free, total } = freeBytes(dir);
  return {
    freeMB: free === null ? null : Math.floor(free / MB),
    totalMB: total === null ? null : Math.floor(total / MB),
  };
}

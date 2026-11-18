import { createHash } from "node:crypto";

// Replaces mind-turns.js: the same guarantees (HIGH before LOW, a stuck pack stops waiting, identical
// requests share one call, demo answers are saved) without the old agent platform conversation parts.

export const HIGH = 0;
export const LOW = 1;

/** Runs at most `max` tasks at once; HIGH tasks go ahead of LOW tasks that are still waiting. */
export function createPriorityLimiter(max = 3) {
  const limit = Math.max(1, Math.floor(Number(max)) || 1);
  const lanes = [[], []];
  let active = 0;

  function pump() {
    while (active < limit) {
      const item = lanes[HIGH].shift() ?? lanes[LOW].shift();
      if (!item) return;
      active += 1;
      Promise.resolve()
        .then(item.task)
        .then(item.resolve, item.reject)
        .finally(() => {
          active -= 1;
          pump();
        });
    }
  }

  function run(task, priority = LOW) {
    return new Promise((resolve, reject) => {
      lanes[priority === HIGH ? HIGH : LOW].push({ task, resolve, reject });
      pump();
    });
  }

  run.stats = () => ({ active, waiting: lanes[HIGH].length + lanes[LOW].length, limit });
  return run;
}

/** Stable hash of anything JSON-like; object keys keep the order the caller built them in. */
export function promptKey(parts) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** `store`: { get(key) -> string | null, set(key, string) }. Values are JSON-encoded here. */
export function createSavedAnswers(store) {
  return {
    async get(key) {
      const raw = await store.get(key);
      if (!raw) return null;
      try {
        return JSON.parse(raw);
      } catch {
        return null;
      }
    },
    async set(key, value) {
      await store.set(key, JSON.stringify(value));
    },
  };
}

// A call needs time to start, think and answer. With less left than this it is skipped rather than
// sent for a caller that has already stopped waiting.
export const MIN_RUN_MS = 15_000;

/**
 * Runs Claude work through the limiter. Identical keys already in flight share one run. With `reuseSaved`
 * a key answered before returns its saved answer without a run. With `waitMs` the caller waits at most
 * that long in total, queue included: its run only gets the time left (`{ signal, timeoutMs }`), and is
 * skipped when it would start with less than `minRunMs`.
 *
 * `ask(key, task, options)` resolves `{ value, saved }`, or `null` when the budget ran out.
 */
export function createAsker({ limiter, saved, minRunMs = MIN_RUN_MS }) {
  const inflight = new Map();

  return async function ask(key, task, { priority = LOW, timeoutMs, waitMs, reuseSaved = false, accept } = {}) {
    const deadline = waitMs ? Date.now() + waitMs : null;
    if (reuseSaved && saved) {
      const value = await saved.get(key);
      if (value != null && (!accept || accept(value))) return { value, saved: true };
    }
    if (!inflight.has(key)) {
      const run = async () => {
        const left = deadline ? deadline - Date.now() : null;
        if (deadline && left < minRunMs) {
          console.warn("Claude call skipped, its caller stopped waiting in the queue");
          return null;
        }
        const controller = new AbortController();
        const budget = Math.min(timeoutMs ?? Number.POSITIVE_INFINITY, left ?? Number.POSITIVE_INFINITY);
        const timer = Number.isFinite(budget) ? setTimeout(() => controller.abort(), budget) : null;
        try {
          return await task({ signal: controller.signal, timeoutMs: Number.isFinite(budget) ? budget : undefined });
        } finally {
          if (timer) clearTimeout(timer);
        }
      };
      const pending = limiter(run, priority)
        .then(async (value) => {
          if (value != null && reuseSaved && saved) {
            try {
              await saved.set(key, value);
            } catch (error) {
              console.warn("Could not save the Claude answer", error);
            }
          }
          return value;
        })
        .finally(() => inflight.delete(key));
      inflight.set(key, pending);
    }
    const shared = inflight.get(key);
    const value = await (deadline ? within(shared, deadline - Date.now()) : shared);
    return value != null ? { value, saved: false } : null;
  };
}

/** Settles like `promise`, or resolves null once `ms` have passed. */
export function within(promise, ms) {
  let timer;
  const expired = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), Math.max(0, ms));
  });
  return Promise.race([promise, expired]).finally(() => clearTimeout(timer));
}

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createAsker, createPriorityLimiter, createSavedAnswers, HIGH, LOW, promptKey, within } from "./queue.js";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe("priority limiter", () => {
  it("runs one task at a time with a limit of 1 and lets HIGH jump waiting LOW tasks", async () => {
    const run = createPriorityLimiter(1);
    const order = [];
    let active = 0;
    let peak = 0;
    const task = (name) => async () => {
      active += 1;
      peak = Math.max(peak, active);
      order.push(name);
      await wait(5);
      active -= 1;
    };
    await Promise.all([run(task("review-1"), LOW), run(task("review-2"), LOW), run(task("plan"), HIGH)]);
    assert.equal(peak, 1);
    assert.deepEqual(order, ["review-1", "plan", "review-2"]);
  });

  it("runs up to the limit at once", async () => {
    const run = createPriorityLimiter(3);
    let active = 0;
    let peak = 0;
    const task = async () => {
      active += 1;
      peak = Math.max(peak, active);
      await wait(10);
      active -= 1;
    };
    await Promise.all(Array.from({ length: 8 }, () => run(task, LOW)));
    assert.equal(peak, 3);
  });

  it("starts waiting HIGH tasks before waiting LOW tasks when a slot frees", async () => {
    const run = createPriorityLimiter(2);
    const started = [];
    const task = (name, ms) => async () => {
      started.push(name);
      await wait(ms);
    };
    await Promise.all([
      run(task("a", 20), LOW),
      run(task("b", 20), LOW),
      run(task("low", 1), LOW),
      run(task("high", 1), HIGH),
    ]);
    assert.deepEqual(started, ["a", "b", "high", "low"]);
  });

  it("keeps going after a failed task", async () => {
    const run = createPriorityLimiter(1);
    const failed = run(async () => {
      throw new Error("boom");
    });
    const next = run(async () => "ok");
    await assert.rejects(failed, /boom/);
    assert.equal(await next, "ok");
  });

  it("treats a bad limit as 1 and reports its stats", async () => {
    const run = createPriorityLimiter(0);
    assert.equal(run.stats().limit, 1);
    const first = run(() => wait(10));
    const second = run(async () => 1);
    assert.deepEqual(run.stats(), { active: 1, waiting: 1, limit: 1 });
    await Promise.all([first, second]);
    assert.deepEqual(run.stats(), { active: 0, waiting: 0, limit: 1 });
  });
});

describe("promptKey and saved answers", () => {
  it("hashes equal parts to equal keys and different parts to different keys", () => {
    assert.equal(promptKey(["a", { b: 1 }]), promptKey(["a", { b: 1 }]));
    assert.notEqual(promptKey(["a", { b: 1 }]), promptKey(["a", { b: 2 }]));
    assert.match(promptKey("x"), /^[0-9a-f]{64}$/);
  });

  it("stores objects as JSON and returns null for missing or corrupt rows", async () => {
    const map = new Map();
    const saved = createSavedAnswers({ get: async (key) => map.get(key) ?? null, set: async (key, value) => map.set(key, value) });
    await saved.set("k", { clips: [1, 2] });
    assert.deepEqual(await saved.get("k"), { clips: [1, 2] });
    assert.equal(await saved.get("missing"), null);
    map.set("bad", "{not json");
    assert.equal(await saved.get("bad"), null);
  });
});

function memorySaved() {
  const map = new Map();
  return { map, saved: createSavedAnswers({ get: async (key) => map.get(key) ?? null, set: async (key, value) => map.set(key, value) }) };
}

describe("createAsker", () => {
  it("shares one run between identical keys in flight", async () => {
    let runs = 0;
    const ask = createAsker({ limiter: createPriorityLimiter(3), saved: memorySaved().saved });
    const task = async () => {
      runs += 1;
      await wait(10);
      return { answer: 1 };
    };
    const answers = await Promise.all([ask("same", task), ask("same", task), ask("same", task)]);
    assert.equal(runs, 1);
    assert.deepEqual(answers, Array(3).fill({ value: { answer: 1 }, saved: false }));
  });

  it("saves answers for reuse and serves them without a new run, only for an identical key", async () => {
    let runs = 0;
    const ask = createAsker({ limiter: createPriorityLimiter(1), saved: memorySaved().saved });
    const task = async () => {
      runs += 1;
      return { clips: runs };
    };
    assert.deepEqual(await ask("sample", task, { reuseSaved: true }), { value: { clips: 1 }, saved: false });
    assert.deepEqual(await ask("sample", task, { reuseSaved: true }), { value: { clips: 1 }, saved: true });
    assert.equal(runs, 1);
    await ask("other sample or style", task, { reuseSaved: true });
    assert.equal(runs, 2, "a different key still runs");
  });

  it("does not save answers unless reuse was asked for", async () => {
    const { map, saved } = memorySaved();
    const ask = createAsker({ limiter: createPriorityLimiter(1), saved });
    await ask("review", async () => ({ ok: 1 }));
    assert.equal(map.size, 0);
  });

  it("ignores a saved answer the caller no longer accepts", async () => {
    let runs = 0;
    const ask = createAsker({ limiter: createPriorityLimiter(1), saved: memorySaved().saved });
    const task = async () => {
      runs += 1;
      return runs === 1 ? { old: true } : { clips: [] };
    };
    await ask("p", task, { reuseSaved: true });
    const second = await ask("p", task, { reuseSaved: true, accept: (value) => Array.isArray(value.clips) });
    assert.deepEqual(second, { value: { clips: [] }, saved: false });
    assert.equal(runs, 2);
  });

  it("returns null when the run gets no answer", async () => {
    const ask = createAsker({ limiter: createPriorityLimiter(1), saved: memorySaved().saved });
    assert.equal(await ask("x", async () => null, { reuseSaved: true }), null);
  });

  it("stops waiting at waitMs, queue included, and never starts the skipped run", async () => {
    const started = [];
    const ask = createAsker({ limiter: createPriorityLimiter(1), saved: memorySaved().saved, minRunMs: 10 });
    const run = (name, ms) => async () => {
      started.push(name);
      await wait(ms);
      return { name };
    };
    const first = ask("pack 1", run("pack 1", 200), { priority: HIGH });
    const began = Date.now();
    const second = await ask("pack 2", run("pack 2", 1), { priority: HIGH, waitMs: 30 });
    assert.equal(second, null);
    assert.ok(Date.now() - began < 150, "pack 2 did not wait for pack 1");
    assert.deepEqual(await first, { value: { name: "pack 1" }, saved: false });
    await wait(5);
    assert.deepEqual(started, ["pack 1"]);
  });

  it("gives a run only the time its caller has left, and an abort signal that fires then", async () => {
    let given = null;
    const ask = createAsker({ limiter: createPriorityLimiter(1), saved: memorySaved().saved });
    await ask("pack", async ({ timeoutMs }) => {
      given = timeoutMs;
      return { ok: 1 };
    }, { priority: HIGH, timeoutMs: 180_000, waitMs: 120_000 });
    assert.ok(given > 119_000 && given <= 120_000, `run got ${given}ms`);

    const quick = createAsker({ limiter: createPriorityLimiter(1), minRunMs: 1 });
    const seen = await quick("slow", ({ signal }) => new Promise((resolve) => signal.addEventListener("abort", () => resolve({ aborted: true }))), { timeoutMs: 20 });
    assert.deepEqual(seen.value, { aborted: true });
  });

  it("gives no timeout when neither a wait budget nor a task timeout is set", async () => {
    let given = "unset";
    const ask = createAsker({ limiter: createPriorityLimiter(1) });
    await ask("k", async ({ timeoutMs }) => {
      given = timeoutMs;
      return { ok: 1 };
    });
    assert.equal(given, undefined);
  });

  it("propagates a failed run to every waiter and lets the same key run again", async () => {
    let runs = 0;
    const ask = createAsker({ limiter: createPriorityLimiter(1) });
    const task = async () => {
      runs += 1;
      if (runs === 1) throw new Error("claude down");
      return { ok: true };
    };
    await assert.rejects(ask("k", task), /claude down/);
    assert.deepEqual(await ask("k", task), { value: { ok: true }, saved: false });
  });
});

describe("within", () => {
  it("resolves null when the promise is slower than the budget, else its value", async () => {
    assert.equal(await within(wait(50).then(() => "late"), 5), null);
    assert.equal(await within(Promise.resolve("fast"), 50), "fast");
  });
});

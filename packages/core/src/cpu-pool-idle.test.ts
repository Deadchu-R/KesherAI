import { test } from "node:test";
import assert from "node:assert/strict";
import { CpuPool, type CpuRole, type PoolSettings } from "./cpu-pool.js";

/**
 * A fake clock with timers that fire when the clock passes them (Roee, 7.12: a model stays on X minutes after its last
 * use, every use slides the timer, and it unloads when the timer runs out).
 */
function clock() {
  let now = 0;
  let id = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    setTimer: (fn: () => void, ms: number) => (timers.set(++id, { at: now + ms, fn }), id),
    clearTimer: (t: unknown) => void timers.delete(t as number),
    /** Moves the clock on, firing the timers that come due. */
    advance(ms: number) {
      now += ms;
      for (const [k, t] of [...timers]) {
        if (t.at <= now) {
          timers.delete(k);
          t.fn();
        }
      }
    },
    pending: () => timers.size,
  };
}

const flush = () => new Promise((r) => setImmediate(r));
const MIN = 60_000;

function makePool(rss: Partial<Record<CpuRole, number>> = {}, over: Partial<PoolSettings> = {}) {
  const c = clock();
  const calls: string[] = [];
  const settings: PoolSettings = { maxGenerating: 2, ramBudgetMb: 8000, idleMinutes: { gate: 5, chat: 5, watchdog: 10, translator: 5, embeddings: 5 }, ...over };
  const pool = new CpuPool({
    engine: { load: async (role) => void calls.push(`load ${role}`), unload: async (role) => void calls.push(`unload ${role}`) },
    spec: (role) => ({ file: `/m/${role}.gguf`, ramMb: 1800 }),
    settings: () => settings,
    cores: 16,
    now: c.now,
    setTimer: c.setTimer,
    clearTimer: c.clearTimer,
    rssMb: (role) => rss[role],
  });
  return { pool, c, calls, settings };
}

/** A job that runs until the test ends it. */
function held() {
  let end!: () => void;
  const done = new Promise<void>((r) => (end = r));
  return { end, job: async () => done };
}

test("off by default: nothing is loaded until a job needs it", () => {
  const { pool, calls } = makePool();
  assert.equal(pool.active, false);
  assert.deepEqual(calls, []);
});

test("a long job: the idle timer starts when it ends, not when it started", async () => {
  const { pool, c, calls } = makePool();
  const h = held();
  const run = pool.run("chat", h.job);
  await flush();
  assert.equal(c.pending(), 0, "no idle timer while the job runs");
  c.advance(20 * MIN);
  await flush();
  assert.ok(!calls.includes("unload chat"), "a 20-minute job is never cut off by a 5-minute idle");
  h.end();
  await run;
  c.advance(4 * MIN);
  await flush();
  assert.ok(!calls.includes("unload chat"), "4 minutes after the end: still loaded");
  c.advance(1 * MIN);
  await flush();
  assert.ok(calls.includes("unload chat"), "5 minutes after the end: unloaded");
});

test("every use slides the timer; queued jobs keep the model only while they run", async () => {
  const { pool, c, calls } = makePool({}, { maxGenerating: 1 });
  const a = held();
  const b = held();
  const ra = pool.run("chat", a.job);
  const rb = pool.run("chat", b.job); // waits behind a
  await flush();
  c.advance(3 * MIN);
  a.end();
  await ra;
  await flush();
  // b started as a ended: no timer while it runs.
  assert.equal(c.pending(), 0);
  c.advance(10 * MIN);
  b.end();
  await rb;
  c.advance(4 * MIN);
  await pool.run("chat", async () => undefined); // one more use at 4 minutes slides it again
  c.advance(4 * MIN);
  await flush();
  assert.ok(!calls.includes("unload chat"));
  c.advance(1 * MIN);
  await flush();
  assert.deepEqual(calls, ["load chat", "unload chat"], "loaded once, unloaded once, 5 minutes after the last use");
});

test("the real memory counts: a swollen idle model is unloaded, a busy one never", async () => {
  const rss: Partial<Record<CpuRole, number>> = { chat: 7300 };
  const { pool, calls } = makePool(rss);
  const h = held();
  const run = pool.run("chat", h.job);
  await flush();
  assert.equal(pool.status().roles.find((r) => r.role === "chat")?.rssMb, 7300);
  assert.equal(pool.status().ramUsedMb, 7300, "the budget counts the real 7.3 GB, not the 1.8 GB estimate");
  assert.deepEqual(await pool.enforceBudget(), [], "busy: kept");
  h.end();
  await run;
  assert.deepEqual(await pool.enforceBudget(), ["chat"]);
  assert.ok(calls.includes("unload chat"));
});

test("over the budget by real memory: idle roles go, lowest first", async () => {
  const rss: Partial<Record<CpuRole, number>> = { chat: 2000, embeddings: 2500 };
  const { pool } = makePool(rss, { ramBudgetMb: 4000 });
  await pool.run("chat", async () => undefined);
  await pool.run("embeddings", async () => undefined);
  assert.deepEqual(await pool.enforceBudget(), ["embeddings"]);
  assert.equal(pool.status().roles.find((r) => r.role === "chat")?.state, "loaded");
});

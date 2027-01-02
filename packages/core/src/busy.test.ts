import assert from "node:assert/strict";
import test from "node:test";
import { JobQueue } from "./busy.js";

/** A promise the test resolves by hand. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open: () => void = () => undefined;
  const wait = new Promise<void>((r) => (open = r));
  return { wait, open };
}

/** Lets the queue's pending callbacks run. */
function tick(): Promise<void> {
  return new Promise((r) => setImmediate(r));
}

test("JobQueue runs at most the limit at once and starts the rest in order", async () => {
  const q = new JobQueue(2);
  const gates = [gate(), gate(), gate(), gate()];
  const started: number[] = [];
  let running = 0;
  let peak = 0;
  const runs = gates.map((g, i) =>
    q.run(`job-${i}`, async () => {
      started.push(i);
      running++;
      peak = Math.max(peak, running);
      await g.wait;
      running--;
      return i;
    }),
  );
  await tick();
  assert.deepEqual(started, [0, 1], "two jobs start, the rest wait");
  gates[0].open();
  await runs[0];
  await tick();
  assert.deepEqual(started, [0, 1, 2], "the next waiting job starts when a slot frees");
  gates[1].open();
  gates[2].open();
  gates[3].open();
  assert.deepEqual(await Promise.all(runs), [0, 1, 2, 3]);
  assert.deepEqual(started, [0, 1, 2, 3]);
  assert.equal(peak, 2, "never more than two at once");
});

test("JobQueue gives the same answer to the same key while it runs, and starts it once", async () => {
  const q = new JobQueue(2);
  const g = gate();
  let calls = 0;
  const job = async () => {
    calls++;
    await g.wait;
    return "answer";
  };
  const first = q.run("same", job);
  const second = q.run("same", job);
  assert.equal(second, first, "the same promise is returned");
  g.open();
  assert.equal(await first, "answer");
  assert.equal(await second, "answer");
  assert.equal(calls, 1, "the job starts only once");
});

test("JobQueue starts a new job for the same key after the last one finished", async () => {
  const q = new JobQueue(2);
  let calls = 0;
  const first = await q.run("again", async () => ++calls);
  const second = await q.run("again", async () => ++calls);
  assert.equal(first, 1);
  assert.equal(second, 2);
  assert.equal(calls, 2);
});

test("JobQueue frees the slot when a job throws", async () => {
  const q = new JobQueue(1);
  const failing = q.run("bad", async () => {
    throw new Error("boom");
  });
  const next = q.run("good", async () => "ok");
  await assert.rejects(failing, /boom/);
  assert.equal(await next, "ok", "the waiting job starts after the failure");
});

test("JobQueue with limit 0 runs one job at a time", async () => {
  const q = new JobQueue(0);
  const g = [gate(), gate()];
  const started: number[] = [];
  const runs = g.map((x, i) =>
    q.run(`zero-${i}`, async () => {
      started.push(i);
      await x.wait;
      return i;
    }),
  );
  await tick();
  assert.deepEqual(started, [0], "only one job starts");
  g[0].open();
  await runs[0];
  await tick();
  assert.deepEqual(started, [0, 1]);
  g[1].open();
  assert.deepEqual(await Promise.all(runs), [0, 1]);
});

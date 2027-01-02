import { test } from "node:test";
import assert from "node:assert/strict";
import { JobQueue, currentBusy, withBusy } from "./busy.js";

/** A promise the test settles by hand. */
function gate<T = void>(): { promise: Promise<T>; open: (v: T) => void; fail: (e: unknown) => void } {
  let open!: (v: T) => void;
  let fail!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    open = res;
    fail = rej;
  });
  return { promise, open, fail };
}

const tick = () => new Promise<void>((r) => setImmediate(r));

test("JobQueue never runs more jobs at once than its limit", async () => {
  const q = new JobQueue(2);
  let active = 0;
  let peak = 0;
  const gates = [0, 1, 2, 3, 4].map(() => gate());
  const runs = gates.map((g, i) =>
    q.run("job-" + i, async () => {
      active++;
      peak = Math.max(peak, active);
      await g.promise;
      active--;
      return i;
    }),
  );
  await tick();
  assert.equal(active, 2, "only two jobs start while the limit is 2");
  for (const g of gates) {
    g.open();
    await tick();
  }
  assert.deepEqual(await Promise.all(runs), [0, 1, 2, 3, 4]);
  assert.equal(peak, 2);
});

test("a second run with the same key while the first runs shares its answer and does not run twice", async () => {
  const q = new JobQueue(4);
  let calls = 0;
  const g = gate<string>();
  const job = () => {
    calls++;
    return g.promise;
  };
  const first = q.run("mesh-1", job);
  const second = q.run("mesh-1", job);
  assert.equal(first, second, "the same key gives back the running promise");
  g.open("done");
  assert.equal(await first, "done");
  assert.equal(await second, "done");
  assert.equal(calls, 1);
});

test("a job that throws frees its slot so the next waiting job starts", async () => {
  const q = new JobQueue(1);
  const failing = gate();
  const bad = q.run("bad", () => failing.promise);
  let startedNext = false;
  const next = q.run("next", async () => {
    startedNext = true;
    return "ok";
  });
  await tick();
  assert.equal(startedNext, false, "the second job waits while the first holds the only slot");
  failing.fail(new Error("boom"));
  await assert.rejects(bad, /boom/);
  assert.equal(await next, "ok");
  assert.equal(startedNext, true);
});

test("withBusy sets currentBusy during the job and clears it after", async () => {
  const note = { en: "Reading the level", he: "קורא את השלב" };
  assert.equal(currentBusy(), undefined);
  const result = await withBusy(note, async () => {
    assert.deepEqual(currentBusy(), note);
    return 42;
  });
  assert.equal(result, 42);
  assert.equal(currentBusy(), undefined);
});

test("withBusy clears currentBusy when the job throws", async () => {
  const note = { en: "Exporting", he: "מייצא" };
  await assert.rejects(
    withBusy(note, async () => {
      assert.deepEqual(currentBusy(), note);
      throw new Error("failed");
    }),
    /failed/,
  );
  assert.equal(currentBusy(), undefined);
});

test("JobQueue starts a new job for the same key after the last one finished", async () => {
  const q = new JobQueue(2);
  let calls = 0;
  assert.equal(await q.run("again", async () => ++calls), 1);
  assert.equal(await q.run("again", async () => ++calls), 2);
});

test("JobQueue with limit 0 runs one job at a time", async () => {
  const q = new JobQueue(0);
  const first = gate();
  let startedSecond = false;
  const a = q.run("zero-a", () => first.promise);
  const b = q.run("zero-b", async () => {
    startedSecond = true;
  });
  await tick();
  assert.equal(startedSecond, false);
  first.open();
  await Promise.all([a, b]);
  assert.equal(startedSecond, true);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { lastAnswer } from "./last-answer.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("lastAnswer: waits within waitMs on cold start and returns value with its time", async () => {
  let t = 1000;
  let calls = 0;
  const get = lastAnswer(
    async () => {
      calls++;
      t = 1020;
      return "v1";
    },
    { waitMs: 200, maxAgeMs: 5000, now: () => t },
  );

  assert.deepEqual(await get(), { ready: true, value: "v1", at: 1020 });
  assert.equal(calls, 1);

  t = 6019;
  assert.deepEqual(await get(), { ready: true, value: "v1", at: 1020 });
  assert.equal(calls, 1, "still fresh before maxAgeMs");
});

test("lastAnswer: returns measuring after waitMs when cold read is slow, then serves kept value", async () => {
  let t = 100;
  let calls = 0;
  const pending = deferred<string>();
  const get = lastAnswer(
    () => {
      calls++;
      return pending.promise;
    },
    { waitMs: 20, maxAgeMs: 1000, now: () => t },
  );

  assert.deepEqual(await get(), { ready: false, measuring: true });
  assert.equal(calls, 1);

  t = 180;
  pending.resolve("ready-now");
  await new Promise((r) => setTimeout(r, 10));

  assert.deepEqual(await get(), { ready: true, value: "ready-now", at: 180 });
  assert.equal(calls, 1);
});

test("lastAnswer: waitMs <= 0 returns measuring immediately while starting one load", async () => {
  let t = 50;
  let calls = 0;
  const pending = deferred<number>();
  const get = lastAnswer(
    () => {
      calls++;
      return pending.promise;
    },
    { waitMs: 0, maxAgeMs: 1000, now: () => t },
  );

  const [a, b] = await Promise.all([get(), get()]);
  assert.deepEqual(a, { ready: false, measuring: true });
  assert.deepEqual(b, { ready: false, measuring: true });
  assert.equal(calls, 1);

  t = 60;
  pending.resolve(42);
  await new Promise((r) => setTimeout(r, 10));

  assert.deepEqual(await get(), { ready: true, value: 42, at: 60 });
});

test("lastAnswer: returns old value immediately when stale and refreshes behind it (one load at a time)", async () => {
  let t = 0;
  let calls = 0;
  const refreshes = [deferred<string>(), deferred<string>()];
  const get = lastAnswer(
    () => {
      calls++;
      if (calls === 1) return Promise.resolve("old");
      const d = refreshes[calls - 2];
      assert.ok(d);
      return d.promise;
    },
    { waitMs: 100, maxAgeMs: 500, now: () => t },
  );

  assert.deepEqual(await get(), { ready: true, value: "old", at: 0 });
  assert.equal(calls, 1);

  t = 500;
  assert.deepEqual(await get(), { ready: true, value: "old", at: 0 });
  assert.deepEqual(await get(), { ready: true, value: "old", at: 0 });
  assert.equal(calls, 2, "concurrent stale reads share one refresh");

  t = 700;
  refreshes[0]!.resolve("new");
  await new Promise((r) => setTimeout(r, 10));

  assert.deepEqual(await get(), { ready: true, value: "new", at: 700 });
  assert.equal(calls, 2, "fresh after refresh completed");
});

test("lastAnswer: background refresh failure keeps the old value and retries later", async () => {
  let t = 0;
  let calls = 0;
  const get = lastAnswer(
    async () => {
      calls++;
      if (calls === 1) return "stable";
      if (calls === 2) throw new Error("boom");
      return "recovered";
    },
    { waitMs: 100, maxAgeMs: 100, now: () => t },
  );

  assert.deepEqual(await get(), { ready: true, value: "stable", at: 0 });

  t = 100;
  assert.deepEqual(await get(), { ready: true, value: "stable", at: 0 });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls, 2);

  // Old value is preserved after failure, and next call triggers a retry.
  t = 101;
  assert.deepEqual(await get(), { ready: true, value: "stable", at: 0 });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls, 3);

  t = 200;
  assert.deepEqual(await get(), { ready: true, value: "recovered", at: 101 });
});

test("lastAnswer: concurrent cold callers share one load and cold failure allows retry", async () => {
  let t = 10;
  let calls = 0;
  const first = deferred<string>();
  const get = lastAnswer(
    () => {
      calls++;
      if (calls === 1) return first.promise;
      if (calls === 2) throw new Error("sync boom");
      return Promise.resolve("ok");
    },
    { waitMs: 200, maxAgeMs: 1000, now: () => t },
  );

  const p1 = get();
  const p2 = get();
  assert.equal(calls, 1);

  first.reject(new Error("cold fail"));
  const settled = await Promise.allSettled([p1, p2]);
  assert.deepEqual(
    settled.map((r) => r.status),
    ["rejected", "rejected"],
  );

  await assert.rejects(() => get(), /sync boom/);
  assert.equal(calls, 2);

  t = 25;
  assert.deepEqual(await get(), { ready: true, value: "ok", at: 25 });
  assert.equal(calls, 3);
});

test("lastAnswer: failure after waitMs elapsed does not leak an unhandled rejection and retries", async () => {
  let t = 0;
  let calls = 0;
  const slow = deferred<string>();
  const get = lastAnswer(
    () => {
      calls++;
      if (calls === 1) return slow.promise;
      return Promise.resolve("second");
    },
    { waitMs: 20, maxAgeMs: 1000, now: () => t },
  );

  assert.deepEqual(await get(), { ready: false, measuring: true });
  slow.reject(new Error("late fail"));
  await new Promise((r) => setTimeout(r, 10));

  t = 50;
  assert.deepEqual(await get(), { ready: true, value: "second", at: 50 });
  assert.equal(calls, 2);
});

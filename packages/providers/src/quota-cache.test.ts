import { test } from "node:test";
import assert from "node:assert/strict";
import { QuotaCache } from "./quota-cache.js";

test("returns a fresh reading without calling the reader again inside the TTL", async () => {
  let calls = 0;
  let now = 1_000;
  const c = new QuotaCache({ now: () => now, read: async () => { calls++; return { v: calls }; } });
  const a = await c.get(100);
  const b = await c.get(100);
  assert.deepEqual(a, { v: 1 });
  assert.equal(b, a);
  assert.equal(calls, 1);
});

test("re-reads after the TTL passes", async () => {
  let calls = 0;
  let now = 1_000;
  const c = new QuotaCache({ now: () => now, read: async () => { calls++; return { v: calls }; } });
  await c.get(100);
  now += 101;
  const b = await c.get(100);
  assert.deepEqual(b, { v: 2 });
  assert.equal(calls, 2);
});

test("keeps the previous value when the reader fails", async () => {
  let fail = false;
  const c = new QuotaCache({ now: () => 1_000, read: async () => (fail ? undefined : { ok: true }) });
  await c.get(0);
  fail = true;
  const v = await c.get(0);
  assert.deepEqual(v, { ok: true });
});

test("concurrent callers share one in-flight read", async () => {
  let calls = 0;
  const c = new QuotaCache({
    now: () => 1_000,
    read: async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 5));
      return { v: calls };
    },
  });
  const [a, b] = await Promise.all([c.get(100), c.get(100)]);
  assert.equal(a, b);
  assert.equal(calls, 1);
});

test("peek returns the last successful reading even when stale", async () => {
  const c = new QuotaCache({ now: () => 1_000, read: async () => ({ v: 7 }) });
  assert.equal(c.peek(), undefined);
  await c.get(100);
  assert.deepEqual(c.peek()?.value, { v: 7 });
});

test("clear drops the cached value", async () => {
  let calls = 0;
  const c = new QuotaCache({ now: () => 1_000, read: async () => { calls++; return { v: calls }; } });
  await c.get(100);
  c.clear();
  await c.get(100);
  assert.equal(calls, 2);
});
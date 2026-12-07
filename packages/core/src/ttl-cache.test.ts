import { test } from "node:test";
import assert from "node:assert/strict";
import { ttlCached } from "./ttl-cache.js";
import { idleWithFloor } from "./cpu-pool.js";

test("ttlCached: the reader runs once per TTL, again after it, and clear() forgets the answer", async () => {
  let t = 0;
  let calls = 0;
  const get = ttlCached(async () => ++calls, 1000, () => t);
  assert.equal(await get(), 1);
  t = 999;
  assert.equal(await get(), 1, "still kept");
  t = 1000;
  assert.equal(await get(), 2, "the TTL passed");
  get.clear();
  assert.equal(await get(), 3);
});

test("ttlCached: callers at the same moment share one run; a failure is not kept", async () => {
  let calls = 0;
  let fail = true;
  const get = ttlCached(async () => {
    calls++;
    await new Promise((r) => setTimeout(r, 5));
    if (fail) throw new Error("no");
    return "ok";
  }, 60_000);
  const both = await Promise.allSettled([get(), get()]);
  assert.equal(calls, 1);
  assert.deepEqual(both.map((r) => r.status), ["rejected", "rejected"]);
  fail = false;
  assert.equal(await get(), "ok", "the next call tries again");
  assert.equal(calls, 2);
});

test("ttlCached: the TTL may depend on the answer (nothing found is asked again sooner)", async () => {
  let t = 0;
  let calls = 0;
  const get = ttlCached(async () => (++calls === 1 ? "" : "found"), (v) => (v ? 10_000 : 100), () => t);
  assert.equal(await get(), "");
  t = 100;
  assert.equal(await get(), "found");
  t = 5000;
  assert.equal(await get(), "found");
  assert.equal(calls, 2);
});

test("idleWithFloor: 0 stays 'never unload', anything else is at least the floor (1 minute, the watchdog's 10)", () => {
  assert.equal(idleWithFloor(0), 0);
  assert.equal(idleWithFloor(1), 1);
  assert.equal(idleWithFloor(3), 3);
  assert.equal(idleWithFloor(1, 10), 10);
  assert.equal(idleWithFloor(0, 10), 0);
  assert.equal(idleWithFloor(45), 45);
});

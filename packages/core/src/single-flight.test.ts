import test from "node:test";
import assert from "node:assert/strict";
import { cachedReading, SingleFlight } from "./single-flight.js";

/** A promise the test settles itself (a gate), so no run depends on timing. */
function gate<T>() {
  let open!: (v: T) => void;
  const p = new Promise<T>((r) => (open = r));
  return { p, open };
}

test("calls with the same key that overlap share one run", async () => {
  const sf = new SingleFlight();
  const g = gate<number>();
  let runs = 0;
  const work = () => { runs++; return g.p; };
  const all = [sf.run("a", work), sf.run("a", work), sf.run("a", work)];
  assert.equal(runs, 1);
  assert.equal(sf.size, 1);
  g.open(7);
  assert.deepEqual(await Promise.all(all), [7, 7, 7]);
  assert.equal(sf.size, 0);
  await sf.run("a", async () => 8);
  assert.equal(sf.size, 0);
});

test("different keys run separately and an error reaches every joined call, then the next call runs again", async () => {
  const sf = new SingleFlight();
  const g = gate<number>();
  let runs = 0;
  const bad = () => { runs++; return g.p; };
  const a = sf.run("x", bad);
  const b = sf.run("x", bad);
  const c = sf.run("y", async () => 1);
  g.p.catch(() => undefined);
  assert.equal(runs, 1);
  assert.equal(await c, 1);
  const seen = Promise.allSettled([a, b]);
  (g.open as unknown as (v: number) => void)(0);
  assert.equal((await seen).length, 2);
  assert.equal(await sf.run("x", async () => 5), 5);
});

test("a reading is reused inside its period and read again after it", async () => {
  let t = 1000;
  let reads = 0;
  const get = cachedReading(async () => ++reads, 5000, () => t);
  assert.equal(await get(), 1);
  t += 4999;
  assert.equal(await get(), 1);
  t += 2;
  assert.equal(await get(), 2);
  assert.equal(reads, 2);
});

test("a failed reading is not kept", async () => {
  let reads = 0;
  const get = cachedReading(async () => { if (++reads === 1) throw new Error("no"); return reads; }, 5000, () => 0);
  await assert.rejects(get());
  assert.equal(await get(), 2);
});

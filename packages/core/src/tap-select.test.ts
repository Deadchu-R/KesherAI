import { test } from "node:test";
import assert from "node:assert/strict";
import { EmbeddingCache, coalesce, cropPlan } from "./tap-select.js";

test("the embedding cache keeps the most recently used pictures and makes one value per key", async () => {
  const c = new EmbeddingCache<number>(2);
  c.set("a", 1); c.set("b", 2); c.get("a"); c.set("c", 3);
  assert.equal(c.get("b"), undefined);
  assert.equal(c.get("a"), 1);
  let made = 0;
  assert.equal(await c.getOrMake("c", async () => { made++; return 9; }), 3);
  assert.equal(await c.getOrMake("d", async () => { made++; return 4; }), 4);
  assert.equal(made, 1);
  assert.equal(c.size, 2);
});

test("cropPlan grows the mask box, stays inside the picture and snaps to 8", () => {
  const r = cropPlan({ x: 100, y: 100, w: 50, h: 40 }, { w: 1000, h: 800 });
  assert.ok(r.x <= 100 && r.y <= 100 && r.x + r.w >= 150 && r.y + r.h >= 140);
  assert.equal(r.w % 8, 0);
  assert.equal(r.h % 8, 0);
  const edge = cropPlan({ x: 0, y: 0, w: 10, h: 10 }, { w: 64, h: 64 });
  assert.deepEqual(edge, { x: 0, y: 0, w: 64, h: 64 });
  const odd = cropPlan({ x: 90, y: 90, w: 10, h: 10 }, { w: 101, h: 101 });
  assert.ok(odd.x >= 0 && odd.x + odd.w <= 101);
});

test("coalesce runs one at a time and keeps only the newest waiting argument", async () => {
  const seen: number[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const f = coalesce<number>(async (n) => { seen.push(n); if (n === 1) await gate; });
  f(1); f(2); f(3);
  release();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(seen, [1, 3]);
});

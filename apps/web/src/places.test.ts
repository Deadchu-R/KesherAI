import test from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { matches, mergePlaces, nearby, place } from "./places";
import { drawTile, openRegion } from "./regionalTiles";

test("review preserves the saved position, tags, visit and reasons on repeat imports", () => {
  const a = place({ name: "Bay", lat: 32, lon: 35, tags: ["Sea"], tried: true, note: "Sunset" });
  const b = place({ name: "bay", lat: 32.001, lon: 35, tags: ["sea", "walk"], note: "Trail" });
  assert.ok(nearby(a, b));
  assert.ok(!nearby(a, { ...b, name: "Cafe" }));
  assert.ok(!nearby(a, { ...b, lat: 33 }));
  assert.ok(nearby(a, { ...b, name: "Cafe", lat: 32 }));
  const merged = mergePlaces(a, b);
  assert.deepEqual(merged, { ...a, tags: ["sea", "walk"], note: "Sunset\nTrail" });
  assert.deepEqual(mergePlaces(merged, b), merged);
  assert.ok(matches(merged, "WALK", "tried"));
  assert.ok(!matches(merged, "walk", "new"));
  assert.ok(!matches(merged, "food", "tried"));
  assert.throws(() => place({ ...a, lat: 91 }));
  assert.throws(() => place({ ...a, tags: [false] }));
});

test("read a gzip vector tile through a PMTiles leaf directory and draw a path", async () => {
  const feature = [24, 2, 34, 6, 9, 0, 0, 10, 16, 16];
  const layer = [10, 5, ...new TextEncoder().encode("roads"), 18, feature.length, ...feature, 40, 8, 120, 2];
  const tile = gzipSync(Uint8Array.from([26, layer.length, ...layer]));
  const header = new Uint8Array(127);
  header.set(new TextEncoder().encode("PMTiles"));
  header.set([3, 127], 7);
  header[16] = 5;
  header[40] = 132;
  header[56] = 137;
  header.set([1, 2, 1, 1, 1], 97);
  const file = new Blob([header, Uint8Array.from([1, 2, 0, 5, 1, 1, 2, 1, tile.length, 1]), new Uint8Array(tile)]);
  const region = await openRegion(file);
  assert.equal((await region.tile(1, 0, 0)).length, 0);
  const points: number[][] = [];
  const ctx = { beginPath() {}, moveTo(...p: number[]) { points.push(p); },
    lineTo(...p: number[]) { points.push(p); }, stroke() {} };
  drawTile(ctx as unknown as CanvasRenderingContext2D, await region.tile(1, 0, 1));
  assert.deepEqual(points, [[0, 0], [1, 1]]);
  await assert.rejects(openRegion(new Blob([header.slice(0, 10)])));
});

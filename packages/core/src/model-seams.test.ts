import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { MAX_SEAMS, packSeams, unpackSeams } from "./model-seams.js";

type Page = { packSeams: typeof packSeams; unpackSeams: typeof unpackSeams; SEAMS_EXTRA: string; MAX_SEAMS: number; tapSeamPath(m: { positions: number[]; index: number[] }, first: number | null, p: number[]): { first?: number; keys?: string[]; error?: string } };
const page = (await import(pathToFileURL(join(import.meta.dirname, "../../../plugins/model-editor/ui/seam-store.js")).href)) as Page;

test("packSeams sorts, drops names that are not edges of the part, and unpackSeams gives the names back", () => {
  const packed = packSeams(["5|2", "1|3", "x", "2|2", "9|1"], 8, 36)!;
  assert.deepEqual(packed, { v: 1, n: 8, idx: 36, e: [1, 3, 2, 5] });
  assert.deepEqual(unpackSeams(packed, 8, 36).sort(), ["1|3", "2|5"]);
  assert.equal(packSeams([], 8, 36), undefined);
});

test("unpackSeams refuses seams made for other geometry and anything malformed", () => {
  const p = packSeams(["1|2"], 8, 36);
  assert.deepEqual(unpackSeams(p, 9, 36), []);
  assert.deepEqual(unpackSeams(p, 8, 30), []);
  for (const bad of [null, 5, "x", {}, { v: 2, n: 8, idx: 36, e: [1, 2] }, { v: 1, n: 8, idx: 36, e: [1] }, { v: 1, n: 8, idx: 36, e: [1.5, 2] }, { v: 1, n: 8, idx: 36, e: [1, 99] }, { v: 1, n: 8, idx: 36, e: [3, 3] }, { v: 1, n: 8, idx: 36, e: [-1, 2] }, { v: 1, n: 8, idx: 36, e: new Array(MAX_SEAMS * 2 + 2).fill(1) }]) assert.deepEqual(unpackSeams(bad, 8, 36), [], JSON.stringify(bad)?.slice(0, 40));
});

test("the page copy agrees with the core copy", () => {
  assert.equal(page.SEAMS_EXTRA, "kesherSeams");
  assert.equal(page.MAX_SEAMS, MAX_SEAMS);
  const keys = ["7|0", "3|4", "4|3", "2|9", "a|b"];
  assert.deepEqual(page.packSeams(keys, 8, 36), packSeams(keys, 8, 36));
  for (const raw of [packSeams(keys, 8, 36), { v: 1, n: 8, idx: 0, e: [0, 1, 2, 2, 3, 99] }, null, { v: 1, n: 8, idx: 36, e: [1] }]) {
    assert.deepEqual(page.unpackSeams(raw, 8, 36), unpackSeams(raw, 8, 36));
    assert.deepEqual(page.unpackSeams(raw, 8, 0), unpackSeams(raw, 8, 0));
  }
});

// A unit cube: eight corners, twelve triangles.
const cube = {
  positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1],
  index: [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5],
};

test("two taps make a seam path: the first picks the start, the second returns the edges between the two corners", () => {
  const a = page.tapSeamPath(cube, null, [0.05, 0.02, 0.01]);
  assert.equal(a.first, 0);
  const b = page.tapSeamPath(cube, a.first!, [0.02, 0.03, 0.97]);
  assert.deepEqual(b.keys, ["0|4"], "one edge up the side");
  assert.deepEqual(page.tapSeamPath(cube, 0, [0, 0, 0]), { error: "same" });
  assert.deepEqual(page.tapSeamPath({ positions: [], index: [] }, null, [0, 0, 0]), { error: "none" });
  const far = page.tapSeamPath(cube, 0, [1, 1, 1]);
  assert.ok(far.keys && far.keys.length >= 2, "the opposite corner is not one edge away");
});

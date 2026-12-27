import { test } from "node:test";
import assert from "node:assert/strict";
import { CursorTrail } from "./cursor-trail.js";

const line = (x: number) => [{ x: 0, y: 0 }, { x, y: 0 }];

test("CursorTrail: newer paths only, old ones dropped, a short ring, a restart reads again", () => {
  const t = new CursorTrail();
  t.add("move", line(0), 1000);
  assert.equal(t.since(0, 1000).seq, 0);
  t.add("move", line(5), 1000);
  t.add("drag", line(9), 3000);
  assert.deepEqual(t.since(0, 3500).paths.map((p) => p.kind), ["move", "drag"]);
  assert.deepEqual(t.since(1, 3500).paths.map((p) => p.seq), [2]);
  assert.deepEqual(t.since(0, 4500).paths.map((p) => p.seq), [2]);
  assert.deepEqual(t.since(99, 3500).paths.map((p) => p.seq), [1, 2]);
  for (let i = 1; i <= 12; i++) t.add("move", line(i), 5000);
  assert.equal(t.since(0, 5000).paths.length, 8);
  assert.equal(t.since(0, 5000).seq, 14);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { cursorTrailView } from "./cursor-trail.js";

test("cursorTrailView: a box around the paths, a dashed move, a solid drag, no scripts", () => {
  const v = cursorTrailView([
    { seq: 1, kind: "move", points: [{ x: 100, y: 200 }, { x: 300, y: 250 }] },
    { seq: 2, kind: "drag", points: [{ x: 300, y: 250 }, { x: 50, y: 400 }] },
  ])!;
  assert.deepEqual(v.bounds, { x: 26, y: 176, width: 298, height: 248 });
  assert.match(v.html, /M74 24 L274 74" [^>]*stroke-dasharray/);
  assert.doesNotMatch(v.html.match(/<path d="M274 74 L24 224"[^>]*>/)![0], /dasharray/);
  assert.doesNotMatch(v.html, /<script/);
});

test("cursorTrailView: points are mapped to the screen; nothing to draw gives nothing", () => {
  const half = (p: { x: number; y: number }) => ({ x: p.x / 2, y: p.y / 2 });
  const v = cursorTrailView([{ seq: 1, kind: "move", points: [{ x: -400, y: 0 }, { x: -200, y: 100 }] }], half)!;
  assert.deepEqual(v.bounds, { x: -224, y: -24, width: 148, height: 98 });
  assert.equal(cursorTrailView([]), undefined);
  assert.equal(cursorTrailView([{ seq: 1, kind: "move", points: [{ x: 1, y: 1 }] }]), undefined);
});

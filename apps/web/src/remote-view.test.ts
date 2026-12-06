import { test } from "node:test";
import assert from "node:assert/strict";
import { followMonitor, pullMessage, clampView, fitSize, fitView, followCursor, isTap, moveCursor, onPicture, retryIn, toPicture, trackpadGain, wakeStep, wheelSteps, zoomAround, MAX_ZOOM } from "./remote-view.js";

test("wakeStep: tap → waking → on when a lit picture comes; refused or no picture in time → failed; on fades to idle", () => {
  assert.equal(wakeStep("idle", "tap"), "waking");
  assert.equal(wakeStep("waking", "dark"), "waking");
  assert.equal(wakeStep("waking", "picture"), "on");
  assert.equal(wakeStep("waking", "refused"), "failed");
  assert.equal(wakeStep("waking", "timeout"), "failed");
  assert.equal(wakeStep("failed", "picture"), "on"); // the screen came on by itself after all
  assert.equal(wakeStep("on", "timeout"), "idle");
  assert.equal(wakeStep("idle", "picture"), "idle"); // an ordinary picture says nothing
});

test("retryIn counts down whole seconds to the next try and starts over", () => {
  assert.equal(retryIn(0, 0), 3);
  assert.equal(retryIn(0, 1200), 2);
  assert.equal(retryIn(0, 2999), 1);
  assert.equal(retryIn(0, 3000), 3);
  assert.equal(retryIn(0, 500, 0), 1); // a missing pause never divides by zero
});

const nat = { w: 1920, h: 1080 };
const vp = { w: 390, h: 600 };
const fit = fitSize(nat, vp); // 390 x 219.375

test("fitSize keeps the aspect ratio inside the viewer", () => {
  assert.equal(fit.w, 390);
  assert.ok(Math.abs(fit.h - 219.375) < 1e-9);
  assert.deepEqual(fitSize({ w: 0, h: 0 }, vp), { w: 0, h: 0 });
});

test("fitView centres a small picture; a tap at its middle is the picture's middle", () => {
  const v = fitView(fit, vp);
  assert.equal(v.s, 1);
  assert.equal(v.tx, 0);
  assert.ok(Math.abs(v.ty - (600 - 219.375) / 2) < 1e-9);
  assert.deepEqual(toPicture({ x: 195, y: 300 }, v, fit, nat), { x: 960, y: 540 });
  assert.equal(onPicture({ x: 10, y: 5 }, v, fit), false);
});

test("a tap in the margin lands on the nearest edge, never outside", () => {
  const v = fitView(fit, vp);
  assert.deepEqual(toPicture({ x: -50, y: 0 }, v, fit, nat), { x: 0, y: 0 });
  assert.deepEqual(toPicture({ x: 999, y: 999 }, v, fit, nat), { x: 1919, y: 1079 });
});

test("zoom keeps the point under the fingers on the same PC point (input mapped through the transform)", () => {
  const v0 = fitView(fit, vp);
  const c = { x: 300, y: 300 };
  const before = toPicture(c, v0, fit, nat);
  const v1 = zoomAround(v0, 3, c, { x: 0, y: 0 }, fit, vp);
  assert.equal(v1.s, 3);
  const after = toPicture(c, v1, fit, nat);
  assert.ok(Math.abs(after.x - before.x) <= 2 && Math.abs(after.y - before.y) <= 2);
  // At 3x a quarter of the screen is on view: the viewer's corner is no longer the picture's corner.
  assert.ok(toPicture({ x: 0, y: 0 }, v1, fit, nat).x > 100);
});

test("zoom is clamped to 1..MAX and the picture never shows a gap", () => {
  const v0 = fitView(fit, vp);
  assert.equal(zoomAround(v0, 0.2, { x: 0, y: 0 }, { x: 0, y: 0 }, fit, vp).s, 1);
  const big = zoomAround(v0, 100, { x: 390, y: 600 }, { x: 0, y: 0 }, fit, vp);
  assert.equal(big.s, MAX_ZOOM);
  assert.ok(big.tx <= 0 && big.tx >= vp.w - fit.w * MAX_ZOOM);
  const far = clampView({ s: 2, tx: 500, ty: -9999 }, fit, vp);
  assert.equal(far.tx, 0);
  assert.ok(far.ty >= vp.h - fit.h * 2 || fit.h * 2 <= vp.h);
});

test("two-finger pan moves the picture with the fingers", () => {
  const v1 = zoomAround(fitView(fit, vp), 4, { x: 195, y: 300 }, { x: 0, y: 0 }, fit, vp);
  const v2 = zoomAround(v1, 1, { x: 195, y: 300 }, { x: -40, y: 0 }, fit, vp);
  assert.ok(v2.tx < v1.tx);
});

test("trackpad: slow movement is 1:1 through the zoom, fast movement is faster, never outside the picture", () => {
  const v = fitView(fit, vp);
  assert.equal(trackpadGain(2, 100), 1);
  assert.equal(trackpadGain(300, 16), 3);
  const slow = moveCursor({ x: 100, y: 100 }, { x: 1, y: 0 }, 100, v, fit, nat);
  assert.ok(Math.abs(slow.x - (100 + 1920 / 390)) < 1e-9);
  // Zoomed in 4x: the same finger movement moves the cursor a quarter as far.
  const z = zoomAround(v, 4, { x: 195, y: 300 }, { x: 0, y: 0 }, fit, vp);
  const near = moveCursor({ x: 100, y: 100 }, { x: 1, y: 0 }, 100, z, fit, nat);
  assert.ok(Math.abs(near.x - (100 + 1920 / (390 * 4))) < 1e-9);
  assert.deepEqual(moveCursor({ x: 5, y: 5 }, { x: -500, y: -500 }, 16, v, fit, nat), { x: 0, y: 0 });
  assert.deepEqual(moveCursor({ x: 1900, y: 1000 }, { x: 500, y: 500 }, 16, v, fit, nat), { x: 1919, y: 1079 });
});

test("followCursor pans a zoomed picture when the cursor reaches the viewer's edge", () => {
  const z = zoomAround(fitView(fit, vp), 4, { x: 0, y: 300 }, { x: 0, y: 0 }, fit, vp);
  assert.equal(followCursor(fitView(fit, vp), { x: 0, y: 0 }, fit, nat, vp).s, 1);
  const moved = followCursor(z, { x: 1900, y: 540 }, fit, nat, vp);
  assert.ok(moved.tx < z.tx);
});

test("wheelSteps: fingers up scroll down, leftover is carried", () => {
  assert.deepEqual(wheelSteps(0, -72), { steps: 2, rest: 0 });
  assert.deepEqual(wheelSteps(0, 36), { steps: -1, rest: 0 });
  const a = wheelSteps(0, -20);
  assert.equal(a.steps, 0);
  assert.equal(wheelSteps(a.rest, -20).steps, 1);
});

test("isTap: short and hardly moved", () => {
  assert.equal(isTap(3, 120), true);
  assert.equal(isTap(30, 120), false);
  assert.equal(isTap(3, 900), false);
});

import { EDGE_PX, edgePush, neighbour } from "./remote-view.js";

test("edge push: only a finger that keeps pushing against an edge fires; moving away resets", () => {
  const nat = { w: 1000, h: 500 };
  let acc: { edge: "left" | "right" | "up" | "down" | null; px: number } = { edge: null, px: 0 };
  let r = edgePush({ x: 0, y: 200 }, { x: -20, y: 0 }, nat, acc);
  assert.equal(r.fire, null);
  r = edgePush({ x: 0, y: 200 }, { x: -20, y: 0 }, nat, r.acc);
  r = edgePush({ x: 0, y: 200 }, { x: -25, y: 0 }, nat, r.acc);
  assert.equal(r.fire, "left");
  assert.ok(EDGE_PX <= 65);
  acc = edgePush({ x: 0, y: 200 }, { x: -30, y: 0 }, nat, { edge: null, px: 0 }).acc;
  assert.equal(edgePush({ x: 400, y: 200 }, { x: -30, y: 0 }, nat, acc).acc.px, 0, "off the edge: reset");
  assert.equal(edgePush({ x: 999, y: 10 }, { x: 70, y: 0 }, nat, { edge: null, px: 0 }).fire, "right");
  assert.equal(edgePush({ x: 5, y: 499 }, { x: 0, y: 80 }, nat, { edge: null, px: 0 }).fire, "down");
});

test("neighbour: the monitor beside an edge, entered where the desktop lines up (different sizes, negative places)", () => {
  const mons = [
    { id: "L", x: -1920, y: 240, width: 1920, height: 1200 },
    { id: "M", x: 0, y: 0, width: 1707, height: 960 },
    { id: "R", x: 1707, y: -300, width: 1080, height: 1920 },
  ];
  // Leaving M on the left at its middle (desktop y 480): L spans y 240..1440, so v = (480-240)/1200.
  const l = neighbour(mons, "M", "left", { u: 0, v: 0.5 })!;
  assert.equal(l.id, "L");
  assert.ok(Math.abs(l.v - 0.2) < 1e-9 && l.u > 0.9);
  const r = neighbour(mons, "M", "right", { u: 1, v: 0.5 })!;
  assert.equal(r.id, "R");
  assert.ok(Math.abs(r.v - (480 + 300) / 1920) < 1e-9 && r.u < 0.1);
  assert.equal(neighbour(mons, "M", "up", { u: 0.5, v: 0 }), undefined, "nothing above");
  assert.equal(neighbour(mons, "L", "left", { u: 0, v: 0.5 }), undefined);
  assert.equal(neighbour(mons, "gone", "left", { u: 0, v: 0 }), undefined);
});

test("followMonitor switches only when the cursor changes monitor (a hand-picked monitor stays)", () => {
  const known = ["1", "2"];
  // First look: remembers where the cursor is and shows it.
  let r = followMonitor({}, "2", "1", known);
  assert.deepEqual(r, { st: { last: "2" }, pick: "2" });
  // Same monitor again after the user picked monitor 1 by hand: no snapping back.
  r = followMonitor(r.st, "2", "1", known);
  assert.deepEqual(r, { st: { last: "2" } });
  // The cursor crosses to monitor 1: follow.
  r = followMonitor(r.st, "1", "2", known);
  assert.equal(r.pick, "1");
  // Already showing it: nothing to pick. Unknown / missing cursor: nothing changes. "All" is never left.
  assert.equal(followMonitor({ last: "1" }, "2", "2", known).pick, undefined);
  assert.deepEqual(followMonitor({ last: "1" }, undefined, "1", known), { st: { last: "1" } });
  assert.deepEqual(followMonitor({ last: "1" }, "9", "1", known), { st: { last: "1" } });
  assert.deepEqual(followMonitor({ last: "1" }, "2", "all", known), { st: { last: "2" } });
});

test("pullMessage speaks every answer in both languages, with a fallback", () => {
  for (const k of ["moved", "here", "no-window", "no-monitor", "unsupported", "weird"]) {
    assert.ok(pullMessage(k, true).length > 3 && pullMessage(k, false).length > 3);
    assert.notEqual(pullMessage(k, true), pullMessage(k, false));
  }
});

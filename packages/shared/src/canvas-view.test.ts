import assert from "node:assert/strict";
import { test } from "node:test";
import { boxVisible, CANVAS_ARROW_STEP, CANVAS_ZOOM, CANVAS_ZOOM_PRESETS, clampZoom, fitView, flowLayout, keyView, panBy, pinchView, safeCanvasView, toScreen, wheelZoomFactor, zoomAt, zoomTo } from "./canvas-view.js";

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test("zoomAt keeps the canvas point under the cursor and stays inside the limits", () => {
  const v = { x: 30, y: -20, zoom: 0.8 };
  const z = zoomAt(v, 1.5, 200, 120);
  // The canvas point under (200, 120) before and after is the same.
  near((200 - v.x) / v.zoom, (200 - z.x) / z.zoom);
  near((120 - v.y) / v.zoom, (120 - z.y) / z.zoom);
  assert.equal(zoomAt(v, 1000, 0, 0).zoom, CANVAS_ZOOM.max);
  assert.equal(zoomAt(v, 0.0001, 0, 0).zoom, CANVAS_ZOOM.min);
  assert.equal(clampZoom(Number.NaN), 1);
  near(zoomTo(v, 1, 50, 50).zoom, 1);
});

test("wheel: zooms in on a wheel away from the user, one big event is capped", () => {
  assert.ok(wheelZoomFactor(-100) > 1);
  assert.ok(wheelZoomFactor(100) < 1);
  assert.equal(wheelZoomFactor(0), 1);
  assert.equal(wheelZoomFactor(-10_000), wheelZoomFactor(-200));
  assert.equal(wheelZoomFactor(-3, 1), wheelZoomFactor(-48));
});

test("fitView centres all the content and never blows small content above 100%", () => {
  const f = fitView({ w: 2000, h: 1000 }, { w: 1000, h: 800 }, 0);
  near(f.zoom, 0.5);
  near(f.x, 0);
  near(f.y, (800 - 500) / 2);
  assert.equal(fitView({ w: 100, h: 100 }, { w: 1000, h: 800 }).zoom, 1);
  // Empty content does not divide by zero.
  assert.ok(Number.isFinite(fitView({ w: 0, h: 0 }, { w: 390, h: 600 }).zoom));
});

test("pinch: spreading the fingers zooms in around their midpoint; moving them pans", () => {
  const v = { x: 0, y: 0, zoom: 1 };
  const z = pinchView(v, [{ x: 100, y: 100 }, { x: 200, y: 100 }], [{ x: 50, y: 100 }, { x: 250, y: 100 }]);
  near(z.zoom, 2);
  near((150 - z.x) / z.zoom, 150); // the midpoint's canvas point stays put
  const p = pinchView(v, [{ x: 0, y: 0 }, { x: 10, y: 0 }], [{ x: 5, y: 7 }, { x: 15, y: 7 }]);
  assert.deepEqual(p, { x: 5, y: 7, zoom: 1 });
});

test("keys: + − 0 1 and the arrows (Shift farther); other keys are not handled", () => {
  const v = { x: 0, y: 0, zoom: 1 };
  const vp = { w: 400, h: 400 }, content = { w: 4000, h: 400 };
  near(keyView(v, "+", vp, content)!.zoom, CANVAS_ZOOM.step);
  near(keyView(v, "-", vp, content)!.zoom, 1 / CANVAS_ZOOM.step);
  near(keyView(v, "0", vp, content)!.zoom, fitView(content, vp).zoom);
  near(keyView({ x: 3, y: 3, zoom: 2 }, "1", vp, content)!.zoom, 1);
  assert.deepEqual(keyView(v, "ArrowLeft", vp, content), { x: CANVAS_ARROW_STEP, y: 0, zoom: 1 });
  assert.deepEqual(keyView(v, "ArrowDown", vp, content, true), { x: 0, y: -CANVAS_ARROW_STEP * 5, zoom: 1 });
  assert.equal(keyView(v, "a", vp, content), undefined);
});

test("safe view, pan, screen boxes and what is visible", () => {
  assert.deepEqual(safeCanvasView(null), { x: 0, y: 0, zoom: 1 });
  assert.deepEqual(safeCanvasView({ x: "1", y: 2, zoom: 99 }), { x: 0, y: 2, zoom: CANVAS_ZOOM.max });
  assert.deepEqual(panBy({ x: 1, y: 1, zoom: 1 }, Number.NaN, 4), { x: 1, y: 5, zoom: 1 });
  assert.deepEqual(toScreen({ x: 10, y: 20, zoom: 0.5 }, { x: 100, y: 100, w: 40, h: 60 }), { x: 60, y: 70, w: 20, h: 30 });
  const vp = { w: 390, h: 700 };
  assert.equal(boxVisible({ x: 0, y: 0, zoom: 1 }, { x: 0, y: 0, w: 10, h: 10 }, vp), true);
  assert.equal(boxVisible({ x: 0, y: 0, zoom: 1 }, { x: 0, y: 2000, w: 10, h: 10 }, vp), false);
  assert.equal(boxVisible({ x: 0, y: -1900, zoom: 1 }, { x: 0, y: 2000, w: 10, h: 10 }, vp), true);
});

test("flowLayout wraps boxes into rows; a wide box gets its own row", () => {
  const { boxes, size } = flowLayout([{ w: 100, h: 50 }, { w: 100, h: 80 }, { w: 100, h: 50 }, { w: 500, h: 10 }], 250, 10);
  assert.deepEqual(boxes, [{ x: 0, y: 0, w: 100, h: 50 }, { x: 110, y: 0, w: 100, h: 80 }, { x: 0, y: 90, w: 100, h: 50 }, { x: 0, y: 150, w: 500, h: 10 }]);
  assert.deepEqual(size, { w: 500, h: 160 });
  assert.deepEqual(flowLayout([], 100, 10), { boxes: [], size: { w: 0, h: 0 } });
});

test("zoom presets: inside the limits, 50% and 100% reachable exactly", () => {
  for (const z of CANVAS_ZOOM_PRESETS) assert.equal(clampZoom(z), z);
  assert.ok(CANVAS_ZOOM_PRESETS.includes(0.5) && CANVAS_ZOOM_PRESETS.includes(1));
  near(zoomTo({ x: 5, y: 5, zoom: 0.37 }, 0.5, 100, 100).zoom, 0.5);
});

// ---- The Approve / Reject bar (Roee, 8.12): only for the selected or hovered board, always under it ----
import { barPlacement, barVisible, boardAt, CANVAS_BAR } from "./canvas-view.js";

test("bar visibility: only the selected or hovered board, only with buttons, never at a low zoom", () => {
  const on = { zoom: 0.5, selected: false, hovered: true, actions: true };
  assert.equal(barVisible(on), true);
  assert.equal(barVisible({ ...on, hovered: false, selected: true }), true);
  assert.equal(barVisible({ ...on, hovered: false }), false); // neither: no bar, however many boards are in sight
  assert.equal(barVisible({ ...on, actions: false }), false);
  assert.equal(barVisible({ ...on, zoom: CANVAS_BAR.minZoom - 0.01 }), false);
  assert.equal(barVisible({ ...on, zoom: CANVAS_BAR.minZoom }), true);
});

test("bar placement: under the board's bottom edge, never over it; none when it does not fit or is out of sight", () => {
  const v = { x: 100, y: 50, zoom: 0.5 };
  const box = { x: 200, y: 100, w: 1000, h: 400 }; // screen: x 200..700, y 100..300
  const at = barPlacement(v, box, { w: 1000, h: 700 })!;
  assert.equal(at.top, 300 + CANVAS_BAR.gap);
  assert.ok(at.top >= toScreen(v, box).y + toScreen(v, box).h); // never over the picture
  assert.equal(at.left, 200);
  assert.equal(barPlacement(v, box, { w: 1000, h: 300 + CANVAS_BAR.h }), undefined); // no room under it
  assert.equal(barPlacement({ x: -5000, y: 50, zoom: 0.5 }, box, { w: 1000, h: 700 }), undefined); // out of sight sideways
  assert.equal(barPlacement({ x: 100, y: -2000, zoom: 0.5 }, box, { w: 1000, h: 700 }), undefined); // above the screen
  // Kept inside a narrow viewport (390 px phone).
  const phone = barPlacement({ x: 300, y: 0, zoom: 1 }, { x: 0, y: 0, w: 380, h: 100 }, { w: 390, h: 400 })!;
  assert.ok(phone.left >= 4 && phone.left + CANVAS_BAR.minW <= 390);
});

test("hit test: the board under the point, the last drawn on top", () => {
  const v = { x: 10, y: 10, zoom: 2 };
  const boxes = [{ id: "a", box: { x: 0, y: 0, w: 100, h: 100 } }, { id: "b", box: { x: 50, y: 0, w: 100, h: 100 } }];
  assert.equal(boardAt(v, { x: 30, y: 30 }, boxes), "a");
  assert.equal(boardAt(v, { x: 10 + 80 * 2, y: 30 }, boxes), "b"); // where both overlap
  assert.equal(boardAt(v, { x: 5, y: 5 }, boxes), undefined);
});

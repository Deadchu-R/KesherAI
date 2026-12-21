import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CURSOR_MOVE_MS,
  OVERLAY_INITIAL,
  overlayCursorAt,
  overlayPhaseLabel,
  overlayPhaseOf,
  overlayReduce,
  type OverlayState,
} from "./overlay-state.js";

const at = (x: number, y: number) => ({ x, y });

test("overlay: step-start shows the frame with the caption and a move plan to the target", () => {
  const s = overlayReduce(OVERLAY_INITIAL, { type: "step-start", caption: "press OK", target: at(100, 200) });
  assert.equal(s.visible, true);
  assert.equal(s.caption, "press OK");
  assert.deepEqual(s.target, at(100, 200));
  assert.deepEqual(s.plan, { start: at(0, 0), end: at(100, 200), durationMs: CURSOR_MOVE_MS });
  assert.equal(s.takenOver, false);
});

test("overlay: step-start without a target keeps the cursor plan empty", () => {
  const s = overlayReduce(OVERLAY_INITIAL, { type: "step-start", caption: "thinking" });
  assert.equal(s.visible, true);
  assert.equal(s.caption, "thinking");
  assert.equal(s.target, null);
  assert.equal(s.plan, null);
});

test("overlay: step-start onto the cursor's own position snaps (no plan)", () => {
  let s = overlayReduce(OVERLAY_INITIAL, { type: "step-start", caption: "a", target: at(50, 60) });
  s = overlayReduce(s, { type: "step-end" });
  s = overlayReduce(s, { type: "step-start", caption: "b", target: at(50, 60) });
  assert.equal(s.plan, null, "same target: no move");
  assert.deepEqual(s.target, at(50, 60));
});

test("overlay: a next step plans the move from the previous target", () => {
  let s = overlayReduce(OVERLAY_INITIAL, { type: "step-start", caption: "a", target: at(10, 10) });
  s = overlayReduce(s, { type: "step-end" });
  s = overlayReduce(s, { type: "step-start", caption: "b", target: at(110, 210) });
  assert.deepEqual(s.plan?.start, at(10, 10));
  assert.deepEqual(s.plan?.end, at(110, 210));
});

test("overlay: step-end clears the caption and the plan; the cursor rests on the target and the frame stays", () => {
  let s = overlayReduce(OVERLAY_INITIAL, { type: "step-start", caption: "a", target: at(1, 2) });
  s = overlayReduce(s, { type: "take-over" });
  s = overlayReduce(s, { type: "step-end" });
  assert.equal(s.visible, true, "the frame stays between steps");
  assert.equal(s.caption, null);
  assert.deepEqual(s.target, at(1, 2), "the cursor stays where the step left it");
  assert.equal(s.plan, null);
  assert.equal(s.takenOver, true);
});

test("overlay: take-over (Esc) stops the cursor plan, release gives control back", () => {
  let s = overlayReduce(OVERLAY_INITIAL, { type: "step-start", caption: "a", target: at(5, 5) });
  s = overlayReduce(s, { type: "take-over" });
  assert.equal(s.takenOver, true);
  assert.equal(s.plan, null, "no cursor moves while the user holds the takeover");
  assert.equal(s.caption, "a", "the caption stays so the user sees what was running");
  s = overlayReduce(s, { type: "release" });
  assert.equal(s.takenOver, false);
});

test("overlay: a step-start while taken over keeps the takeover", () => {
  let s = overlayReduce(OVERLAY_INITIAL, { type: "take-over" });
  s = overlayReduce(s, { type: "step-start", caption: "a", target: at(7, 7) });
  assert.equal(s.takenOver, true);
  assert.equal(s.caption, "a");
});

test("overlay: done hides the frame and clears the step, and keeps the takeover flag", () => {
  let s = overlayReduce(OVERLAY_INITIAL, { type: "step-start", caption: "a", target: at(3, 4) });
  s = overlayReduce(s, { type: "done" });
  assert.deepEqual(s, { ...OVERLAY_INITIAL }, "done returns to the initial state");
  s = overlayReduce(OVERLAY_INITIAL, { type: "take-over" });
  s = overlayReduce(s, { type: "done" });
  assert.equal(s.visible, false);
  assert.equal(s.takenOver, true);
});

test("overlay: the reducer is pure — the input state is not changed", () => {
  const before: OverlayState = { ...OVERLAY_INITIAL, caption: "x", visible: true };
  const snapshot = JSON.parse(JSON.stringify(before)) as OverlayState;
  overlayReduce(before, { type: "step-start", caption: "y", target: at(1, 1) });
  overlayReduce(before, { type: "take-over" });
  overlayReduce(before, { type: "done" });
  assert.deepEqual(before, snapshot);
});

test("overlay: overlayCursorAt eases linearly inside the plan and snaps at its ends", () => {
  const s = overlayReduce(OVERLAY_INITIAL, { type: "step-start", caption: "a", target: at(100, 0) });
  assert.deepEqual(overlayCursorAt(s, -5), at(0, 0), "before the plan: its start");
  assert.deepEqual(overlayCursorAt(s, 0), at(0, 0));
  assert.deepEqual(overlayCursorAt(s, CURSOR_MOVE_MS / 2), at(50, 0), "half way");
  assert.deepEqual(overlayCursorAt(s, CURSOR_MOVE_MS), at(100, 0), "at the end: the target");
  assert.deepEqual(overlayCursorAt(s, CURSOR_MOVE_MS + 999), at(100, 0));
  const noPlan = overlayReduce(OVERLAY_INITIAL, { type: "step-start", caption: "b" });
  assert.equal(overlayCursorAt(noPlan, 10), null, "no target and no plan: nothing to draw");
});

test("overlayPhaseOf: maps step actions to a phase, waiting wins", () => {
  assert.equal(overlayPhaseOf("click"), "clicking");
  assert.equal(overlayPhaseOf("invoke"), "clicking");
  assert.equal(overlayPhaseOf("type"), "typing");
  assert.equal(overlayPhaseOf("key"), "typing");
  assert.equal(overlayPhaseOf("scroll"), "moving");
  assert.equal(overlayPhaseOf("look"), "idle");
  assert.equal(overlayPhaseOf(undefined), "idle");
  assert.equal(overlayPhaseOf("ask"), "waiting");
  assert.equal(overlayPhaseOf("click", true), "waiting");
});

test("overlayPhaseLabel: Hebrew and English, empty for idle", () => {
  assert.equal(overlayPhaseLabel("typing").he, "מקליד");
  assert.equal(overlayPhaseLabel("waiting").en, "waiting for you");
  assert.equal(overlayPhaseLabel("idle").he, "");
  assert.equal(overlayPhaseLabel(undefined).en, "");
});

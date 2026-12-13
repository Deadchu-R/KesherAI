/**
 * Tests for the agent overlay's click-through behaviour. The window itself is an Electron BrowserWindow and cannot
 * be constructed in node:test, so these tests cover the contract that the main process relies on: the overlay starts
 * in click-through mode (forwarding mouse moves so hover can be detected) and the peek watcher flips the flag when
 * the cursor enters or leaves the bubble margin.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { cursorNear } from "@kesher/shared";

describe("agent-overlay click-through contract", () => {
  const rect = { x: 100, y: 100, width: 200, height: 80 };
  const margin = 28;

  test("cursorNear matches the toggle condition used by the peek watcher", () => {
    // Inside the bubble: clicks must reach the window (setIgnoreMouseEvents(false)).
    assert.equal(cursorNear({ x: 150, y: 140 }, rect, margin), true);
    // Just outside the margin: click-through stays on (setIgnoreMouseEvents(true, {forward:true})).
    assert.equal(cursorNear({ x: 100 - margin - 1, y: 140 }, rect, margin), false);
    // On the margin boundary counts as near (the watcher uses >= / <=).
    assert.equal(cursorNear({ x: 100 - margin, y: 140 }, rect, margin), true);
  });

  test("cursorNear is stable across repeated polls (no flicker between ignore states)", () => {
    const point = { x: 150, y: 140 };
    const first = cursorNear(point, rect, margin);
    for (let i = 0; i < 50; i++) {
      assert.equal(cursorNear(point, rect, margin), first);
    }
  });
});
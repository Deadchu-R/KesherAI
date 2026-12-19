import test from "node:test";
import assert from "node:assert/strict";

import {
  IDLE_MS,
  KEYBOARD_SILENCE_MS,
  RATE_LIMIT_MS,
  bubbleGate,
  isAppOff,
  isArtTool,
  type BubbleState,
} from "./proactive-suggest.js";

/** A quiet moment that may show: idle, no typing, a change from prevHash, no recent bubble. */
const QUIET: BubbleState = { app: "Unity", hash: "h2", idleMs: 2000, sinceInputMs: 5000, sinceBubbleMs: Infinity };

test("the gate shows when idle over 1.5 s, not typing, the screen changed", () => {
  assert.deepEqual(bubbleGate(QUIET, "h1"), { show: true, block: "" });
});

test("the gate waits for the idle time", () => {
  assert.deepEqual(bubbleGate({ ...QUIET, idleMs: IDLE_MS - 1 }, "h1"), { show: false, block: "idle" });
  assert.equal(bubbleGate({ ...QUIET, idleMs: IDLE_MS }, "h1").show, true);
});

test("the gate is silent while the user types", () => {
  const r = bubbleGate({ ...QUIET, sinceInputMs: KEYBOARD_SILENCE_MS - 1 }, "h1");
  assert.equal(r.show, false);
  assert.equal(r.block, "typing");
  assert.equal(bubbleGate({ ...QUIET, sinceInputMs: KEYBOARD_SILENCE_MS }, "h1").show, true);
});

test("a screen that did not change asks nothing", () => {
  assert.deepEqual(bubbleGate({ ...QUIET, hash: "h1" }, "h1"), { show: false, block: "no-change" });
  assert.deepEqual(bubbleGate(QUIET, undefined), { show: false, block: "no-change" }, "the first read only sets the baseline");
  assert.deepEqual(bubbleGate({ ...QUIET, hash: undefined }, "h1"), { show: false, block: "no-change" });
});

test("one bubble at most per rate limit", () => {
  const r = bubbleGate({ ...QUIET, sinceBubbleMs: RATE_LIMIT_MS - 1 }, "h1");
  assert.equal(r.show, false);
  assert.equal(r.block, "rate-limit");
  assert.equal(bubbleGate({ ...QUIET, sinceBubbleMs: RATE_LIMIT_MS }, "h1").show, true);
});

test("isArtTool matches process names case-insensitively, without .exe", () => {
  assert.equal(isArtTool("Photoshop"), true);
  assert.equal(isArtTool("photoshop.exe"), true);
  assert.equal(isArtTool("BLENDER"), true);
  assert.equal(isArtTool("Unity"), false);
  assert.equal(isArtTool(undefined), false);
  assert.equal(isArtTool(""), false);
});

test("isAppOff matches an exact program name, ignoring case and .exe", () => {
  assert.equal(isAppOff("Unity", ["unity"]), true);
  assert.equal(isAppOff("unity.exe", ["Unity"]), true);
  assert.equal(isAppOff("Photoshop", ["Unity"]), false);
  assert.equal(isAppOff("Unity", undefined), false);
  assert.equal(isAppOff(undefined, ["Unity"]), false);
});

test("the per-app off switch beats the idle wait", () => {
  assert.deepEqual(bubbleGate({ ...QUIET, app: "Blender", offApps: ["Blender"], idleMs: 0 }, "h1"), { show: false, block: "app-off" });
});

test("an art tool is silent even when idle and changed", () => {
  assert.deepEqual(bubbleGate({ ...QUIET, app: "Krita" }, "h1"), { show: false, block: "art-tool" });
});
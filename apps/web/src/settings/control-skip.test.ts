import assert from "node:assert/strict";
import { test } from "node:test";
import { skipControls } from "./control-skip";

test("on the computer every Skip control shows as before", () => {
  assert.deepEqual(skipControls(false, { skipAllowed: false, mode: "manual" }), { allow: true, acts: false, skipMode: false, atComputerNote: false });
  assert.deepEqual(skipControls(false, { skipAllowed: true, skipActs: false, mode: "manual" }), { allow: true, acts: true, skipMode: true, atComputerNote: false });
});

test("on the phone Skip controls show only while on, so they can be turned off but never on", () => {
  assert.deepEqual(skipControls(true, { skipAllowed: false, mode: "manual" }), { allow: false, acts: false, skipMode: false, atComputerNote: true });
  assert.deepEqual(skipControls(true, { skipAllowed: true, skipActs: false, mode: "auto" }), { allow: true, acts: false, skipMode: false, atComputerNote: false });
  assert.deepEqual(skipControls(true, { skipAllowed: true, skipActs: true, mode: "skip" }), { allow: true, acts: true, skipMode: true, atComputerNote: false });
});

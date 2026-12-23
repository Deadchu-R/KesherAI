import assert from "node:assert/strict";
import test from "node:test";
import { wearSyncAccepts, wearSyncNext } from "./wear-datasync.js";
import { wearTileOf } from "./wear-tile.js";

const base = { online: true, approvals: 0, tasks: 0, quiet: false };

test("a task entering waiting_approval pushes a new item", () => {
  const first = wearSyncNext(undefined, wearTileOf({ ...base, tasks: 1, now: 1 }));
  assert.equal(first?.seq, 1);
  const next = wearSyncNext(first!, wearTileOf({ ...base, tasks: 1, approvals: 1, now: 2 }));
  assert.equal(next?.seq, 2);
  assert.equal(next?.tile.state, "attention");
});

test("only the timestamp changing pushes nothing", () => {
  const first = wearSyncNext(undefined, wearTileOf({ ...base, tasks: 1, now: 1 }))!;
  assert.equal(wearSyncNext(first, wearTileOf({ ...base, tasks: 1, now: 99 })), null);
});

test("the watch takes only newer, well-formed items", () => {
  const a = wearSyncNext(undefined, wearTileOf({ ...base, now: 1 }))!;
  assert.equal(wearSyncAccepts(undefined, a), true);
  assert.equal(wearSyncAccepts(a, a), false);
  assert.equal(wearSyncAccepts(a, { ...a, seq: 2 }), true);
  assert.equal(wearSyncAccepts(undefined, { v: 1, seq: 1, tile: {} }), false);
});

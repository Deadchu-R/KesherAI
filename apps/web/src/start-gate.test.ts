import assert from "node:assert/strict";
import { test } from "node:test";
import { BATCH, firstScreenShown, holdStartReads, startHold } from "./start-gate";

test("nothing is held unless the page asked for it", () => {
  assert.equal(startHold("/api/updates"), undefined);
});

test("reads the first screen does not show wait until it is up", async () => {
  holdStartReads();
  assert.equal(startHold("/api/onboarding"), undefined);
  assert.equal(startHold("/api/conversations"), undefined);
  const activity = startHold("/api/conversations/activity");
  assert.ok(activity);
  firstScreenShown(0);
  await activity;
  assert.equal(startHold("/api/updates"), undefined);
});

test("held reads start a few at a time, in order", async () => {
  holdStartReads();
  const started: number[] = [];
  const all = Array.from({ length: BATCH + 1 }, (_, i) => startHold("/api/updates")!.then(() => started.push(i)));
  firstScreenShown(0);
  await all[BATCH - 1];
  assert.equal(started.length, BATCH);
  assert.ok(startHold("/api/guard"), "still held while the queue drains");
  await Promise.all(all);
  assert.deepEqual(started, [...all.keys()]);
});

test("a held read starts anyway after the limit", async () => {
  holdStartReads(5);
  await startHold("/api/updates");
  assert.equal(startHold("/api/updates"), undefined);
});

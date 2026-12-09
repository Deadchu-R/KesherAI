import { test } from "node:test";
import assert from "node:assert/strict";
import { onReach, reportReach, serverReach, watchRead } from "./server-busy";

test("the strip's state: a failure shows it, a stop is ignored, any answer clears it", () => {
  const seen: string[] = [];
  const stop = onReach((s) => seen.push(s));
  reportReach("aborted", 1);
  assert.equal(serverReach().state, "ok");
  reportReach("timeout", 5);
  reportReach("timeout", 9);
  assert.deepEqual(serverReach(), { state: "timeout", since: 5 });
  reportReach("offline", 10);
  reportReach(undefined, 11);
  assert.deepEqual(serverReach(), { state: "ok", since: 0 });
  stop();
  reportReach("offline", 12);
  assert.deepEqual(seen, ["timeout", "offline", "ok"]);
  reportReach(undefined);
});

test("a read that waits past the slow limit shows 'slow' until it ends; a hard failure beats it", () => {
  const fired: Array<() => void> = [];
  const timers = { set: (fn: () => void) => (fired.push(fn), fired.length - 1), clear: () => undefined };
  const seen: string[] = [];
  const stop = onReach((s) => seen.push(s));
  const done = watchRead(() => 100, timers);
  assert.equal(serverReach().state, "ok");
  fired[0]!();
  assert.deepEqual(serverReach(), { state: "slow", since: 100 });
  reportReach("timeout", 200);
  assert.equal(serverReach().state, "timeout");
  reportReach(undefined, 300);
  assert.equal(serverReach().state, "slow");
  done();
  assert.deepEqual(serverReach(), { state: "ok", since: 0 });
  assert.deepEqual(seen, ["slow", "timeout", "slow", "ok"]);
  stop();
});

test("a read that ends before the slow limit never shows the strip", () => {
  const timers = { set: () => 1, clear: () => undefined };
  const done = watchRead(() => 1, timers);
  done();
  assert.equal(serverReach().state, "ok");
});

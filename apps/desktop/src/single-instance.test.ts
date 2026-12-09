import test from "node:test";
import assert from "node:assert/strict";
import { isBackgroundStart, isRelaunchStart, relaunchArgs, takeLock } from "./single-instance.js";

/** A lock that opens after `opensAt` tries; sleeps are counted, not waited. */
function fake(opensAt: number) {
  let tries = 0;
  let sleeps = 0;
  return {
    deps: { tryLock: () => ++tries >= opensAt, sleep: async () => void sleeps++ },
    tries: () => tries,
    sleeps: () => sleeps,
  };
}

test("a normal start tries once and gives way when another copy holds the lock", async () => {
  const f = fake(2);
  assert.equal(await takeLock(f.deps, false), false);
  assert.equal(f.tries(), 1);
  assert.equal(f.sleeps(), 0);
});

test("a relaunch start waits for the closing copy to release the lock", async () => {
  const f = fake(4);
  assert.equal(await takeLock(f.deps, true), true);
  assert.equal(f.sleeps(), 3);
});

test("a relaunch start stops waiting after the limit", async () => {
  const f = fake(1000);
  assert.equal(await takeLock(f.deps, true, 2000, 500), false);
  assert.equal(f.sleeps(), 4);
});

test("a free lock is taken at once", async () => {
  assert.equal(await takeLock(fake(1).deps, false), true);
});

test("relaunch and installer starts are recognised, plain and autostart starts are not", () => {
  assert.equal(isRelaunchStart(["app.exe", "--relaunched"]), true);
  assert.equal(isRelaunchStart(["app.exe", "--updated=1"]), true);
  assert.equal(isRelaunchStart(["app.exe", "--force-run"]), true);
  assert.equal(isRelaunchStart(["app.exe", "--headless"]), false);
  assert.equal(isRelaunchStart(["app.exe"]), false);
});

test("a background start is recognised", () => {
  assert.equal(isBackgroundStart(["app.exe", "--headless"]), true);
  assert.equal(isBackgroundStart(["app.exe", "--server"]), true);
  assert.equal(isBackgroundStart(["app.exe"]), false);
});

test("relaunch arguments keep the others, drop --updated and carry the mark once", () => {
  assert.deepEqual(relaunchArgs(["x", "--headless", "--updated=1", "--relaunched"]), ["--headless", "--relaunched"]);
});

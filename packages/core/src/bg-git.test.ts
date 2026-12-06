import assert from "node:assert/strict";
import { test } from "node:test";
import { fastGitArgs, GIT_FAST_FLAGS, inboxGit, Limiter } from "./bg-git.js";

test("the inbox's git line runs two at a time; a later -c (the daily gc) overrides the light gc.auto=0", async () => {
  let most = 0;
  const job = async () => {
    most = Math.max(most, inboxGit.load.running);
    await new Promise((r) => setTimeout(r, 5));
  };
  await Promise.all([1, 2, 3, 4].map(() => inboxGit.run(job)));
  assert.equal(most, 2);
  const args = fastGitArgs(["-c", "gc.auto=6700", "gc", "--auto"]);
  assert.ok(args.lastIndexOf("gc.auto=6700") > args.indexOf("gc.auto=0"));
});

test("fastGitArgs puts the light settings first, once", () => {
  const a = fastGitArgs(["status", "--porcelain"]);
  assert.deepEqual(a, [...GIT_FAST_FLAGS, "status", "--porcelain"]);
  assert.deepEqual(fastGitArgs(a), a);
  assert.ok(a.includes("gc.auto=0") && a.includes("core.fsmonitor=false") && a.includes("core.untrackedCache=true"));
});

test("Limiter runs at most max jobs at once, in order, and passes errors through", async () => {
  const lim = new Limiter(2);
  let running = 0;
  let most = 0;
  const order: number[] = [];
  const job = (n: number) => async () => {
    running++;
    most = Math.max(most, running);
    await new Promise((r) => setTimeout(r, 5));
    order.push(n);
    running--;
    return n;
  };
  const out = await Promise.all([1, 2, 3, 4, 5].map((n) => lim.run(job(n))));
  assert.deepEqual(out, [1, 2, 3, 4, 5]);
  assert.equal(most, 2);
  await assert.rejects(lim.run(async () => { throw new Error("boom"); }), /boom/);
  assert.deepEqual(lim.load, { running: 0, waiting: 0 });
  assert.equal(await lim.run(async () => "after an error"), "after an error");
});

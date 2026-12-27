import assert from "node:assert/strict";
import { test } from "node:test";
import { destroyWhenIdle, routeOf, type IdleWindow } from "./idle-window.js";

function fake(visible = true) {
  const on: Record<string, Array<() => void>> = {};
  const win = {
    visible,
    destroyed: false,
    on: (e: string, fn: () => void) => void (on[e] ??= []).push(fn),
    isDestroyed: () => win.destroyed,
    isVisible: () => win.visible,
    destroy: () => ((win.destroyed = true), on.closed?.forEach((f) => f())),
    hide: () => ((win.visible = false), on.hide?.forEach((f) => f())),
    show: () => ((win.visible = true), on.show?.forEach((f) => f())),
  };
  return win as typeof win & IdleWindow;
}

function clock() {
  let run: (() => void) | undefined;
  return {
    timer: (fn: () => void) => ((run = fn), () => void (run = run === fn ? undefined : run)),
    armed: () => !!run,
    async fire() {
      const fn = run;
      run = undefined;
      fn?.();
      await new Promise((r) => setImmediate(r));
    },
  };
}

test("a window hidden for the idle time is destroyed, after beforeDestroy", async () => {
  const win = fake();
  const c = clock();
  const calls: string[] = [];
  destroyWhenIdle(win, { ms: 1, timer: c.timer, beforeDestroy: () => calls.push(win.destroyed ? "late" : "before") });
  assert.equal(c.armed(), false, "not armed while visible");
  win.hide();
  await c.fire();
  assert.equal(win.destroyed, true);
  assert.deepEqual(calls, ["before"]);
});

test("showing the window again cancels; a window made hidden is armed at once", () => {
  const c = clock();
  const win = fake();
  destroyWhenIdle(win, { ms: 1, timer: c.timer });
  win.hide();
  win.show();
  assert.equal(c.armed(), false);
  const c2 = clock();
  destroyWhenIdle(fake(false), { ms: 1, timer: c2.timer });
  assert.equal(c2.armed(), true);
});

test("a window that holds work (or whose check fails) is kept and asked again later", async () => {
  const win = fake();
  const c = clock();
  let answer: () => Promise<boolean> = async () => false;
  destroyWhenIdle(win, { ms: 1, timer: c.timer, canDestroy: () => answer() });
  win.hide();
  await c.fire();
  assert.equal(win.destroyed, false);
  assert.equal(c.armed(), true);
  answer = async () => Promise.reject(new Error("no answer"));
  await c.fire();
  assert.equal(win.destroyed, false);
  answer = async () => true;
  await c.fire();
  assert.equal(win.destroyed, true);
});

test("shown (or used) while the check runs: not destroyed", async () => {
  const win = fake();
  const c = clock();
  let release!: (ok: boolean) => void;
  const idle = destroyWhenIdle(win, { ms: 1, timer: c.timer, canDestroy: () => new Promise<boolean>((r) => (release = r)) });
  win.hide();
  await c.fire();
  win.show();
  win.hide();
  release(true);
  await new Promise((r) => setImmediate(r));
  assert.equal(win.destroyed, false, "the answer was for the earlier hiding");
  await c.fire();
  idle.touch();
  release(true);
  await new Promise((r) => setImmediate(r));
  assert.equal(win.destroyed, false, "used again (a helper key pressed) while the check ran");
});

test("routeOf keeps only the page's own hash route", () => {
  assert.equal(routeOf("http://127.0.0.1:4000/#/c/abc"), "/#/c/abc");
  assert.equal(routeOf("http://127.0.0.1:4000/"), "");
  assert.equal(routeOf("http://127.0.0.1:4000/#frag"), "");
  assert.equal(routeOf("not a url"), "");
});

test("a helper used while hidden starts its idle time again, and is never destroyed while shown", async () => {
  const win = fake(false);
  const c = clock();
  let started = 0;
  const idle = destroyWhenIdle(win, { ms: 1, timer: (fn) => (started++, c.timer(fn)) });
  idle.touch();
  assert.equal(started, 2);
  win.show();
  idle.touch();
  assert.equal(c.armed(), false);
  assert.equal(win.destroyed, false);
});

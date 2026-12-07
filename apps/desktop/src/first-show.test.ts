import { test } from "node:test";
import assert from "node:assert/strict";
import { FIRST_SHOW_FALLBACK_MS, showWhenReady, type ShowableWindow } from "./first-show.js";

/** A hidden window that records how it was shown; `paint()` fires its ready-to-show. */
function fakeWindow() {
  const calls: string[] = [];
  let ready: (() => void) | undefined;
  let destroyed = false;
  const win: ShowableWindow = {
    once: (_e, fn) => (ready = fn),
    isDestroyed: () => destroyed,
    show: () => void calls.push("show"),
    maximize: () => void calls.push("maximize"),
  };
  return { win, calls, paint: () => ready?.(), close: () => (destroyed = true) };
}

/** A fake timer the test fires by hand; `cancelled` says whether it was stopped. */
function fakeTimer() {
  const t = { ms: 0, fire: () => undefined as void, cancelled: false };
  const start = (run: () => void, ms: number) => {
    t.ms = ms;
    t.fire = run;
    return () => void (t.cancelled = true);
  };
  return { t, start };
}

test("the window is shown at its first paint, once, and the fallback timer is stopped", async () => {
  const w = fakeWindow();
  const { t, start } = fakeTimer();
  const shown = showWhenReady(w.win, { timer: start });
  assert.equal(t.ms, FIRST_SHOW_FALLBACK_MS);
  assert.deepEqual(w.calls, [], "hidden until the paint");
  w.paint();
  assert.equal(await shown, "paint");
  assert.ok(t.cancelled);
  t.fire();
  assert.deepEqual(w.calls, ["show"], "a late timer does not show it again");
});

test("a late paint does not keep the window hidden: the fallback shows it, maximized when it was left so", async () => {
  const w = fakeWindow();
  const { t, start } = fakeTimer();
  const shown = showWhenReady(w.win, { maximize: true, fallbackMs: 50, timer: start });
  assert.equal(t.ms, 50);
  t.fire();
  assert.equal(await shown, "timeout");
  w.paint();
  assert.deepEqual(w.calls, ["maximize"]);
});

test("a window closed before it was shown is left alone", async () => {
  const w = fakeWindow();
  const { start } = fakeTimer();
  const shown = showWhenReady(w.win, { timer: start });
  w.close();
  w.paint();
  assert.equal(await shown, "closed");
  assert.deepEqual(w.calls, []);
});

test("with the real timer the window shows after the fallback", async () => {
  const w = fakeWindow();
  assert.equal(await showWhenReady(w.win, { fallbackMs: 5 }), "timeout");
  assert.deepEqual(w.calls, ["show"]);
});

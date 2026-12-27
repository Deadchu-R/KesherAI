/** The wide Home's progress words (HomeLive.tsx): the queue's estimate for a task, the time given for self-work. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

Object.defineProperty(globalThis, "localStorage", { value: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }, configurable: true });
Object.defineProperty(globalThis, "document", { value: { documentElement: {} }, configurable: true });
register(`data:text/javascript,${encodeURIComponent('export async function load(u, c, next) { return /[.]css([?]|$)/.test(u) ? { format: "module", source: "", shortCircuit: true } : next(u, c); }')}`);
const { setLocale } = await import("./i18n.js");
const { taskProgress, selfWorkProgress } = await import("./HomeRunning.js");
setLocale("en");

test("a task shows the time left and the part passed only when the queue has an estimate", () => {
  assert.deepEqual(taskProgress(0, undefined, 1000), { note: "task" });
  assert.deepEqual(taskProgress(1, 500, 1000), { note: "task" });
  const p = taskProgress(60_000, 300_000, 120_000);
  assert.equal(p.pct, 25);
  assert.match(p.note, /^3 min.* left$/);
});

test("self-work shows the items done and the time still allowed", () => {
  assert.deepEqual(selfWorkProgress({}, 1000), { note: "working" });
  const p = selfWorkProgress({ startedAt: 1, until: 7_200_001, items: [1, 2] }, 3_600_001);
  assert.equal(p.pct, 50);
  assert.match(p.note, /^2 done · up to 1 hr more$/);
  // Just under two hours is not "1 hr 60 min".
  assert.match(selfWorkProgress({ startedAt: 1, until: 7_199_001 }, 1).note, /up to 2 hr more$/);
});

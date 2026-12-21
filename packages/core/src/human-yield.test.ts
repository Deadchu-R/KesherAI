import { test } from "node:test";
import assert from "node:assert/strict";
import { ACTING_MS, AGENT_ECHO_MS, ESC_ECHO_MS, HumanInputWatch, RESUME_QUIET_MS, hasEsc } from "./human-yield.js";

/** A watch on a fake clock that the test moves by hand. */
function fake() {
  let t = 1_000_000;
  const w = new HumanInputWatch(() => t);
  return { w, tick: (ms: number) => (t += ms), now: () => t };
}

test("human-yield: nothing yields before the agent acted, or long after its last step", () => {
  const { w, tick, now } = fake();
  assert.equal(w.humanActive({ cursor: [500, 500], idleMs: 0, at: now() }), false, "no run: the person's input is just theirs");
  w.agentMoved(10, 10);
  tick(ACTING_MS + 1);
  assert.equal(w.humanActive({ cursor: [500, 500], idleMs: 0, at: now() }), false, "an old run never yields");
});

test("human-yield: the cursor away from where the agent left it yields once; a few pixels of rounding do not", () => {
  const { w, tick, now } = fake();
  w.agentMoved(100, 100);
  tick(2000);
  assert.equal(w.humanActive({ cursor: [105, 98], at: now() }), false);
  assert.equal(w.humanActive({ cursor: [300, 100], at: now() }), true);
  assert.equal(w.humanActive({ cursor: [300, 100], at: now() }), false, "the same move does not yield twice");
});

test("human-yield: input after the agent's own (last-input time) yields; the agent's own late echo does not", () => {
  const { w, tick, now } = fake();
  w.agentKeys();
  tick(3000);
  // Last input 2800 ms ago: 200 ms after the agent's key, inside the echo window.
  assert.equal(w.humanActive({ idleMs: 3000 - 200, at: now() }), false);
  // Last input 1000 ms ago: 2 s after the agent's key.
  assert.equal(w.humanActive({ idleMs: 1000, at: now() }), true);
  assert.ok(AGENT_ECHO_MS < 2000);
});

test("human-yield: after Continue, the person letting go of the mouse does not yield again", () => {
  const { w, tick, now } = fake();
  w.agentMoved(100, 100);
  tick(1000);
  assert.equal(w.humanActive({ cursor: [400, 400], at: now() }), true);
  w.resume();
  tick(500);
  assert.equal(w.humanActive({ cursor: [420, 410], idleMs: 0, at: now() }), false, "still in the quiet time");
  tick(RESUME_QUIET_MS);
  w.agentMoved(50, 50);
  tick(1000);
  assert.equal(w.humanActive({ cursor: [50, 50], idleMs: 1000, at: now() }), false, "the agent's own step, no person");
  assert.equal(w.humanActive({ cursor: [50, 50], idleMs: 100, at: now() }), true, "a key after the agent's step");
});

test("human-yield: the agent's own Esc is announced, then expires", () => {
  const { w, tick } = fake();
  assert.equal(w.escPass(), false);
  w.escComing();
  assert.equal(w.escPass(), true);
  tick(ESC_ECHO_MS);
  assert.equal(w.escPass(), false);
});

test("human-yield: hasEsc finds Esc in key combinations only", () => {
  for (const k of ["Escape", "esc", "ctrl+esc", "Ctrl+Shift+Escape", "ESC"]) assert.equal(hasEsc(k), true, k);
  for (const k of ["ctrl+s", "enter", "Tab", "rescue"]) assert.equal(hasEsc(k), false, k);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { TaskInbox } from "./inbox-runner.js";

/** An inbox over a fake run store whose summary counts its calls and returns the number of rows appended so far. */
function make() {
  const state = { calls: 0, rows: 0, gate: undefined as Promise<void> | undefined };
  const runs = {
    summary: async () => {
      state.calls++;
      const n = state.rows;
      await state.gate;
      return [{ runs: n }];
    },
    rows: async () => [],
    append: async () => {
      state.rows++;
    },
  };
  const inbox = new TaskInbox({ settings: () => ({ enabled: false }), runs } as never);
  const endRun = () => {
    const anyInbox = inbox as unknown as { saved: { tasks: unknown[] }; noteRunEnds(): void };
    anyInbox.saved = { tasks: [{ id: `t${state.rows}`, status: "done", runBy: "gemini", title: "x", startedAt: 1000 + state.rows, endedAt: 2000 + state.rows, branch: "b" }] };
    anyInbox.noteRunEnds();
  };
  return { state, inbox, endRun };
}

const runsOf = (s: unknown[]) => (s[0] as { runs: number }).runs;
const tick = () => new Promise((r) => setTimeout(r, 5));

test("dispatchStats: later screen reads reuse the last result", async () => {
  const { state, inbox } = make();
  await inbox.dispatchStats();
  await inbox.dispatchStats();
  await inbox.dispatchStats();
  assert.equal(state.calls, 1);
});

test("dispatchStats: after a run ends a read answers at once with the old numbers and one refresh counts the run", async () => {
  const { state, inbox, endRun } = make();
  assert.equal(runsOf(await inbox.dispatchStats()), 0);
  let release!: () => void;
  state.gate = new Promise<void>((r) => (release = r));
  endRun();
  await tick();
  const [a, b] = await Promise.all([inbox.dispatchStats(), inbox.dispatchStats()]);
  assert.equal(runsOf(a), 0, "answered at once, from the kept result");
  assert.equal(runsOf(b), 0);
  assert.equal(state.calls, 2, "one refresh at a time");
  release();
  state.gate = undefined;
  await tick();
  assert.equal(runsOf(await inbox.dispatchStats()), 1);
});

test("choosing an executor sees current numbers", async () => {
  const { inbox, endRun } = make();
  await inbox.dispatchStats();
  endRun();
  await tick();
  const fresh = await (inbox as unknown as { freshStats(): Promise<unknown[]> }).freshStats();
  assert.equal(runsOf(fresh), 1);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import type { InboxTaskView } from "@kesher/shared";
import { ConnectorDesk, type ConnectorDeps } from "./hub-connector.js";
import { waitFor } from "./test-util.js";

const row = { id: "t-1", title: "Tidy", executor: "local", runBy: "local", status: "waiting", risk: "medium", base: "origin/main", allowedPaths: [], forbiddenPaths: [], check: "", maxMinutes: 30, maxFiles: 15, goal: "g", from: "claude" } as unknown as InboxTaskView;
const LANE = { softMs: 40, hardMs: 150, staleMs: 60_000 };
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function desk(deps: ConnectorDeps) {
  return new ConnectorDesk(deps, () => 10_000, { home: "/home/someone", username: "someone" }, LANE);
}

test("fast lane: a slow handler does not delay the replies of other ops", async () => {
  let slow = true;
  const d = desk({
    inboxTasks: async () => {
      if (slow) await wait(2_000);
      return [row];
    },
    quotas: async () => [],
  });
  // The slow read is running; quotas still answers at once.
  const slowCall = d.answer({ queryId: "q1", op: "tasks" }, true);
  const t0 = Date.now();
  const quotas = await d.answer({ queryId: "q2", op: "quotas" }, true);
  assert.equal(quotas.ok, true);
  assert.ok(Date.now() - t0 < 100, `quotas waited ${Date.now() - t0} ms behind the slow read`);
  // The slow read is answered "busy:" within the hard limit (never a silent wait), and says what is slow.
  const busy = await slowCall;
  assert.equal(busy.ok, false);
  assert.match(busy.text!, /^busy: tasks is still running/);
  assert.ok(Date.now() - t0 < 600);
  slow = false;
});

test("fast lane: a read slower than the soft limit is answered from its last good answer, and a write is answered busy, not cancelled", async () => {
  let slow = false;
  let wrote = 0;
  const d = desk({
    inboxTasks: async () => {
      if (slow) await wait(1_000);
      return [row];
    },
  });
  assert.equal((await d.answer({ queryId: "q1", op: "tasks" }, true)).tasks!.length, 1);
  slow = true;
  const t0 = Date.now();
  const again = await d.answer({ queryId: "q2", op: "tasks" }, true);
  assert.equal(again.ok, true, "served from the last good answer");
  assert.equal(again.tasks!.length, 1);
  assert.ok(Date.now() - t0 < 200, `waited ${Date.now() - t0} ms`);
  // A write that takes longer than the hard limit says busy (and still finishes behind the scenes).
  const tight = new ConnectorDesk({ addTask: async (t) => (await wait(300), (wrote++, { ...row, id: "t-4", title: t.title } as InboxTaskView)) }, () => 10_000, { home: "/h", username: "someone" }, { softMs: 20, hardMs: 60, staleMs: 1000 });
  const b = await tight.answer({ queryId: "q4", op: "add", title: "x", goal: "y" }, true);
  assert.equal(b.ok, false);
  assert.match(b.text!, /^busy: add is still running.*check before repeating/);
  await waitFor(() => wrote === 1);
  assert.equal(wrote, 1, "the busy write still finished");
});

test("fast lane: equal reads running at once share one run", async () => {
  let runs = 0;
  const d = desk({ inboxTasks: async () => (runs++, await wait(30), [row]) });
  const all = await Promise.all([1, 2, 3].map((n) => d.answer({ queryId: `q${n}`, op: "tasks" }, true)));
  assert.ok(all.every((a) => a.ok && a.tasks!.length === 1));
  assert.equal(runs, 1);
});

test("fast lane: replies stay on time while the server does heavy async work (perf)", async () => {
  // A busy planner that works in slices and yields between them, as well-behaved heavy work does, and a stream of cheap ops.
  let stop = false;
  const heavy = (async () => {
    while (!stop) {
      const end = Date.now() + 3;
      while (Date.now() < end) { /* a slice of work */ }
      await new Promise<void>((r) => setImmediate(r));
    }
  })();
  const d = desk({ quotas: async () => [], inboxTasks: async () => [row] });
  const times: number[] = [];
  for (let i = 0; i < 20; i++) {
    const t0 = Date.now();
    assert.equal((await d.answer({ queryId: `q${i}`, op: i % 2 ? "quotas" : "tasks" }, true)).ok, true);
    times.push(Date.now() - t0);
  }
  stop = true;
  await heavy;
  assert.ok(Math.max(...times) < 100, `slowest reply ${Math.max(...times)} ms`);
});

test("kesher_add_research on the desk: the same topic twice gives the same number", async () => {
  const made: string[] = [];
  const d = desk({
    addResearch: async (r) => {
      const hit = made.indexOf(r.topic);
      if (hit >= 0) return { id: 40 + hit, title: "KesherAI#40 Topic", deep: false, existing: true };
      made.push(r.topic);
      return { id: 40, title: "KesherAI#40 Topic", deep: false };
    },
  });
  const first = await d.answer({ queryId: "q1", op: "research", title: "Topic" }, true);
  const second = await d.answer({ queryId: "q2", op: "research", title: "Topic" }, true);
  assert.match(first.text!, /^Queued as research #40/);
  assert.match(second.text!, /^Already queued as research #40.*no duplicate/);
});

test("fast lane: turning the connector off forgets the remembered answers, so none comes back when it is turned on again", async () => {
  let slow = false;
  const d = desk({
    inboxTasks: async () => {
      if (slow) await wait(1_000);
      return [row];
    },
  });
  assert.equal((await d.answer({ queryId: "q1", op: "tasks" }, true)).ok, true);
  const off = await d.answer({ queryId: "q2", op: "tasks" }, false);
  assert.equal(off.ok, false, "refused while off");
  slow = true;
  const back = await d.answer({ queryId: "q3", op: "tasks" }, true);
  assert.equal(back.ok, false, "no answer from before it was turned off");
  assert.match(back.text!, /^busy:/);
});

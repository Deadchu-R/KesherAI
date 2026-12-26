import { test } from "node:test";
import assert from "node:assert/strict";
import type { InboxTaskView } from "@kesher/shared";
import { ConnectorDesk, type ConnectorDeps } from "./hub-connector.js";
import { waitFor } from "./test-util.js";

const row = { id: "t-1", title: "Tidy", executor: "local", runBy: "local", status: "waiting", risk: "medium", base: "origin/main", allowedPaths: [], forbiddenPaths: [], check: "", maxMinutes: 30, maxFiles: 15, goal: "g", from: "claude" } as unknown as InboxTaskView;
const LANE = { softMs: 40, hardMs: 150, staleMs: 60_000 };
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** Work that ends only when the test says so: a reply that comes while it is held did not wait for it, on any machine. */
function held() {
  let release!: () => void;
  const done = new Promise<void>((r) => {
    // The desk's limit timers do not keep Node running, so the held work does: it ends by itself after 30 s at the latest.
    const alive = setTimeout(() => release(), 30_000);
    release = () => (clearTimeout(alive), r());
  });
  return { done, release };
}

function desk(deps: ConnectorDeps) {
  return new ConnectorDesk(deps, () => 10_000, { home: "/home/someone", username: "someone" }, LANE);
}

test("fast lane: a slow handler does not delay the replies of other ops", async () => {
  const read = held();
  let finished = false;
  const d = desk({
    inboxTasks: async () => {
      await read.done;
      finished = true;
      return [row];
    },
    quotas: async () => [],
  });
  // The slow read is running; quotas still answers at once.
  const slowCall = d.answer({ queryId: "q1", op: "tasks" }, true);
  let slowAnswered = false;
  void slowCall.then(() => (slowAnswered = true));
  const quotas = await d.answer({ queryId: "q2", op: "quotas" }, true);
  assert.equal(quotas.ok, true);
  assert.equal(slowAnswered, false, "quotas did not wait behind the slow read");
  // The slow read is answered "busy:" within the hard limit (never a silent wait), and says what is slow.
  const busy = await slowCall;
  assert.equal(busy.ok, false);
  assert.match(busy.text!, /^busy: tasks is still running/);
  assert.equal(finished, false, "answered by the limit, not by the read ending");
  read.release();
});

test("fast lane: a read slower than the soft limit is answered from its last good answer, and a slow write is answered Received, not cancelled", async () => {
  let slow = false;
  let wrote = 0;
  const read = held();
  const write = held();
  const d = desk({
    inboxTasks: async () => {
      if (slow) await read.done;
      return [row];
    },
  });
  assert.equal((await d.answer({ queryId: "q1", op: "tasks" }, true)).tasks!.length, 1);
  slow = true;
  const again = await d.answer({ queryId: "q2", op: "tasks" }, true);
  assert.equal(again.ok, true, "served from the last good answer");
  assert.equal(again.tasks!.length, 1); // the read is still held, so this came from the last good answer
  // A write that takes longer than the soft limit is answered "Received" at once (and still finishes behind the scenes).
  const tight = new ConnectorDesk({ addTask: async (t) => (await write.done, (wrote++, { ...row, id: "t-4", title: t.title } as InboxTaskView)) }, () => 10_000, { home: "/h", username: "someone" }, { softMs: 20, hardMs: 60, staleMs: 1000 });
  const b = await tight.answer({ queryId: "q4", op: "add", title: "x", goal: "y" }, true);
  assert.equal(b.ok, true);
  assert.match(b.text!, /^Received: add is being done on this PC.*does not do it again/);
  assert.equal(wrote, 0, "answered before the write finished");
  write.release();
  read.release();
  await waitFor(() => wrote === 1);
  assert.equal(wrote, 1, "the received write still finished");
});

test("writes (18.12): 20 in a row are each answered within the soft limit, and a repeated call is not done twice", async () => {
  const added: string[] = [];
  const commands: string[] = [];
  const writes = held();
  const d = new ConnectorDesk(
    {
      addTask: async (t) => (await writes.done, added.push(t.title), { ...row, id: `t-${added.length}`, title: t.title } as InboxTaskView),
      inboxTasks: async () => [row],
      inboxCommand: async (action, id) => (await wait(400), commands.push(`${action} ${id}`), { ok: true, text: "Done." }),
    },
    () => 10_000,
    { home: "/h", username: "someone" },
    { softMs: 50, hardMs: 150, staleMs: 1000 },
  );
  for (let i = 0; i < 20; i++) {
    const a = await d.answer({ queryId: `q${i}`, op: "add", title: `Task ${i % 10}`, goal: "g" }, true);
    assert.equal(a.ok, true, a.text);
    assert.equal(added.length, 0, `call ${i} was answered without waiting for a write`);
  }
  writes.release();
  await waitFor(() => added.length === 10);
  await wait(50); // flake-scan-ok: absence
  assert.equal(added.length, 10, "ten different titles, each sent twice: each added once");
  // Once done, the same call gets the first answer, said as such.
  const again = await d.answer({ queryId: "qa", op: "add", title: "Task 3", goal: "g" }, true);
  assert.match(again.text!, /^Added to the task inbox as t-\d+\..*not done again/);
  assert.equal(added.length, 10);
  // Queue twice: done once. Then stop, then queue again: the new queue is done (another action forgets the old one).
  await d.answer({ queryId: "c1", op: "action", action: "queue", taskId: "t-1" }, true);
  await d.answer({ queryId: "c2", op: "action", action: "queue", taskId: "t-1" }, true);
  await waitFor(() => commands.length === 1);
  await d.answer({ queryId: "c3", op: "action", action: "stop", taskId: "t-1" }, true);
  await d.answer({ queryId: "c4", op: "action", action: "queue", taskId: "t-1" }, true);
  await waitFor(() => commands.length === 3);
  assert.deepEqual(commands, ["inbox-queue t-1", "inbox-cancel t-1", "inbox-queue t-1"]);
});

test("tasks: the running and kind filters, and pages past the first 30", async () => {
  const many = Array.from({ length: 70 }, (_, i) => ({ ...row, id: `t-${i}`, title: `Task ${i}`, status: i % 7 === 0 ? "running" : "waiting", kind: i % 5 === 0 ? "code" : undefined }) as unknown as InboxTaskView);
  const d = desk({ inboxTasks: async () => many });
  const running = await d.answer({ queryId: "r", op: "tasks", filter: "running" }, true);
  assert.deepEqual(running.tasks!.map((t) => t.taskId), many.filter((t) => t.status === "running").map((t) => t.id));
  const code = await d.answer({ queryId: "k", op: "tasks", taskKind: "code" }, true);
  assert.ok(code.tasks!.length === 14 && code.tasks!.every((t) => t.kind === "code"));
  const first = await d.answer({ queryId: "p1", op: "tasks" }, true);
  assert.equal(first.tasks![first.tasks!.length - 1]!.taskId, "t-69", "page 1 is the newest");
  assert.match(first.text!, /70 task\(s\) match; page 1 of 3\. Older ones: page 2\./);
  const last = await d.answer({ queryId: "p3", op: "tasks", page: 3 }, true);
  assert.equal(last.tasks![0]!.taskId, "t-0");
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
  let slices = 0;
  const heavy = (async () => {
    while (!stop) {
      const end = Date.now() + 3;
      while (Date.now() < end) { /* a slice of work */ }
      slices++;
      await new Promise<void>((r) => setImmediate(r));
    }
  })();
  const d = desk({ quotas: async () => [], inboxTasks: async () => [row] });
  // Counted in the planner's slices, not in milliseconds: how long a slice takes is the machine's load, not the desk.
  const waited: number[] = [];
  for (let i = 0; i < 20; i++) {
    const from = slices;
    assert.equal((await d.answer({ queryId: `q${i}`, op: i % 2 ? "quotas" : "tasks" }, true)).ok, true);
    waited.push(slices - from);
  }
  stop = true;
  await heavy;
  assert.ok(Math.max(...waited) <= 33, `a reply waited for ${Math.max(...waited)} slices`); // 33 slices of 3 ms: the old 100 ms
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

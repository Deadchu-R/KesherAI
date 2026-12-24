import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeQueue } from "./inbox-queue-merge.js";

type Task = Record<string, unknown>;
interface Queue {
  tasks: Task[];
  [key: string]: unknown;
}

const task = (id: string, more: Task = {}): Task => ({ id, title: `task ${id}`, status: "waiting", ...more });
const copy = (q: Queue): Queue => structuredClone(q);

/** Three copies of one queue: what was read, what memory changes and what the other writer changes. */
function three(q: Queue) {
  return { base: q, live: copy(q), theirs: copy(q) };
}

test("a change only one writer made is kept, on the same task too, and the task stays the same object", () => {
  const { base, live, theirs } = three({ tasks: [task("a"), task("b")], today: { date: "2026-12-24", used: 1 } });
  const held = live.tasks[0]!;
  held.note = "mine";
  theirs.tasks[0]!.priority = 2;
  theirs.tasks[1]!.status = "skipped";
  theirs.lastFetch = 5;
  const r = mergeQueue(live, base, theirs);
  assert.equal(r.lost, false);
  assert.equal(live.tasks[0], held);
  assert.deepEqual(live.tasks, [task("a", { note: "mine", priority: 2 }), task("b", { status: "skipped" })]);
  assert.equal(live.lastFetch, 5);
  assert.deepEqual(r.taken, ["b"]);
});

test("both writers' new tasks stay, in order; a removal by either is done", () => {
  const { base, live, theirs } = three({ tasks: [task("a"), task("b"), task("c")] });
  live.tasks.push(task("mine"));
  live.tasks.splice(1, 1);
  theirs.tasks.push(task("theirs"));
  theirs.tasks.splice(2, 1);
  const r = mergeQueue(live, base, theirs);
  assert.deepEqual(live.tasks.map((t) => t.id), ["a", "theirs", "mine"]);
  assert.equal(r.lost, true, "the other writer's removal asks for a copy");
});

test("run state is never mixed: the side that changed the status wins, and a copy is asked for", () => {
  const { base, live, theirs } = three({ tasks: [task("a"), task("b")] });
  live.tasks[0]!.note = "a remark";
  Object.assign(theirs.tasks[0]!, { status: "skipped", note: "cancelled", endedAt: 9 });
  Object.assign(live.tasks[1]!, { status: "running", startedAt: 3 });
  Object.assign(theirs.tasks[1]!, { status: "skipped", endedAt: 4 });
  assert.equal(mergeQueue(live, base, theirs).lost, true);
  assert.deepEqual(live.tasks, [task("a", { status: "skipped", note: "cancelled", endedAt: 9 }), task("b", { status: "running", startedAt: 3 })]);
});

test("a running task another writer removed stays; a task removed here and changed there stays removed", () => {
  const { base, live, theirs } = three({ tasks: [task("a"), task("b")] });
  live.tasks[0]!.status = "running";
  live.tasks.splice(1, 1);
  theirs.tasks.splice(0, 1);
  theirs.tasks[0]!.title = "renamed";
  assert.equal(mergeQueue(live, base, theirs).lost, true);
  assert.deepEqual(live.tasks, [task("a", { status: "running" })]);
});

test("counters add up, limits keep the later end, ids are not given twice, lists keep both additions", () => {
  const { base, live, theirs } = three({
    tasks: [],
    today: { date: "2026-12-24", used: 3 },
    claude: { date: "2026-12-23", used: 7 },
    ghostcli: { date: "2026-12-24", used: 1, modelUntil: { x: 10 } },
    idSeq: { day: "20261224", n: 1 },
    closedIds: ["a", "b"],
    geminiUntil: 1,
  });
  const relay = live.ghostcli;
  live.today = { date: "2026-12-24", used: 4 };
  theirs.today = { date: "2026-12-24", used: 4 };
  live.claude = { date: "2026-12-24", used: 1 };
  theirs.claude = { date: "2026-12-24", used: 2 };
  (live.ghostcli as { modelUntil: Record<string, number> }).modelUntil = { x: 30, y: 1 };
  (theirs.ghostcli as { modelUntil: Record<string, number> }).modelUntil = { x: 20, z: 2 };
  live.idSeq = { day: "20261224", n: 2 };
  theirs.idSeq = { day: "20261224", n: 4 };
  live.closedIds = ["b", "mine"];
  theirs.closedIds = ["a", "b", "theirs"];
  live.geminiUntil = 50;
  theirs.geminiUntil = 40;
  assert.equal(mergeQueue(live, base, theirs).lost, false);
  assert.deepEqual(live.today, { date: "2026-12-24", used: 5 });
  assert.deepEqual(live.claude, { date: "2026-12-24", used: 3 });
  assert.equal(live.ghostcli, relay);
  assert.deepEqual(live.ghostcli, { date: "2026-12-24", used: 1, modelUntil: { x: 30, y: 1, z: 2 } });
  assert.deepEqual(live.idSeq, { day: "20261224", n: 4 });
  assert.deepEqual(live.closedIds, ["b", "mine", "theirs"]);
  assert.equal(live.geminiUntil, 50);
});

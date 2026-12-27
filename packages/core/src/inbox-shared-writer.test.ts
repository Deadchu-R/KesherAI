import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { nextTaskId, type IdSeq } from "./inbox-ids.js";
import { InboxQueueStore } from "./inbox-queue-store.js";
import type { TaskInboxDeps } from "./inbox-runner.js";
import { TASK, inboxFor, setup } from "./inbox-test-kit.js";
import { rmRetry } from "./test-util.js";

/**
 * Another writer of the queue file beside the runner, as kesherd will be (docs/KESHERD.md, "The task inbox"): no task
 * is lost, none is doubled, and the runner decides on what is in the file.
 */

type Row = Record<string, unknown> & { id: string; title: string; status: string; runBy: string };
interface Queue {
  tasks: Row[];
  idSeq?: IdSeq;
}

const ID = "c-20261224-01";
const onDisk = async (file: string) => JSON.parse(await readFile(file, "utf8")) as Queue;
const ids = (q: { tasks: Array<{ id: string }> }) => q.tasks.map((t) => t.id);

/** The other writer: its change is decided under the file's lock, over what the file holds then. */
async function other(file: string, change: (q: Queue) => void): Promise<void> {
  const store = new InboxQueueStore(file);
  const q = JSON.parse(await store.read()) as Queue;
  await store.write(q, () => change(q));
}

/** A task the other writer makes, with its number from the file's counter. */
function otherAdds(q: Queue, title: string): void {
  const { id, seq } = nextTaskId(q.idSeq, Date.now(), ids(q));
  q.idSeq = seq;
  q.tasks.push({ ...structuredClone(q.tasks[0]!), id, title });
}

/** A board whose "add" can be held, to stop the runner in the middle of making a task. */
function slowBoard() {
  let gate: Promise<void> | undefined;
  let reached = () => {};
  let n = 0;
  const board = {
    read: async () => ({ tasks: [] }),
    change: async (_by: string, ops: Array<{ op: string }>) => {
      if (ops[0]?.op !== "add") return { tasks: [] };
      const id = `T-${++n}`;
      reached();
      await gate;
      return { tasks: [{ id }] };
    },
  };
  return {
    board: board as unknown as NonNullable<TaskInboxDeps["board"]>,
    /** Holds the next add: `waiting` settles when the runner is there, `go` lets it on. */
    hold() {
      let go = () => {};
      gate = new Promise<void>((done) => (go = done));
      const waiting = new Promise<void>((done) => (reached = done));
      return { waiting, go };
    },
  };
}

/** A runner over a queue with one synced task, on a board that can be held. */
async function project(t: TestContext) {
  const { root, repo } = await setup({ [ID]: TASK(ID, "opencode", "size: S\n") });
  t.after(() => rmRetry(root));
  const file = join(root, "inbox.json");
  const slow = slowBoard();
  const inbox = inboxFor(repo, root, undefined, {}, undefined, { board: slow.board }).inbox;
  t.after(() => inbox.flushCommits());
  await inbox.sync();
  // The pumps the sync woke are done: no save of theirs lands in the middle of a test.
  await inbox.idle();
  await new Promise((done) => setTimeout(done, 200));
  return { file, inbox, slow };
}

const add = (title: string) => ({ title, goal: `Do ${title}.`, executor: "local", quiet: true });

test("a task made while another writer makes one: both stay, with their own numbers", async (t) => {
  const { file, inbox, slow } = await project(t);
  const held = slow.hold();
  const mine = inbox.add(add("mine"));
  await held.waiting;
  await other(file, (q) => otherAdds(q, "theirs"));
  held.go();
  await mine;
  const after = await onDisk(file);
  assert.deepEqual(after.tasks.map((x) => x.title).sort(), [`Add a clear button ${ID}`, "mine", "theirs"].sort());
  assert.equal(new Set(ids(after)).size, 3);
  assert.deepEqual(ids({ tasks: await inbox.list() }).sort(), ids(after).sort());
});

test("many tasks made by both at once: none is lost or doubled", async (t) => {
  const { file, inbox } = await project(t);
  const n = 6;
  await Promise.all([
    ...Array.from({ length: n }, (_, i) => inbox.add(add(`mine ${i}`))),
    (async () => {
      for (let i = 0; i < n; i++) await other(file, (q) => otherAdds(q, `theirs ${i}`));
    })(),
  ]);
  await inbox.list();
  const after = await onDisk(file);
  assert.equal(after.tasks.length, 2 * n + 1);
  assert.equal(new Set(ids(after)).size, 2 * n + 1);
  assert.equal(new Set(after.tasks.map((x) => x.title)).size, 2 * n + 1);
});

test("one id added by both at once is one task", async (t) => {
  const { file, inbox, slow } = await project(t);
  const held = slow.hold();
  const mine = inbox.fromDrive({ id: "d-20261226-01", title: "from the phone", goal: "Do it.", executor: "opus" });
  await held.waiting;
  await other(file, (q) => q.tasks.push({ ...structuredClone(q.tasks[0]!), id: "d-20261226-01", title: "from the phone" }));
  // Any look at the queue while the runner is still making it takes the other writer's copy.
  await inbox.list();
  held.go();
  await mine;
  assert.deepEqual(ids(await onDisk(file)).sort(), [ID, "d-20261226-01"].sort());
  assert.equal((await inbox.list()).length, 2);
});

test("a task another writer removed is not shown, not acted on and not written back", async (t) => {
  const { file, inbox } = await project(t);
  for (const act of [() => inbox.skip(ID), () => inbox.queueAdd(ID, "pc"), () => inbox.run(ID, { here: true }), () => inbox.reassign(ID, "claude")]) {
    const text = await readFile(file, "utf8");
    await other(file, (q) => void (q.tasks = []));
    await assert.rejects(act, (e: Error & { status?: number; statusCode?: number }) => /not found|no (such )?task/i.test(e.message));
    assert.deepEqual(await inbox.list(), []);
    assert.deepEqual((await onDisk(file)).tasks, []);
    await writeFile(file, text);
    assert.equal((await inbox.list()).length, 1);
  }
});

test("a task another writer removed or skipped leaves its line", async (t) => {
  const { file, inbox } = await project(t);
  // One self-work task is open, so a second one waits in its line.
  await other(file, (q) => {
    Object.assign(q.tasks[0]!, { runBy: "local", executor: "local", status: "queued", boardId: "T-9", boardState: "open" });
    for (const [n, id] of ["c-20261224-02", "c-20261224-03"].entries()) q.tasks.push({ ...structuredClone(q.tasks[0]!), id, title: id, status: "failed", boardId: `T-${10 + n}` });
  });
  await inbox.queueAdd("c-20261224-02", "pc");
  await inbox.queueAdd("c-20261224-03", "pc");
  assert.deepEqual(inbox.queues().local, ["c-20261224-02", "c-20261224-03"]);
  await other(file, (q) => {
    q.tasks = q.tasks.filter((x) => x.id !== "c-20261224-02");
    q.tasks.find((x) => x.id === "c-20261224-03")!.status = "skipped";
  });
  await inbox.list();
  assert.deepEqual(inbox.queues().local, []);
});

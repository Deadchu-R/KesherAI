import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { TASK, fakeCoder, inboxFor, setup } from "./inbox-test-kit.js";

/** Starts are decided on the queue file, under its lock (docs/KESHERD.md, "The task inbox"). */

const ID = "c-20261224-01";

async function project(t: TestContext) {
  const { root, repo } = await setup({ [ID]: TASK(ID, "opencode", "size: S\n") });
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  return { root, repo, file: join(root, "inbox.json") };
}

type Saved = { tasks: Array<{ id: string; status: string }> };
const onDisk = async (file: string) => (JSON.parse(await readFile(file, "utf8")) as Saved).tasks;

test("two runners pumping one waiting task: it runs once and stays on the queue", async (t) => {
  const { root, repo, file } = await project(t);
  const { coder, runs } = fakeCoder();
  const first = inboxFor(repo, root, coder).inbox;
  await first.sync();
  const second = inboxFor(repo, root, coder).inbox;
  assert.equal((await second.task(ID)).status, "waiting", "both hold it as waiting");
  await Promise.all([first.pumpOpencode(), second.pumpOpencode()]);
  await Promise.all([first.idle(), second.idle()]);
  assert.equal(runs.length, 1);
  assert.deepEqual((await onDisk(file)).map((x) => [x.id, x.status]), [[ID, "done"]]);
});

test("a task another writer skipped is not started", async (t) => {
  const { root, repo, file } = await project(t);
  const { coder, runs } = fakeCoder();
  const inbox = inboxFor(repo, root, coder).inbox;
  await inbox.sync();
  const saved = JSON.parse(await readFile(file, "utf8")) as Saved;
  saved.tasks[0]!.status = "skipped";
  await writeFile(file, JSON.stringify(saved));
  await inbox.pumpOpencode();
  await inbox.idle();
  assert.equal(runs.length, 0);
  assert.equal((await inbox.task(ID)).status, "skipped");
  assert.equal((await onDisk(file))[0]!.status, "skipped");
});

test("a start whose queue file cannot be written does not happen; the task is kept and runs later", async (t) => {
  const { root, repo, file } = await project(t);
  const { coder, runs } = fakeCoder();
  const inbox = inboxFor(repo, root, coder, {}, undefined, { claimRetryMs: 1 }).inbox;
  await inbox.sync();
  // A folder where the queue file belongs: it can be neither read nor written.
  const text = await readFile(file, "utf8");
  await rm(file);
  await mkdir(file);
  await inbox.pumpOpencode();
  await inbox.idle();
  assert.equal(runs.length, 0);
  assert.equal((await inbox.task(ID)).status, "waiting");
  await rm(file, { recursive: true });
  await writeFile(file, text);
  await inbox.pumpOpencode();
  await inbox.idle();
  assert.equal(runs.length, 1);
});

/** Two runners holding one failed self-work task in their lines, with a board that records what each opens. */
async function twoLocalLines(t: TestContext) {
  const { root, repo, file } = await project(t);
  const opened: string[] = [];
  const board = { read: async () => ({ tasks: [] }), change: async (by: string, ops: Array<{ op: string }>) => void opened.push(...ops.filter((o) => o.op === "reopen").map(() => by)) };
  const make = () => inboxFor(repo, root, undefined, {}, undefined, { board: board as never }).inbox;
  const first = make();
  await first.sync();
  const saved = JSON.parse(await readFile(file, "utf8")) as { tasks: Array<Record<string, unknown>> };
  Object.assign(saved.tasks[0]!, { runBy: "local", executor: "local", status: "failed", boardId: "T-1" });
  await writeFile(file, JSON.stringify(saved));
  const one = make();
  const two = make();
  await one.task(ID);
  await two.task(ID);
  opened.length = 0;
  return { file, one, two, opened };
}

test("two runners handing one task to self-work: its board item is opened once", async (t) => {
  const { file, one, two, opened } = await twoLocalLines(t);
  await Promise.all([one.queueAdd(ID, "pc"), two.queueAdd(ID, "pc")]);
  assert.deepEqual(opened, ["roee"]);
  assert.deepEqual((await onDisk(file)).map((x) => [x.id, x.status]), [[ID, "queued"]]);
});

test("two presses of 'give to a chat' open one chat; a chat that did not open leaves the task", async (t) => {
  const { root, repo, file } = await project(t);
  const inbox = inboxFor(repo, root, undefined).inbox;
  await inbox.sync();
  await assert.rejects(inbox.handToChat(ID, "a tester agent", () => Promise.reject(new Error("no chat"))), /no chat/);
  assert.equal((await onDisk(file))[0]!.status, "waiting");
  let opened = 0;
  const open = async () => `chat ${++opened}`;
  const both = await Promise.allSettled([inbox.handToChat(ID, "a tester agent", open), inbox.handToChat(ID, "a tester agent", open)]);
  assert.deepEqual(both.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
  assert.equal(opened, 1);
  assert.equal((await onDisk(file))[0]!.status, "skipped");
});

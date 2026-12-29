import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import Fastify from "fastify";
import { inboxFor } from "./inbox-test-kit.js";
import { askKesherdInboxEdit, askKesherdInboxLines } from "./kesherd-inbox.js";
import { askKesherdRoute, type KesherdPortOptions, type KesherdServices } from "./kesherd-port.js";
import { inboxRunLines, LogReader } from "./log-reader.js";
import { taskInboxRoutes } from "./routes/task-inbox.js";
import type { KesherServices } from "./services.js";
import { kesherdData, kesherdChild, removeAfterKesherd, stopChild } from "./test-utils.js";


const TOKEN = "test-token-0123456789";

async function folder(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "kesherd inbox "));
  t.after(() => removeAfterKesherd(dir));
  return dir;
}

/** A started kesherd over a free loopback port. */
async function kesherd(t: TestContext, data: string): Promise<KesherdPortOptions> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const child = kesherdChild(spawn(process.env.KESHERD_BIN!, [], { env: { ...process.env, KESHERD_PORT: String(port), KESHERD_TOKEN: TOKEN, ...(await kesherdData(data)) }, stdio: "ignore" }));
  t.after(() => stopChild(child));
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    const up = await fetch(`${url}/v1/status`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false);
    if (up) return { enabled: true, target: { url, token: TOKEN } };
    assert.ok(i < 100, "kesherd did not start");
    await new Promise((done) => setTimeout(done, 50));
  }
}

type Task = Record<string, unknown>;

const TASKS: Task[] = [
  { id: "c-20261223-01", title: "  Fix\n\tthe\u00a0thing  — שלום 😀", runBy: "ghostcli", status: "done", startedAt: 1_766_500_000_000, endedAt: 1_766_500_100_000.5, summary: "ok", diff: "+a\n-b", checks: [{ name: "tests", ok: false, note: "1 failed" }, { name: "lint", ok: true }] },
  { id: "c-20261223-02", title: "x".repeat(200), runBy: "", status: "failed", startedAt: 1_766_400_000_000, endedAt: 1_766_500_100_000, note: "boom ".repeat(100), researchReport: "long" },
  { id: "c-20261223-03", title: "waiting", runBy: "local", status: "waiting", startedAt: 0 },
  { id: "c-20261223-04", status: "skipped", endedAt: 1_766_300_000_000, checks: "none" },
];

const linesSource = async (dir: string, o?: KesherdPortOptions) => (await new LogReader({ root: dir, ...(o ? { kesherd: () => o } : {}) }).search("inbox-runs", {})).lines;

test("another writer's change of task-inbox.json stays at the runner's next save", async (t) => {
  const dir = await folder(t);
  const file = join(dir, "inbox.json");
  const { inbox } = inboxFor(dir, dir, undefined);
  await inbox.add({ title: "first", goal: "do it" });
  const saved = JSON.parse(await readFile(file, "utf8")) as { tasks: Task[] };
  await writeFile(file, JSON.stringify({ ...saved, tasks: [...saved.tasks, { ...saved.tasks[0], id: "outside-1", title: "outside" }] }));
  await inbox.add({ title: "second", goal: "do it too" });
  const after = JSON.parse(await readFile(file, "utf8")) as { tasks: Task[] };
  assert.deepEqual(after.tasks.map((x) => x.title), ["first", "outside", "second"]);
  assert.equal((await inbox.state(true)).tasks.length, 3, "and the runner has it too");
});

test("two runners on one queue file: neither's tasks or changes are lost", async (t) => {
  const dir = await folder(t);
  const file = join(dir, "inbox.json");
  const onDisk = async () => (JSON.parse(await readFile(file, "utf8")) as { tasks: Task[] }).tasks.map((x) => [x.title, x.status]);
  const first = inboxFor(dir, dir, undefined).inbox;
  const one = await first.add({ title: "one", goal: "do it" });
  const second = inboxFor(dir, dir, undefined).inbox;
  await second.add({ title: "two", goal: "do it" });
  await first.skip(one.id);
  const three = await second.add({ title: "three", goal: "do it" });
  await first.setPriority(one.id, "high");
  assert.deepEqual((await onDisk()).map(([title]) => title), ["one", "two", "three"]);
  assert.equal((await onDisk())[0]![1], "skipped");
  assert.equal((await second.task(one.id)).status, "skipped", "the second runner took the first one's change");
  assert.equal((await first.task(three.id)).title, "three");
});

test("a runner shows another writer's saved change without saving first", async (t) => {
  const dir = await folder(t);
  const first = inboxFor(dir, dir, undefined).inbox;
  const one = await first.add({ title: "one", goal: "do it" });
  const second = inboxFor(dir, dir, undefined).inbox;
  assert.equal((await second.task(one.id)).title, "one");
  await first.setPriority(one.id, "high");
  const two = await first.add({ title: "two", goal: "do it" });
  assert.equal((await second.task(one.id)).priority, "high");
  assert.deepEqual((await second.list()).map((x) => x.id), [one.id, two.id]);
});

test("the task inbox from kesherd is what the app reads from the file", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const dir = await folder(t);
  const o = await kesherd(t, dir);
  const file = join(dir, "task-inbox.json");
  const ask = (path: string) => askKesherdRoute(path, dir, o);
  assert.equal(await ask("/store/task-inbox/tasks"), '{"tasks":[]}');
  assert.deepEqual(await askKesherdInboxLines(dir, o), []);

  await writeFile(file, JSON.stringify({ tasks: TASKS, today: { date: "2026-12-23", used: 1 } }));
  const list = TASKS.map(({ diff: _d, researchReport: _r, ...x }) => x);
  assert.equal(await ask("/store/task-inbox/tasks"), JSON.stringify({ tasks: list }), "byte for byte");
  assert.equal(await ask(`/store/task-inbox/tasks/${String(TASKS[0]!.id)}`), JSON.stringify({ task: TASKS[0] }));
  assert.equal(await ask("/store/task-inbox/tasks/c-20261223-99"), undefined);
  assert.deepEqual(await askKesherdInboxLines(dir, o), inboxRunLines({ tasks: TASKS }));
  assert.deepEqual(await linesSource(dir, o), await linesSource(dir));

  // A title cut in the middle of an emoji, a damaged file: the app reads it itself.
  await writeFile(file, JSON.stringify({ tasks: [{ id: "a", title: `${"x".repeat(159)}😀`, startedAt: 5 }] }));
  assert.equal(await askKesherdInboxLines(dir, o), undefined);
  await writeFile(file, '{"tasks":[');
  assert.equal(await ask("/store/task-inbox/tasks"), undefined);
  assert.equal(await askKesherdInboxLines(dir, o), undefined);
  assert.deepEqual(await readdir(dir), ["kesherd", "task-inbox.json"], "nothing was written"); // "kesherd" is its own folder
});

test("a queue file the runner wrote reads the same from kesherd", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const dir = await folder(t);
  const o = await kesherd(t, dir);
  const runner = await folder(t);
  const written = join(runner, "task-inbox.json");
  const { inbox } = inboxFor(runner, runner, undefined, {}, undefined, { file: written });
  await inbox.add({ title: "Research: the thing", goal: "research only, no code. שלום" });
  await inbox.add({ title: "1. Add a button", goal: "add it", priority: "high" });
  // A copy: the runner may save again by itself.
  const text = await readFile(written, "utf8");
  await writeFile(join(dir, "task-inbox.json"), text);
  const { tasks } = JSON.parse(text) as { tasks: Task[] };
  assert.equal(tasks.length, 2);
  assert.equal(await askKesherdRoute("/store/task-inbox/tasks", dir, o), JSON.stringify({ tasks }), "byte for byte");
  assert.deepEqual(await askKesherdInboxLines(dir, o), inboxRunLines({ tasks }));
});

test("a field edit by kesherd leaves the file and answers as the runner does", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const dir = await folder(t);
  const { target } = await kesherd(t, dir);
  const before = process.env.KESHERD_TOKEN;
  process.env.KESHERD_TOKEN = TOKEN;
  t.after(() => void (before === undefined ? delete process.env.KESHERD_TOKEN : (process.env.KESHERD_TOKEN = before)));
  const services = { config: { kesherd: { enabled: true, url: target!.url } }, paths: { root: dir } } as unknown as KesherdServices;
  const file = join(dir, "task-inbox.json");
  const runner = await folder(t);
  const written = join(runner, "task-inbox.json");
  const { inbox } = inboxFor(runner, runner, undefined, {}, undefined, { file: written });
  const { id } = await inbox.add({ title: "1. Add a button", goal: "add it — שלום 😀", priority: "high" });
  // Adding starts the runner's own saves (its pumps), and its first line order fills in the day's counters: one edit
  // first, then wait until the file stays as it is.
  await inbox.setCategory(id, "1");
  for (let last = "", now = await readFile(written, "utf8"); last !== now; now = await readFile(written, "utf8")) {
    last = now;
    await new Promise((done) => setTimeout(done, 500));
  }
  const edits: Array<[{ category: string } | { on: boolean }, () => Promise<unknown>]> = [
    [{ category: "study" }, () => inbox.setCategory(id, "study")],
    [{ on: true }, () => inbox.setOnlyThis(id, true)],
    [{ category: "0a" }, () => inbox.setCategory(id, "0a")],
  ];
  for (const [edit, inApp] of edits) {
    // A copy from just before: the runner may save again by itself.
    await inbox.list();
    await writeFile(file, await readFile(written, "utf8"));
    const answered = await inApp();
    const byKesherd = await askKesherdInboxEdit(id, edit, services);
    assert.equal(JSON.stringify(byKesherd), JSON.stringify(answered), "the same answer");
    assert.equal(await readFile(file, "utf8"), await readFile(written, "utf8"), "byte for byte");
  }

  // What the app keeps: no such task, an unknown or cleared category, "only this" off, kesherd off.
  const left = await readFile(file, "utf8");
  assert.equal(await askKesherdInboxEdit("c-nothing", { on: true }, services), undefined);
  for (const edit of [{ category: "" }, { category: "nothing" }, { on: false }]) assert.equal(await askKesherdInboxEdit(id, edit, services), undefined);
  const off = { ...services, config: { ...services.config, kesherd: { enabled: false } } } as unknown as KesherdServices;
  assert.equal(await askKesherdInboxEdit(id, { on: true }, off), undefined);
  assert.equal(await readFile(file, "utf8"), left);
});

test("the category and only-this routes: kesherd writes, the runner has it at once", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const dir = await folder(t);
  const { target } = await kesherd(t, dir);
  const before = process.env.KESHERD_TOKEN;
  process.env.KESHERD_TOKEN = TOKEN;
  t.after(() => void (before === undefined ? delete process.env.KESHERD_TOKEN : (process.env.KESHERD_TOKEN = before)));
  const { inbox } = inboxFor(dir, dir, undefined, {}, undefined, { file: join(dir, "task-inbox.json"), sharedQueue: () => true });
  const { id } = await inbox.add({ title: "1. Add a button", goal: "add it" });
  // The app's own edits must not run: the answer and the file are kesherd's.
  inbox.setCategory = inbox.setOnlyThis = () => Promise.reject(new Error("the app wrote"));
  const app = Fastify();
  t.after(() => app.close());
  const services = { config: { kesherd: { enabled: true, url: target!.url } }, paths: { root: dir } } as unknown as KesherServices;
  await taskInboxRoutes(app, services, inbox);
  for (const [path, payload] of [["category", { category: "study" }], ["only-this", { on: true }]] as const) {
    const r = await app.inject({ method: "PUT", url: `/api/task-inbox/tasks/${id}/${path}`, payload });
    assert.equal(r.statusCode, 200, r.body);
  }
  const task = await inbox.task(id);
  assert.deepEqual([task.category, task.categoryManual, task.onlyThis], ["study", true, true]);
  const missing = await app.inject({ method: "PUT", url: "/api/task-inbox/tasks/c-nothing/only-this", payload: { on: true } });
  assert.match(missing.body, /the app wrote/, "a task kesherd does not have is the app's to answer");
});

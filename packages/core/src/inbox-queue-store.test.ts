import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { InboxQueueStore } from "./inbox-queue-store.js";

interface Queue {
  tasks: Array<{ id: string; status: string; note?: string }>;
  today: { date: string; used: number };
}

const empty = (): Queue => ({ tasks: [], today: { date: "2026-12-24", used: 0 } });
const task = (id: string) => ({ id, status: "waiting" });

async function folder(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "kesher queue "));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  const file = join(dir, "data", "task-inbox.json");
  return { dir: join(dir, "data"), file, onDisk: async () => JSON.parse(await readFile(file, "utf8")) as Queue };
}

test("one writer: the file is its copy, and nothing else is left in the folder", async (t) => {
  const { dir, file, onDisk } = await folder(t);
  const store = new InboxQueueStore(file);
  const q = empty();
  q.tasks.push(task("a"));
  assert.equal(await store.write(q), undefined);
  q.tasks.length = 0;
  assert.equal(await store.write(q), undefined);
  assert.deepEqual(await onDisk(), empty());
  assert.deepEqual(await readdir(dir), ["task-inbox.json"]);
});

test("two writers, writing at once, lose nothing of each other's", async (t) => {
  const { file, onDisk } = await folder(t);
  const stores = [new InboxQueueStore(file), new InboxQueueStore(file)];
  const queues = [empty(), empty()];
  await Promise.all(
    stores.map(async (store, w) => {
      for (let i = 0; i < 8; i++) {
        queues[w]!.tasks.push(task(`${w}-${i}`));
        queues[w]!.today.used++;
        await store.write(queues[w]!);
      }
    }),
  );
  const after = await onDisk();
  assert.equal(after.tasks.length, 16);
  assert.equal(new Set(after.tasks.map((x) => x.id)).size, 16);
  assert.equal(after.today.used, 16);
});

test("another writer's change stays; when both changed one thing, both sides are kept aside", async (t) => {
  const { dir, file, onDisk } = await folder(t);
  const first = new InboxQueueStore(file);
  const mine = empty();
  mine.tasks.push(task("a"), task("b"));
  await first.write(mine);
  const second = new InboxQueueStore(file);
  const theirs = JSON.parse(await second.read()) as Queue;
  theirs.tasks[0]!.status = "skipped";
  await second.write(theirs);
  mine.tasks[1]!.note = "mine";
  await first.write(mine);
  assert.deepEqual((await onDisk()).tasks, [{ id: "a", status: "skipped" }, { id: "b", status: "waiting", note: "mine" }]);
  assert.equal((await readdir(dir)).length, 1);
  await second.write(theirs);
  theirs.tasks[0]!.note = "theirs";
  await second.write(theirs);
  mine.tasks[0]!.note = "mine too";
  assert.equal((await first.write(mine))?.lost, true);
  const aside = (await readdir(dir)).find((f) => f.startsWith("task-inbox.json.conflict-"))!;
  const kept = JSON.parse(await readFile(join(dir, aside), "utf8")) as { mine: Queue; file: Queue };
  assert.equal(kept.mine.tasks[0]!.note, "mine too");
  assert.equal(kept.file.tasks[0]!.note, "theirs");
});

test("a file this writer never read is merged, not written over; a damaged one is copied aside", async (t) => {
  const { dir, file, onDisk } = await folder(t);
  const first = new InboxQueueStore(file);
  const q = empty();
  q.tasks.push(task("a"));
  await first.write(q);
  const fresh = empty();
  await new InboxQueueStore(file).write(fresh);
  assert.deepEqual((await onDisk()).tasks, [task("a")]);
  await writeFile(file, '{"tasks":[');
  await first.write(q);
  assert.deepEqual((await onDisk()).tasks, [task("a")]);
  const aside = (await readdir(dir)).find((f) => f.startsWith("task-inbox.json.damaged-"))!;
  assert.equal(await readFile(join(dir, aside), "utf8"), '{"tasks":[');
});

test("two writers deciding one start at once: one starts it", async (t) => {
  const { file, onDisk } = await folder(t);
  const q = empty();
  q.tasks.push(task("a"));
  await new InboxQueueStore(file).write(q);
  const starts: number[] = [];
  const writers = await Promise.all(
    [0, 1].map(async () => {
      const store = new InboxQueueStore(file);
      return { store, q: JSON.parse(await store.read()) as Queue };
    }),
  );
  await Promise.all(
    writers.map(({ store, q }, w) =>
      store.write(q, () => {
        if (q.tasks[0]!.status !== "waiting") return;
        q.tasks[0]!.status = "running";
        starts.push(w);
      }),
    ),
  );
  assert.equal(starts.length, 1);
  assert.equal((await onDisk()).tasks[0]!.status, "running");
});

test("refresh takes another writer's change and writes no queue", async (t) => {
  const { dir, file, onDisk } = await folder(t);
  const store = new InboxQueueStore(file);
  const mine = empty();
  assert.equal(await store.refresh(mine), undefined);
  mine.tasks.push(task("a"));
  await store.write(mine);
  const other = JSON.stringify({ ...empty(), tasks: [task("a"), task("b")] });
  await writeFile(file, other);
  mine.tasks[0]!.note = "not saved yet";
  assert.deepEqual((await store.refresh(mine))?.taken, ["b"]);
  assert.equal(await readFile(file, "utf8"), other);
  assert.equal(await store.refresh(mine), undefined);
  await store.write(mine);
  assert.deepEqual((await onDisk()).tasks, [{ ...task("a"), note: "not saved yet" }, task("b")]);
  assert.deepEqual(await readdir(dir), ["task-inbox.json"]);
});

test("while the file is not shared: written as the copy, no lock and no reread; turned on, it takes another writer's change", async (t) => {
  const { dir, file, onDisk } = await folder(t);
  let shared = false;
  const store = new InboxQueueStore(file, () => shared);
  const mine = empty();
  mine.tasks.push(task("a"));
  await store.write(mine);
  await writeFile(`${file}.lock`, "");
  await writeFile(file, JSON.stringify({ ...empty(), tasks: [task("a"), task("outside")] }));
  assert.equal(await store.refresh(mine), undefined);
  let decided = false;
  await store.write(mine, () => (decided = true));
  assert.ok(decided);
  assert.deepEqual((await onDisk()).tasks, [task("a")]);
  await rm(`${file}.lock`);
  assert.deepEqual(await readdir(dir), ["task-inbox.json"]);
  shared = true;
  await writeFile(file, JSON.stringify({ ...empty(), tasks: [task("a"), task("b")] }));
  assert.deepEqual((await store.write(mine))?.taken, ["a", "b"]);
  assert.deepEqual((await onDisk()).tasks, [task("a"), task("b")]);
});

test("changed: only another writer's save, and never while the file is not shared", async (t) => {
  const { file } = await folder(t);
  let shared = true;
  const store = new InboxQueueStore(file, () => shared);
  const q = empty();
  await store.write(q);
  assert.equal(store.changed(), false);
  const other = new InboxQueueStore(file);
  const theirs = JSON.parse(await other.read()) as Queue;
  theirs.tasks.push(task("b"));
  await other.write(theirs);
  assert.equal(store.changed(), true);
  shared = false;
  assert.equal(store.changed(), false);
  shared = true;
  await store.refresh(q);
  assert.equal(store.changed(), false);
  assert.deepEqual(q.tasks, [task("b")]);
});

test("turned off after being shared: the other writer's last save is not written over; then the app writes alone", async (t) => {
  const { file, onDisk } = await folder(t);
  let shared = true;
  const store = new InboxQueueStore(file, () => shared);
  const mine = empty();
  await store.write(mine);
  const other = new InboxQueueStore(file);
  const theirs = JSON.parse(await other.read()) as Queue;
  theirs.tasks.push(task("late"));
  await other.write(theirs);
  shared = false;
  mine.tasks.push(task("mine"));
  await store.write(mine);
  assert.deepEqual((await onDisk()).tasks.map((x) => x.id).sort(), ["late", "mine"]);
  await writeFile(file, JSON.stringify(empty()));
  await store.write(mine);
  assert.deepEqual((await onDisk()).tasks.map((x) => x.id).sort(), ["late", "mine"], "alone again: no reread");
});

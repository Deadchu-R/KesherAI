import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claimGroup, type LockProbe } from "./group-lock.js";
import type { TaskEngine } from "./inbox-engine.js";
import { TaskInbox, type RunCmd } from "./inbox-runner.js";
import { kesherdRunsTasks, kesherdSettings, seatTaskEngine, type TaskSwitchOptions } from "./task-engine-switch.js";

const KESHERD_PID = 4_000_001;

/** This process, beside a made-up kesherd that is there while `kesherd.alive`. */
function computer(kesherd: { alive: boolean }): LockProbe {
  return { pid: process.pid, now: () => Date.now(), booted: () => 0, alive: (pid) => pid === process.pid || (pid === KESHERD_PID && kesherd.alive) };
}

const asKesherd = (kesherd: { alive: boolean }): LockProbe => ({ ...computer(kesherd), pid: KESHERD_PID });

function fake(name: string) {
  const watchers = new Set<() => void>();
  const seen = { closed: 0, proposals: 0, watchers };
  const engine = {
    who: () => name,
    onChange: (cb: () => void) => (watchers.add(cb), () => void watchers.delete(cb)),
    useDesignProposals: () => void seen.proposals++,
    close: async () => void seen.closed++,
  };
  return { engine: engine as unknown as TaskEngine & { close: () => Promise<void> }, seen };
}

const who = (engine: TaskEngine) => (engine as unknown as { who: () => string }).who();
const until = async (done: () => boolean) => {
  for (let i = 0; i < 500 && !done(); i++) await new Promise((r) => setTimeout(r, 4));
  assert.ok(done(), "it did not happen");
};

async function inFolder(run: (file: string, dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "kesher-task-switch-"));
  try {
    await run(join(dir, "task-inbox.json"), dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function seat(file: string, over: Partial<TaskSwitchOptions> = {}) {
  const made = { app: fake("app"), kesherd: fake("kesherd"), built: [] as string[], said: [] as string[], held: undefined as undefined | (() => boolean) };
  const seated = seatTaskEngine({
    file,
    chosen: false,
    app: (held) => ((made.held = held), made.built.push("app"), made.app.engine),
    kesherd: () => (made.built.push("kesherd"), made.kesherd.engine),
    say: (what) => made.said.push(what),
    pollMs: 4,
    ...over,
  });
  return { ...made, seated, held: () => made.held };
}

test("kesherd is chosen only with the new engine on and the setting saying so", () => {
  assert.equal(kesherdRunsTasks({ kesherd: {}, taskInbox: {} }), false);
  assert.equal(kesherdRunsTasks({ kesherd: { enabled: true }, taskInbox: {} }), false);
  assert.equal(kesherdRunsTasks({ kesherd: { enabled: true }, taskInbox: { engine: "app" } }), false);
  assert.equal(kesherdRunsTasks({ kesherd: { enabled: false }, taskInbox: { engine: "kesherd" } }), false);
  assert.equal(kesherdRunsTasks({ kesherd: { enabled: true }, taskInbox: { engine: "kesherd" } }), true);
});

test("kesherd is told the inbox is its own only while it is chosen", () => {
  const taskInbox = { engine: "kesherd" as const, enabled: true };
  assert.deepEqual(kesherdSettings({ kesherd: { enabled: true }, taskInbox }), taskInbox);
  assert.deepEqual(kesherdSettings({ kesherd: { enabled: false }, taskInbox }), { engine: "app", enabled: true });
  assert.equal(taskInbox.engine, "kesherd");
});

test("never chosen: the app's runner, with no lock and no file", () =>
  inFolder(async (file, dir) => {
    const s = seat(file);
    assert.equal(s.seated.engine, s.app.engine);
    assert.equal(s.held(), undefined);
    await s.seated.close();
    assert.deepEqual(await readdir(dir), []);
  }));

test("chosen: only the adapter is built, a record is left, and kesherd can take the inbox", () =>
  inFolder(async (file, dir) => {
    const kesherd = { alive: true };
    const s = seat(file, { chosen: true, probe: computer(kesherd) });
    assert.deepEqual(s.built, ["kesherd"]);
    assert.deepEqual(await readdir(dir), ["task-inbox.json.engine.1"]);
    assert.ok("lock" in claimGroup(file, "kesherd", asKesherd(kesherd)));
    await s.seated.close();
    assert.equal(s.kesherd.seen.closed, 1);
    // The app restarts with the same setting while kesherd runs on: the adapter again, and nothing is claimed.
    const again = seat(file, { chosen: true, probe: computer(kesherd) });
    assert.deepEqual(again.built, ["kesherd"]);
    assert.ok("heldBy" in claimGroup(file, "app", computer(kesherd)));
  }));

test("switched back while kesherd still has it: the app's runner is built only after kesherd lets go", () =>
  inFolder(async (file) => {
    const kesherd = { alive: true };
    const theirs = claimGroup(file, "kesherd", asKesherd(kesherd));
    assert.ok("lock" in theirs);
    const s = seat(file, { probe: computer(kesherd) });
    let changes = 0;
    s.seated.engine.onChange(() => changes++);
    s.seated.engine.useDesignProposals(async () => []);
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(s.built, ["kesherd"]);
    assert.deepEqual(s.said, ["waiting"]);
    assert.equal(who(s.seated.engine), "kesherd");

    theirs.lock.release();
    await until(() => s.built.length === 2);
    assert.equal(who(s.seated.engine), "app");
    assert.equal(s.held()?.(), true);
    assert.deepEqual([s.app.seen.proposals, s.app.seen.watchers.size, changes, s.kesherd.seen.closed], [1, 1, 1, 1]);
    assert.deepEqual(s.said, ["waiting"]);
    // Now kesherd is the one refused.
    assert.ok("heldBy" in claimGroup(file, "kesherd", asKesherd(kesherd)));
    await s.seated.close();
  }));

test("a kesherd that died with the inbox is taken over, and the owner is told", () =>
  inFolder(async (file) => {
    const kesherd = { alive: true };
    assert.ok("lock" in claimGroup(file, "kesherd", asKesherd(kesherd)));
    const s = seat(file, { probe: computer(kesherd) });
    assert.deepEqual(s.built, ["kesherd"]);
    kesherd.alive = false;
    await until(() => s.built.length === 2);
    assert.deepEqual(s.said, ["waiting", "tookOver"]);
    await s.seated.close();
    // A restart of the app in the same process keeps the lock it has.
    const again = seat(file, { probe: computer(kesherd) });
    assert.deepEqual([again.built, again.said], [["app"], []]);
    await again.seated.close();
  }));

test("an owner record that cannot be read starts no runner", () =>
  inFolder(async (file) => {
    await writeFile(`${file}.engine.3`, "not a record");
    const s = seat(file);
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(s.built, ["kesherd"]);
    await s.seated.close();
  }));

test("switching back loses no task: the app's runner reads the file kesherd left", () =>
  inFolder(async (file, dir) => {
    const NOT_GIT: RunCmd = async () => ({ code: 1, out: "not in tests" });
    const runner = () =>
      new TaskInbox({
        settings: () => ({ enabled: false, repo: "", branch: "kesher-inbox" }),
        file,
        git: NOT_GIT,
        run: NOT_GIT,
        startAgent: () => Promise.reject(new Error("nothing starts here")),
        notify: () => undefined,
        busy: async () => ({ free: true, reasons: [] }),
      });
    const first = runner();
    await first.add({ title: "made up", goal: "Build it." });
    await first.add({ title: "held", goal: "Build it too.", held: true });
    const listed = async (inbox: TaskEngine) => (await inbox.list()).map((t) => `${t.id} ${t.status}`).sort();
    const tasks = await listed(first);
    assert.equal(tasks.length, 2);

    const kesherd = { alive: true };
    seat(file, { chosen: true, probe: computer(kesherd) });
    const theirs = claimGroup(file, "kesherd", asKesherd(kesherd));
    assert.ok("lock" in theirs);
    const before = await readFile(file, "utf8");
    let mine: TaskInbox | undefined;
    const s = seat(file, { probe: computer(kesherd), app: () => (mine = runner()) });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(await readFile(file, "utf8"), before, "nothing is read or written while kesherd has it");
    theirs.lock.release();
    await until(() => mine !== undefined);
    assert.deepEqual(await listed(s.seated.engine), tasks);
    assert.ok((await readdir(dir)).some((n) => n.startsWith("task-inbox.json.engine.")));
    await mine!.stopAll();
    await s.seated.close();
  }));

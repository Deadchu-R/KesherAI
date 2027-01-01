/**
 * No run starts while the project's drive is away or a drive is short of room: the app's runner here, and the engine in
 * kesherd (kesher-core/tests/task_space.rs), are held to the same notes. Runs without a built kesherd.
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { TaskInbox, type RunCmd } from "./inbox-runner.js";
import { rmRetry } from "./test-util.js";

interface Case {
  name: string;
  free: number;
  system: number;
  game?: boolean;
  gone?: boolean;
  note: string;
}

const fixture = JSON.parse(await readFile(new URL("../../../apps/kesherd/crates/kesher-core/tests/fixtures/task-space.json", import.meta.url), "utf8")) as { queue: { tasks: { id: string }[] }; cases: Case[] };

/** The system drive's guard pauses below this (drive-guard.ts). */
const PAUSE_BELOW = 20 * 1024 ** 3;
const NOT_GIT: RunCmd = async () => ({ code: 1, out: "not in tests" });

for (const c of fixture.cases) {
  test(`the app's runner holds a task: ${c.name}`, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "kesher-task-space-"));
    t.after(() => rmRetry(dir));
    const repo = join(dir, "project");
    for (const folder of c.gone ? [] : [".git", ".kesher/worktrees/one", ".kesher/worktrees/two"]) await mkdir(join(repo, folder), { recursive: true });
    const file = join(dir, "task-inbox.json");
    await writeFile(file, JSON.stringify(fixture.queue));
    const inbox = new TaskInbox({
      settings: () => ({ enabled: true, repo, branch: "kesher-inbox" }),
      file,
      git: NOT_GIT,
      run: NOT_GIT,
      startAgent: () => Promise.reject(new Error("nothing starts here")),
      notify: () => undefined,
      busy: async () => ({ free: true, reasons: [] }),
      freeBytes: async () => c.free,
      lowSpace: () => c.system < PAUSE_BELOW,
      gameActive: () => c.game === true,
    });
    await assert.rejects(inbox.run(fixture.queue.tasks[0]!.id, { here: true }), (e: Error) => {
      assert.equal(e.message, c.note);
      return true;
    });
    await inbox.stopAll();
  });
}

/**
 * The reads the app makes on the task engine, on the app's own runner: the same made-up queue file and answers that
 * apps/kesherd/crates/kesher-core/tests/task_app_reads.rs holds kesherd's engine to.
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { TaskInbox } from "./inbox-runner.js";

test("the app's runner answers the reads kesherd's engine is held to", async () => {
  const made = JSON.parse(await readFile(new URL("../../../apps/kesherd/crates/kesher-core/tests/fixtures/task-app-reads.json", import.meta.url), "utf8")) as {
    now: number;
    settings: Record<string, unknown>;
    queue: unknown;
    expect: Record<string, unknown> & { state: Record<string, unknown>; newestFirst: string[]; unskipped: { id: string; status: string } };
  };
  const dir = await mkdtemp(join(tmpdir(), "kesher-reads-"));
  const file = join(dir, "task-inbox.json");
  await writeFile(file, JSON.stringify(made.queue));
  const none = async () => ({ code: 1, out: "not in tests" });
  const inbox = new TaskInbox({ settings: () => made.settings, file, git: none, run: none, startAgent: () => Promise.reject(new Error("no")), notify: () => undefined, busy: async () => ({ free: true, reasons: [] }), now: () => made.now });
  const plain = (v: unknown) => (v === undefined ? null : (JSON.parse(JSON.stringify(v)) as unknown));
  try {
    const { expect } = made;
    assert.deepEqual(plain(await inbox.quotaMoves()), expect.quotaMoves);
    for (const name of ["runningTask", "openSteps", "openAsks", "limitsView", "modelNames", "researchBacklog", "agQuotaSummary", "lastCleanup"] as const) {
      assert.deepEqual(plain(inbox[name]()), expect[name], name);
    }
    const state = await inbox.state(true);
    for (const [key, want] of Object.entries(expect.state)) assert.deepEqual(plain(state[key as keyof typeof state]), want, key);
    assert.deepEqual(state.tasks.map((t) => t.id), expect.newestFirst);
    const task = await inbox.unskip(expect.unskipped.id);
    assert.equal(task.status, expect.unskipped.status);
    assert.equal(await inbox.dropResearch(["docs/research/a.md"]), expect.dropped);
  } finally {
    await inbox.stopAll();
    await rm(dir, { recursive: true, force: true });
  }
});

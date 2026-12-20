import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { TASK, fakeCoder, inboxFor, setup, syncAndRun } from "./inbox-test-kit.js";

/**
 * A run that throws before its own cleanup (work-folder installs, a save) must not leave the task "running" with the
 * executor's stop entry set: the executor then showed as busy and the queue never started the next task.
 */

test("opencode: a start that throws after 'running' fails the task and frees the executor", async () => {
  const { root, repo } = await setup({ "c-20261220-01": TASK("c-20261220-01", "opencode", "size: S\n") });
  const { coder } = fakeCoder();
  const { inbox } = inboxFor(repo, root, coder);
  try {
    (inbox as unknown as { installDeps: () => Promise<void> }).installDeps = () => Promise.reject(new Error("install exploded"));
    await syncAndRun(inbox).catch(() => undefined);
    const t = await inbox.task("c-20261220-01");
    assert.equal(t.status, "failed");
    assert.match(t.note ?? "", /install exploded/);
    const priv = inbox as unknown as { opencodeStop?: unknown; geminiCodeStop?: unknown; ghostcliStops: Map<string, unknown> };
    assert.equal(priv.opencodeStop, undefined);
    assert.equal(priv.geminiCodeStop, undefined);
    assert.equal(priv.ghostcliStops.size, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the night release frees a stop entry with no running task and leaves a live one", async () => {
  const { root, repo } = await setup({ "c-20261220-02": TASK("c-20261220-02", "opencode", "size: S\n"), "c-20261220-03": TASK("c-20261220-03", "opencode", "size: S\n") });
  const { coder } = fakeCoder();
  let clock = Date.now();
  let game = false;
  const { inbox } = inboxFor(repo, root, coder, {}, () => clock, { gameActive: () => game });
  try {
    await inbox.sync();
    const priv = inbox as unknown as { opencodeStop?: { id: string; ctl: AbortController }; saved: { tasks: Array<{ id: string; status: string }> } };
    const entry = (id: string) => ({ id, ctl: new AbortController() });
    // A live run (status running) is never released, however long it takes.
    priv.saved.tasks.find((x) => x.id === "c-20261220-02")!.status = "running";
    priv.opencodeStop = entry("c-20261220-02");
    assert.deepEqual(await inbox.releaseStuckBusy(), []);
    clock += 30 * 60_000;
    assert.deepEqual(await inbox.releaseStuckBusy(), []);
    assert.equal(priv.opencodeStop?.id, "c-20261220-02");
    // A stop entry of a task that failed: seen once, then freed after the grace time; never while a game runs.
    priv.saved.tasks.find((x) => x.id === "c-20261220-02")!.status = "failed";
    assert.deepEqual(await inbox.releaseStuckBusy(), []);
    clock += 10 * 60_000;
    game = true;
    assert.deepEqual(await inbox.releaseStuckBusy(), []);
    game = false;
    const freed = await inbox.releaseStuckBusy();
    assert.equal(freed.length, 1);
    assert.match(freed[0]!, /OpenCode was stuck as busy on c-20261220-02/);
    assert.equal(priv.opencodeStop, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the night release frees an orphaned Antigravity slot, not a live one", async () => {
  const { root, repo } = await setup({ "c-20261220-04": TASK("c-20261220-04", "antigravity", "size: S\n") });
  const { coder } = fakeCoder();
  let clock = Date.now();
  let game = false;
  const { inbox } = inboxFor(repo, root, coder, {}, () => clock, { gameActive: () => game });
  try {
    await inbox.sync();
    const priv = inbox as unknown as { active?: { id: string; done: Promise<void>; end: () => void }; saved: { tasks: Array<{ id: string; status: string }> } };
    let ended = false;
    let end!: () => void;
    const done = new Promise<void>((r) => (end = r)).then(() => void (ended = true));
    priv.active = { id: "c-20261220-04", done, end };
    const t = priv.saved.tasks.find((x) => x.id === "c-20261220-04")!;
    t.status = "running";
    assert.deepEqual(await inbox.releaseStuckBusy(), []);
    clock += 30 * 60_000;
    assert.deepEqual(await inbox.releaseStuckBusy(), []);
    assert.equal(priv.active?.id, "c-20261220-04");
    t.status = "needs-approval";
    clock += 30 * 60_000;
    assert.deepEqual(await inbox.releaseStuckBusy(), []);
    t.status = "waiting";
    assert.deepEqual(await inbox.releaseStuckBusy(), []);
    clock += 10 * 60_000;
    game = true;
    assert.deepEqual(await inbox.releaseStuckBusy(), []);
    game = false;
    const freed = await inbox.releaseStuckBusy();
    assert.equal(freed.length, 1);
    assert.match(freed[0]!, /Antigravity was stuck as busy on c-20261220-04/);
    assert.equal(priv.active, undefined);
    await done;
    assert.equal(ended, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

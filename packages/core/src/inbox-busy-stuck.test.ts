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
    priv.active = { id: t.id, done, end };
    assert.deepEqual(await inbox.releaseStuckBusy(), [], "a replacement slot starts its own grace period");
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

test("the night release keeps an Antigravity run or agent alive even when the inbox row changes", async () => {
  const id = "c-20261220-08";
  const { root, repo } = await setup({ [id]: TASK(id, "antigravity", "size: S\n") });
  const { coder } = fakeCoder();
  let clock = Date.now();
  const { inbox } = inboxFor(repo, root, coder, { hangMinutes: 10 }, () => clock);
  try {
    await inbox.sync();
    const slot = { id, running: true, done: new Promise<void>(() => undefined), end: () => assert.fail("Released a live slot") };
    let cancelled = false;
    const agent = { cancel: async () => void (cancelled = true) };
    const priv = inbox as unknown as {
      active?: typeof slot & { agent?: typeof agent };
      saved: { tasks: Array<{ id: string; status: string; updatedAt?: number }> };
    };
    priv.active = slot;
    for (let i = 0; i < 2; i++) {
      clock += 11 * 60_000;
      assert.deepEqual(await inbox.releaseStuckBusy(), []);
      assert.equal(priv.active, slot);
    }

    const live = { ...slot, running: false, agent };
    priv.active = live;
    const row = priv.saved.tasks.find((t) => t.id === id)!;
    row.status = "running";
    row.updatedAt = clock - 11 * 60_000;
    assert.deepEqual(await inbox.releaseStuckBusy(), []);
    priv.saved.tasks.splice(priv.saved.tasks.indexOf(row), 1);
    assert.deepEqual(await inbox.releaseStuckBusy(), []);
    clock += 11 * 60_000;
    assert.deepEqual(await inbox.releaseStuckBusy(), []);
    assert.equal(priv.active, live);
    assert.equal(cancelled, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/** The no-progress watchdog (taskInbox.hangMinutes): a hung run is aborted and its executor freed. */
type HangPriv = { opencodeStop?: { id: string; ctl: AbortController; why?: string }; opencodeRun?: Promise<void>; hangGraceMs: number; saved: { tasks: Array<{ id: string; status: string; note?: string; updatedAt?: number; runBy: string; boardState?: string }> } };

test("the hang watchdog aborts a running task with no progress, frees the executor and names the note", async () => {
  const { root, repo } = await setup({ "c-20261220-05": TASK("c-20261220-05", "opencode", "size: S\n") });
  const { coder } = fakeCoder();
  let clock = Date.now();
  const { inbox } = inboxFor(repo, root, coder, {}, () => clock, { gameActive: () => true });
  try {
    await inbox.sync();
    const priv = inbox as unknown as HangPriv;
    const t = priv.saved.tasks.find((x) => x.id === "c-20261220-05")!;
    t.status = "running";
    t.updatedAt = clock;
    const ctl = new AbortController();
    const entry = { id: t.id, ctl, why: undefined as string | undefined };
    priv.opencodeStop = entry;
    // The run ends when aborted, as a real one does, and its own finish writes the note from `why`.
    priv.opencodeRun = new Promise<void>((r) => ctl.signal.addEventListener("abort", () => void ((t.status = "failed"), (t.note = "stopped by run"), r())));
    clock += 44 * 60_000;
    assert.deepEqual(await inbox.releaseHung(), []);
    t.status = "needs-approval";
    clock += 120 * 60_000;
    assert.deepEqual(await inbox.releaseHung(), [], "an approval wait is never judged");
    t.status = "running";
    t.updatedAt = clock;
    clock += 46 * 60_000;
    const lines = await inbox.releaseHung();
    assert.equal(lines.length, 1);
    assert.match(lines[0]!, /OpenCode run c-20261220-05 had no progress for 45 minutes/);
    assert.equal(ctl.signal.aborted, true);
    assert.equal(entry.why, "stall");
    assert.equal(t.status, "failed");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the hang watchdog frees a run that ignores its abort, by force, and the night report mentions it", async () => {
  const { root, repo } = await setup({ "c-20261220-06": TASK("c-20261220-06", "opencode", "size: S\n") });
  const { coder } = fakeCoder();
  let clock = Date.now();
  const { inbox } = inboxFor(repo, root, coder, { hangMinutes: 10 }, () => clock);
  try {
    await inbox.sync();
    const priv = inbox as unknown as HangPriv;
    priv.hangGraceMs = 5;
    const t = priv.saved.tasks.find((x) => x.id === "c-20261220-06")!;
    t.status = "running";
    t.updatedAt = clock;
    priv.opencodeStop = { id: t.id, ctl: new AbortController() };
    priv.opencodeRun = new Promise<void>(() => undefined);
    clock += 11 * 60_000;
    const lines = await inbox.releaseStuckBusy();
    assert.match(lines[0] ?? "", /had no progress for 10 minutes; stopped and the executor released/);
    assert.equal(t.status, "failed");
    assert.equal(t.note, "No progress for 10 minutes: stopped.");
    assert.equal(priv.opencodeStop, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the hang watchdog is off at 0, and judges a local-model task the same", async () => {
  const { root, repo } = await setup({ "c-20261220-07": TASK("c-20261220-07", "opencode", "size: S\n"), "c-20261220-08": TASK("c-20261220-08", "opencode", "size: S\n") });
  const { coder } = fakeCoder();
  let clock = Date.now();
  const settings: Record<string, unknown> = { hangMinutes: 0 };
  const { inbox } = inboxFor(repo, root, coder, settings, () => clock);
  try {
    await inbox.sync();
    const priv = inbox as unknown as HangPriv;
    const t = priv.saved.tasks.find((x) => x.id === "c-20261220-08")!;
    Object.assign(t, { status: "running", runBy: "local", boardState: "claimed", updatedAt: clock });
    clock += 600 * 60_000;
    assert.deepEqual(await inbox.releaseHung(), []);
    settings.hangMinutes = 45;
    const lines = await inbox.releaseHung();
    assert.match(lines[0] ?? "", /Local run c-20261220-08 had no progress for 45 minutes/);
    assert.equal(t.status, "failed");
    assert.equal(t.boardState, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

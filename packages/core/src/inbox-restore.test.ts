import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { InboxStatus, InboxTaskView } from "@kesher/shared";
import { KEEP_FAILED_MS, capTasks, restorableAge } from "./inbox-closed.js";
import { TASK, fakeCoder, inboxFor, setup, sh } from "./inbox-test-kit.js";
import { ownerHold } from "./task-inbox.js";
import { rmRetry } from "./test-util.js";

const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10).replace(/-/g, "");
const view = (id: string, status: InboxStatus, endedAt: number) => ({ id, status, endedAt }) as InboxTaskView;

test("cap: failed and partial tasks are dropped last for 30 days; older ones go before recent done ones", () => {
  const now = Date.now();
  const d = 86_400_000;
  const list = [view("old-fail", "failed", now - 40 * d), view("young-fail", "failed", now - 10 * d), view("young-partial", "partial", now - 10 * d), view("old-done", "done", now - 20 * d), view("new-done", "done", now - d)];
  assert.deepEqual(capTasks(list, 4, now).dropped.map((t) => t.id), ["old-done"]);
  assert.deepEqual(capTasks(list, 3, now).dropped.map((t) => t.id), ["old-fail", "old-done"]);
  assert.deepEqual(capTasks(list, 2, now).dropped.map((t) => t.id), ["old-fail", "old-done", "new-done"]);
  assert.deepEqual(capTasks(list, 0, now).dropped.map((t) => t.id), ["old-fail", "old-done", "new-done"]);
  assert.ok(KEEP_FAILED_MS === 30 * d);
  assert.deepEqual([restorableAge(`r-${day(5)}-01`, now), restorableAge(`r-${day(45)}-01`, now), restorableAge("nodate", now)], [true, false, false]);
});

test("restore: a failed or partial task the cap dropped (id in the ledger) comes back once; done and skipped stay closed; no duplicate", async () => {
  const ids = { fail: `r-${day(2)}-01`, part: `r-${day(2)}-02`, none: `r-${day(2)}-03`, done: `r-${day(2)}-04`, skip: `r-${day(2)}-05`, old: `r-${day(40)}-06` };
  const { root, repo } = await setup(Object.fromEntries(Object.values(ids).map((id) => [id, TASK(id, "antigravity")])));
  // Results on the branch, as the PC writes them.
  const claude = join(root, "claude");
  mkdirSync(join(claude, "results"), { recursive: true });
  const res = (id: string, status: string, note: string) => writeFileSync(join(claude, "results", `${id}.md`), `---\nid: ${id}\nstatus: ${status}\nexecutor: opus\n---\n\n## Summary\n${note}\n\n## Files\n(none)\n`);
  res(ids.fail, "failed", "The check failed twice.");
  res(ids.part, "partial", "Half of the files done.");
  res(ids.done, "done", "Finished.");
  res(ids.skip, "skipped", "Replaced.");
  res(ids.old, "failed", "Too old.");
  await sh(claude, "add", "-A");
  await sh(claude, "commit", "-q", "-m", "results");
  await sh(claude, "push", "-q", "origin", "kesher-inbox");
  const { coder } = fakeCoder();
  const { inbox } = inboxFor(repo, root, coder);
  try {
    // The PC's list lost them all: only their ids are left in the ledger.
    await inbox.sync();
    const priv = inbox as unknown as { saved: { tasks: InboxTaskView[]; closedIds?: string[] }; restoredOnStart: boolean };
    priv.saved.tasks = [];
    priv.saved.closedIds = Object.values(ids);
    priv.restoredOnStart = false;
    await inbox.sync();
    const by = (id: string) => priv.saved.tasks.filter((t) => t.id === id);
    assert.deepEqual([by(ids.fail)[0]?.status, by(ids.fail)[0]?.note], ["failed", "The check failed twice."]);
    assert.deepEqual([by(ids.part)[0]?.status, by(ids.part)[0]?.note], ["partial", "Half of the files done."]);
    assert.equal(by(ids.none)[0]?.status, "failed");
    assert.match(by(ids.none)[0]?.note ?? "", /Restored/);
    for (const id of [ids.done, ids.skip, ids.old]) assert.equal(by(id).length, 0, id);
    assert.ok(!priv.saved.closedIds?.includes(ids.fail));
    assert.ok(priv.saved.closedIds?.includes(ids.done));
    // Once per start, and never a duplicate.
    priv.restoredOnStart = false;
    await inbox.sync();
    assert.equal(priv.saved.tasks.filter((t) => t.id === ids.fail).length, 1);
    assert.equal(priv.saved.tasks.length, 3);
    // Never without a record: the one with no result got one, and none of them reads as ended today.
    assert.equal(by(ids.none)[0]?.resultWritten, true);
    assert.ok(priv.saved.tasks.every((t) => t.endedAt! < Date.now() - 86_400_000));
    // Over the cap, a task whose result is not written stays.
    const unwritten = Array.from({ length: 301 }, (_, i) => ({ id: `x-${i}`, status: "done", endedAt: 1, resultWritten: false }) as InboxTaskView);
    priv.saved.tasks = unwritten;
    (inbox as unknown as { trimTasks(): void }).trimTasks();
    assert.equal(priv.saved.tasks.length, 301);
  } finally {
    await rmRetry(root);
  }
});

test("failed run: retried once on another provider, then it stays on the board as failed with the reason, not dropped and not looped", async () => {
  const { root, repo } = await setup({ "c-20261221-01": TASK("c-20261221-01", "opencode", "size: S\n") });
  const { coder, runs } = fakeCoder({ listed: ["opencode-go/mimo-v2.6-flash"], free: { ghostcli: ["ghostcli/claude-opus-5-5"] }, fail: () => new Error("The model crashed: unexpected token") });
  const { inbox } = inboxFor(repo, root, coder, { opencode: { enabled: true, useFree: false, useRelay: false, dailyCap: 60 }, ghostcli: { enabled: true, takeHeavy: false, dailyCap: 30, models: [] } });
  try {
    await inbox.sync();
    for (let i = 0; i < 4; i++) {
      await inbox.pumpOpencode();
      await inbox.pumpGhostcli();
      await inbox.idle();
    }
    const t = await inbox.task("c-20261221-01");
    assert.equal(t.status, "failed");
    assert.match(t.note ?? "", /crashed/);
    // One run on the first provider, one retry on another, then it stops.
    assert.deepEqual(runs.map((r) => r.model.split("/")[0]), ["opencode-go", "ghostcli"]);
    assert.equal(t.runBy, "ghostcli");
    assert.ok((await inbox.list()).some((x) => x.id === "c-20261221-01"));
  } finally {
    await rmRetry(root);
  }
});

test("a task that needs an install or the network waits for the owner with the reason: no retry, no other agent", async () => {
  const { root, repo } = await setup({ "c-20261221-02": TASK("c-20261221-02", "opencode", "size: S\n") });
  const report = `I checked the folder and the task's files; nothing could be changed here.\nNEEDS-OWNER: install DeskDive from the internet`;
  const { coder, runs } = fakeCoder({ listed: ["opencode-go/mimo-v2.6-flash"], free: { ghostcli: ["ghostcli/claude-opus-5-5"] }, idle: () => report });
  const { inbox } = inboxFor(repo, root, coder, { opencode: { enabled: true, useFree: false, useRelay: false, dailyCap: 60 }, ghostcli: { enabled: true, takeHeavy: false, dailyCap: 30, models: [] } });
  try {
    await inbox.sync();
    for (let i = 0; i < 3; i++) {
      await inbox.pumpOpencode();
      await inbox.pumpGhostcli();
      await inbox.idle();
    }
    const t = await inbox.task("c-20261221-02");
    assert.equal(t.status, "failed");
    assert.match(t.note ?? "", /^Held for you .*install DeskDive/);
    assert.equal(t.failure?.code, "needs-owner");
    assert.equal(runs.length, 1);
  } finally {
    await rmRetry(root);
  }
});

test("ownerHold: the marker or a rules conflict about install/network; an ordinary report is not held", () => {
  assert.match(ownerHold("Done.\n**NEEDS-OWNER:** npm install sharp", false) ?? "", /npm install sharp/);
  assert.match(ownerHold("This conflicts with the run rules. It needs to install a package.", true) ?? "", /install a package/);
  assert.equal(ownerHold("This conflicts with the run rules. It needs to install a package.", false), undefined);
  assert.equal(ownerHold("I followed the run rules: no install, no network. Changed a.ts.", true), undefined);
  assert.equal(ownerHold("The new test conflicts with the run rules of the linter.", true), undefined);
  assert.equal(ownerHold("end your report with one line starting `NEEDS-OWNER:` that says what is needed", true), undefined);
});

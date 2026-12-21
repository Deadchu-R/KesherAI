import assert from "node:assert/strict";
import { test } from "node:test";
import type { InboxStatus, InboxTaskView } from "@kesher/shared";
import { alreadyBuilt, saysAlreadyBuilt, capTasks, MAX_CLOSED_IDS, parseResultFile, rememberClosed } from "./inbox-closed.js";

const task = (id: string, status: InboxStatus) => ({ id, status }) as InboxTaskView;

test("cap: the oldest closed tasks go first and an open task is never dropped", () => {
  const list = [task("a", "waiting"), task("b", "skipped"), task("c", "done"), task("d", "running"), task("e", "skipped")];
  const r = capTasks(list, 3);
  assert.deepEqual(r.dropped.map((t) => t.id), ["b", "c"]);
  assert.deepEqual(r.kept.map((t) => t.id), ["a", "d", "e"]);
  // Everything open: the list stays over the cap rather than losing a task.
  const open = [task("x", "waiting"), task("y", "queued"), task("z", "deferred-quota")];
  assert.equal(capTasks(open, 1).kept.length, 3);
  assert.equal(capTasks(list, 10).dropped.length, 0);
});

test("ledger: no repeats, newest last, bounded", () => {
  assert.deepEqual(rememberClosed(["a", "b"], ["b", "c"]), ["a", "b", "c"]);
  const big = rememberClosed(undefined, Array.from({ length: MAX_CLOSED_IDS + 5 }, (_, i) => `t-${i}`));
  assert.equal(big.length, MAX_CLOSED_IDS);
  assert.equal(big.at(-1), `t-${MAX_CLOSED_IDS + 4}`);
});

test("result file: status and note are read back", () => {
  const text = "---\nid: o-1\nstatus: skipped\nexecutor: opus\n---\n\n## Summary\nReplaced by o-2.\n\n## Files\n(none)\n";
  assert.deepEqual(parseResultFile(text), { status: "skipped", note: "Replaced by o-2." });
  assert.deepEqual(parseResultFile("---\nstatus: done\n---\n\n## Summary\n(none)\n"), { status: "done" });
  assert.equal(parseResultFile("---\nstatus: running\n---\n"), undefined);
  assert.equal(parseResultFile("no frontmatter"), undefined);
});

test("cap: a task closed in the last 3 days is dropped only after older closed ones (r-20261220-10)", () => {
  const now = Date.UTC(2026, 11, 20);
  const fresh = { id: "fresh", status: "done", endedAt: now - 3_600_000 } as InboxTaskView;
  const old = { id: "old", status: "done", endedAt: now - 10 * 86_400_000 } as InboxTaskView;
  const r = capTasks([fresh, old, task("w", "waiting")], 2, now);
  assert.deepEqual(r.dropped.map((t) => t.id), ["old"]);
  assert.deepEqual(capTasks([fresh, task("w", "waiting")], 1, now).dropped.map((t) => t.id), ["fresh"]);
});

test("cap: a failed or partial task is kept for 30 days even over the cap, and goes after everything else (21.12)", () => {
  const now = Date.UTC(2026, 11, 21);
  const day = 86_400_000;
  const failed = { id: "f", status: "failed", endedAt: now - 5 * day } as InboxTaskView;
  const partial = { id: "p", status: "partial", endedAt: now - 20 * day } as InboxTaskView;
  const done = { id: "d", status: "done", endedAt: now - 1 * day } as InboxTaskView;
  // Over the cap: the done task goes, the failed and partial ones stay.
  assert.deepEqual(capTasks([failed, partial, done], 1, now).dropped.map((t) => t.id), ["d"]);
  // Only unfinished ones left: nothing is dropped inside 30 days.
  assert.equal(capTasks([failed, partial], 1, now).dropped.length, 0);
  // Older than 30 days it can go, as the last resort.
  const stale = { id: "s", status: "failed", endedAt: now - 40 * day } as InboxTaskView;
  assert.deepEqual(capTasks([stale, failed], 1, now).dropped.map((t) => t.id), ["s"]);
});

test("alreadyBuilt: a done WORK_LIST line (id or title) or the built ledger skips; no list skips nothing", () => {
  const list = "- ⬜ next thing r-1\n- ✅ 20.12 Token column (r-20261220-15): shows tokens\n- ✅ 21.12 Restore keeps failed tasks";
  assert.equal(alreadyBuilt({ id: "r-20261220-15", title: "x" }, list, undefined), true);
  assert.equal(alreadyBuilt({ id: "r-9", title: "Restore keeps failed tasks" }, list, undefined), true);
  assert.equal(alreadyBuilt({ id: "r-1", title: "next thing r-1 long title" }, list, undefined), false);
  assert.equal(alreadyBuilt({ id: "r-5", title: "other" }, undefined, undefined), false);
  assert.equal(alreadyBuilt({ id: "r-5", title: "other" }, undefined, ["r-5"]), true);
});

test("saysAlreadyBuilt: English and Hebrew phrases", () => {
  assert.equal(saysAlreadyBuilt("This is already built in main, nothing else."), true);
  assert.equal(saysAlreadyBuilt("Nothing to change."), true);
  assert.equal(saysAlreadyBuilt("הפיצ'ר כבר קיים"), true);
  assert.equal(saysAlreadyBuilt("I could not find the file."), false);
  assert.equal(saysAlreadyBuilt(undefined), false);
});

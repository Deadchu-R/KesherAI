import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import type { TaskInboxDeps } from "./inbox-runner.js";
import { TASK, guardedCoder, inboxFor, setup, sh, syncAndRun } from "./inbox-test-kit.js";

/** The review pane's three answers on a real task of the inbox (task-review.ts, WORK_LIST 04). */

test("review pane: the diff of the pushed branch, approve marks it, a second answer is refused", async () => {
  const { root, repo } = await setup({ "c-20261209-01": TASK("c-20261209-01", "opencode", "size: S\n") });
  const g = guardedCoder({ steps: [{ tool: "edit", args: "x" }], value: 5 });
  const { inbox } = inboxFor(repo, root, g.coder);
  try {
    await syncAndRun(inbox);
    const r = await inbox.review("c-20261209-01");
    assert.equal(r.source, "git");
    assert.ok(r.files.length > 0 && r.files.every((f) => !f.path.startsWith("/")));
    assert.deepEqual(r.actions, { approve: true, reject: true, changes: true });
    const t = await inbox.reviewDecide("c-20261209-01", "approved", "pc");
    assert.equal(t.status, "done");
    assert.equal(t.ownerReview?.decision, "approved");
    await assert.rejects(inbox.reviewDecide("c-20261209-01", "rejected", "pc"), /already answered/);
    assert.equal((await inbox.review("c-20261209-01")).decision?.decision, "approved");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("review pane: reject declines the task and keeps its branch; ask for changes needs a note and requeues from its own work", async () => {
  const { root, repo } = await setup({ "c-20261209-02": TASK("c-20261209-02", "opencode", "size: S\n"), "c-20261209-03": TASK("c-20261209-03", "opencode", "size: S\n") });
  const g = guardedCoder({ steps: [{ tool: "edit", args: "x" }], value: 5 });
  const { inbox } = inboxFor(repo, root, g.coder);
  try {
    await syncAndRun(inbox);
    await inbox.pumpOpencode();
    await inbox.idle();
    const a = await inbox.task("c-20261209-02");
    const branch = a.branch;
    const rej = await inbox.reviewDecide("c-20261209-02", "rejected", "pc");
    assert.equal(rej.status, "declined");
    assert.ok((rej.ownerReview?.keepUntil ?? 0) > Date.now());
    assert.match(await sh(repo, "ls-remote", "origin", branch), /refs\/heads\//, "the branch is kept");

    await assert.rejects(inbox.reviewDecide("c-20261209-03", "changes", "pc", { note: "  " }), /Write what to change/);
    const before = (await inbox.task("c-20261209-03")).headSha;
    (inbox as unknown as { d: TaskInboxDeps }).d.coder = guardedCoder({ steps: [{ tool: "edit", args: "y" }], value: 6 }).coder;
    await inbox.reviewDecide("c-20261209-03", "changes", "pc", { note: "Make the button blue." });
    await inbox.pumpOpencode();
    await inbox.idle();
    const t = await inbox.task("c-20261209-03");
    assert.equal(t.ownerReview?.decision, "changes");
    assert.equal(await sh(repo, "rev-parse", `${t.branch}~1`), before, "it continued from its own commit");
    assert.equal((await inbox.review("c-20261209-03")).decision, undefined, "the old answer no longer counts for the new run");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

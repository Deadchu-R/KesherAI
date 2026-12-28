import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { InboxTaskView } from "@kesher/shared";
import { safeToDrop, settleTask, waitsForGoneFolder } from "./inbox-folder-gone.js";
import { fakeCoder, git, inboxFor, setup, sh, syncAndRun, TASK } from "./inbox-test-kit.js";
import { OWNER_HELD } from "./task-inbox.js";
import { rmRetry } from "./test-util.js";

const ID = "r-20261220-15";
const held = (need: string) => `${OWNER_HELD} / ממתינה לך: this needs an install or the network, which a task run may not do. Needed: ${need}`;
const GONE = held("the work folder is gone, so the branch cannot be continued.");

/** A task as the inbox keeps it after a run that ended. */
const ended = (o: Partial<InboxTaskView> = {}) => ({ id: ID, title: "A report", goal: "Write it.", runBy: "claude", executor: "claude", status: "failed", branch: `claude/${ID}-a-r3`, note: GONE, ...o }) as InboxTaskView;

/** A project whose origin has a run branch of the task with one commit that is not on main. */
async function project() {
  const p = await setup({});
  const branch = `claude/${ID}-a-r2`;
  await sh(p.repo, "checkout", "-q", "-b", branch);
  writeFileSync(join(p.repo, "apps", "a.ts"), "export const a = 2;\n");
  await sh(p.repo, "commit", "-q", "-am", "partial work");
  await sh(p.repo, "push", "-q", "origin", branch);
  await sh(p.repo, "checkout", "-q", "main");
  return { ...p, branch, sha: await sh(p.repo, "rev-parse", branch) };
}

/** Merges the branch into main and pushes it. */
async function merge(repo: string, branch: string, message: string): Promise<void> {
  await sh(repo, "merge", "-q", "--no-ff", "-m", message, branch);
  await sh(repo, "push", "-q", "origin", "main");
}

test("only a missing work folder counts, not other needs beside it", () => {
  for (const need of ["the work folder is gone", "My worktree `/x/y` no longer exists.", "the working directory was deleted", "תיקיית העבודה נמחקה"]) assert.equal(waitsForGoneFolder(held(need)), true, need);
  for (const need of ["install pnpm", "the worktree is missing the model file", "remove the old worktree", "the work folder is gone; log in to the account first"]) assert.equal(waitsForGoneFolder(held(need)), false, need);
  assert.equal(waitsForGoneFolder("the work folder is gone"), false, "not held");
  assert.equal(waitsForGoneFolder(undefined), false);
});

test("a gone work folder continues from the pushed branch, once; with nothing pushed it keeps waiting", async () => {
  const p = await project();
  try {
    const none = ended({ id: "r-20261220-1", branch: "claude/r-20261220-1-a" });
    assert.equal(await settleTask(none, git, p.repo), undefined, "another id's branch (-15) is not this task's");
    assert.equal(none.status, "failed");

    const local = ended({ files: [{ path: "apps/a.ts", added: 1, removed: 1 }], pushed: false });
    assert.equal(await settleTask(local, git, p.repo), undefined, "changes that were never pushed: the owner looks");
    assert.equal(local.status, "failed");

    const t = ended();
    assert.equal(await settleTask(t, git, p.repo), "continue");
    assert.equal(t.status, "waiting");
    assert.equal(t.branch, p.branch);
    assert.equal(t.headSha, p.sha);
    assert.equal(t.handoff?.branch, p.branch);
    assert.equal(t.pushed, true);

    Object.assign(t, { status: "failed", note: GONE });
    assert.equal(await settleTask(t, git, p.repo), undefined, "a second time it asks");
    assert.equal(t.status, "failed");
  } finally {
    await rmRetry(p.root);
  }
});

test("a task held for something else is never touched, also when its commit is on main", async () => {
  const p = await project();
  try {
    await merge(p.repo, p.branch, `Merge ${ID} (0a)`);
    const t = ended({ note: held("install the engine"), headSha: p.sha, status: "partial" });
    assert.equal(await settleTask(t, git, p.repo), undefined);
    assert.equal(t.status, "partial");
  } finally {
    await rmRetry(p.root);
  }
});

test("work that is on main closes the task: by its commit, or by the merge that names it", async () => {
  const p = await project();
  try {
    const open = ended({ status: "partial", note: "A check failed.", headSha: p.sha });
    assert.equal(await settleTask(open, git, p.repo), undefined, "not on main yet");
    await merge(p.repo, p.branch, `Merge ${ID} (0a)`);
    assert.equal(await settleTask(open, git, p.repo), "closed");
    assert.equal(open.status, "done");
    assert.equal(open.merged, p.sha.slice(0, 12));

    // A later run pushed a branch of its own after the merge: the merge that names the task still closes it.
    await sh(p.repo, "checkout", "-q", "-b", `claude/${ID}-a-r3`);
    writeFileSync(join(p.repo, "apps", "a.ts"), "export const a = 3;\n");
    await sh(p.repo, "commit", "-q", "-am", "a later run");
    await sh(p.repo, "push", "-q", "origin", `claude/${ID}-a-r3`);
    await sh(p.repo, "checkout", "-q", "main");
    const t = ended();
    assert.equal(await settleTask(t, git, p.repo), "closed");
    assert.equal(t.status, "done");
  } finally {
    await rmRetry(p.root);
  }
});

test("when git cannot answer, nothing is closed", async () => {
  const silent = async () => ({ code: 0, out: "" });
  const t = ended({ status: "partial", note: "A check failed.", headSha: "a".repeat(40) });
  assert.equal(await settleTask(t, silent, "/nowhere"), undefined);
  assert.equal(await settleTask(ended(), silent, "/nowhere"), undefined);
});

test("a run's folder goes only when nothing in it would be lost", async () => {
  const p = await project();
  const wt = join(p.root, "wt");
  try {
    await sh(p.repo, "worktree", "add", "-q", "-b", "claude/new", wt, "main");
    assert.equal(await safeToDrop(git, wt, "main"), true, "nothing added");
    writeFileSync(join(wt, "apps", "new.ts"), "export {};\n");
    assert.equal(await safeToDrop(git, wt, "main"), false, "an uncommitted file");
    await sh(wt, "add", "-A");
    await sh(wt, "commit", "-q", "-m", "local only");
    assert.equal(await safeToDrop(git, wt, "main"), false, "a commit that is nowhere else");
    await sh(wt, "push", "-q", "origin", "claude/new");
    assert.equal(await safeToDrop(git, wt, "main"), true, "pushed");
    assert.equal(await safeToDrop(async () => ({ code: 128, out: "" }), wt, "main"), false, "git failed");
    assert.equal(await safeToDrop(git, join(p.root, "not-there"), "main"), true);
  } finally {
    await rmRetry(p.root);
  }
});

test("a sync closes a waiting task whose work was merged by hand", async () => {
  const p = await project();
  try {
    await merge(p.repo, p.branch, `Merge ${ID} (0a)`);
    const file = join(p.root, "inbox.json");
    writeFileSync(file, JSON.stringify({ tasks: [ended({ allowedPaths: ["apps/**"], forbiddenPaths: [], files: [], checks: [] })], today: { date: "", used: 0 } }));
    const { inbox } = inboxFor(p.repo, p.root, undefined);
    await inbox.sync();
    await inbox.idle();
    const saved = (JSON.parse(readFileSync(file, "utf8")) as { tasks: InboxTaskView[] }).tasks.find((t) => t.id === ID)!;
    assert.equal(saved.status, "done");
  } finally {
    await rmRetry(p.root);
  }
});

test("a run that reports its folder gone is not left to the owner: the next run starts from the pushed branch", async () => {
  const id = "o-20261220-01";
  const p = await setup({ [id]: TASK(id, "opencode") });
  const branch = `ocgo/${id}-a`;
  try {
    await sh(p.repo, "checkout", "-q", "-b", branch);
    writeFileSync(join(p.repo, "apps", "earlier.ts"), "export const earlier = 1;\n");
    await sh(p.repo, "add", "-A");
    await sh(p.repo, "commit", "-q", "-m", "earlier run");
    await sh(p.repo, "push", "-q", "origin", branch);
    await sh(p.repo, "checkout", "-q", "main");
    let asked = false;
    const { coder, runs } = fakeCoder({ idle: () => (asked ? false : ((asked = true), "NEEDS-OWNER: the work folder is gone, so the branch cannot be continued.")) });
    const { inbox, notes } = inboxFor(p.repo, p.root, coder);
    await syncAndRun(inbox);
    await inbox.pumpOpencode();
    await inbox.idle();
    assert.equal(runs.length, 2);
    const t = (await inbox.list()).find((x) => x.id === id)!;
    assert.equal(t.status, "done", t.note);
    assert.equal(await sh(p.repo, "show", `${t.branch}:apps/earlier.ts`), "export const earlier = 1;", "built on the pushed work");
    assert.ok(!notes.some((n) => n.includes("ממתינה לך")), notes.join("\n"));
  } finally {
    await rmRetry(p.root);
  }
});

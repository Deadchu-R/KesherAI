import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { git, inboxFor, setup, sh } from "./inbox-test-kit.js";
import type { RunCmd } from "./inbox-runner.js";

/**
 * Adding a task answers at once (06.12: the connector's add timed out on the hub while the inbox branch's commit pulled
 * and pushed): the task is saved locally, and its copy on the branch follows without the caller waiting for git.
 */

test("add answers while the inbox branch's push still runs, and the branch gets the task after", async () => {
  const { root, repo } = await setup({});
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let pushes = 0;
  let hold = false;
  // The push waits until the test lets it go (a slow network).
  const slowGit: RunCmd = async (cwd, args) => {
    if (hold && args.includes("push")) {
      pushes++;
      await held;
    }
    return git(cwd, args);
  };
  const { inbox } = inboxFor(repo, root, undefined, {}, () => Date.now(), { git: slowGit });
  await inbox.sync();
  hold = true;
  const added = await Promise.race([
    inbox.add({ title: "Add a clear button", goal: "Add a Clear all button.", executor: "antigravity" }),
    new Promise<"late">((r) => setTimeout(() => r("late"), 5000)),
  ]);
  assert.notEqual(added, "late", "add must not wait for the push");
  if (added === "late") return;
  assert.ok((await inbox.list()).some((t) => t.id === added.id), "the task is in the list at once");
  release();
  await inbox.mirrorSettled();
  assert.ok(pushes >= 1, JSON.stringify((await inbox.state(true)).lastError));
  const files = await sh(root, "--git-dir", join(root, "origin.git"), "ls-tree", "-r", "--name-only", "kesher-inbox");
  assert.ok(files.split("\n").includes(`tasks/${added.id}.md`), files);
});

test("a report's tasks are added while the push still runs, and reach the branch after", async () => {
  const { root, repo } = await setup({});
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let hold = false;
  const slowGit: RunCmd = async (cwd, args) => {
    if (hold && args.includes("push")) await held;
    return git(cwd, args);
  };
  const { inbox } = inboxFor(repo, root, undefined, {}, () => Date.now(), { git: slowGit });
  await inbox.sync();
  hold = true;
  const added = await Promise.race([
    inbox.addResearchTasks([{ title: "Add a copy button", goal: "Add a copy button.", check: "", size: "S", kind: "code", executor: "local" }], "docs/research/x.md"),
    new Promise<"late">((r) => setTimeout(() => r("late"), 5000)),
  ]);
  assert.notEqual(added, "late", "the research add must not wait for the push");
  if (added === "late") return;
  assert.equal(added.length, 1);
  release();
  await inbox.mirrorSettled();
  const files = await sh(root, "--git-dir", join(root, "origin.git"), "ls-tree", "-r", "--name-only", "kesher-inbox");
  assert.ok(files.split("\n").includes(`tasks/${added[0]!.id}.md`), files);
});

test("the queue file is written without indent", async () => {
  const { root, repo } = await setup({});
  const { inbox } = inboxFor(repo, root, undefined, { enabled: false });
  await inbox.add({ title: "One task", goal: "Goal.", executor: "antigravity" });
  const text = readFileSync(join(root, "inbox.json"), "utf8");
  assert.ok(!text.includes("\n"), "one line");
});

test("saves made together all land, and the file holds the last state", async () => {
  const { root, repo } = await setup({});
  const { inbox } = inboxFor(repo, root, undefined, { enabled: false });
  const made = await Promise.all([1, 2, 3, 4].map((n) => inbox.add({ title: `Task number ${n}`, goal: `Goal ${n}.`, executor: "antigravity" })));
  const saved = JSON.parse(readFileSync(join(root, "inbox.json"), "utf8")) as { tasks: Array<{ id: string }> };
  for (const t of made) assert.ok(saved.tasks.some((s) => s.id === t.id), `${t.id} is on disk`);
});

test("a quiet add sends no note, and a normal one added at the same time still does", async () => {
  const { root, repo } = await setup({});
  const { inbox, notes } = inboxFor(repo, root, undefined, { enabled: false });
  const add = (title: string, quiet?: boolean) => inbox.add({ title, goal: "Goal.", executor: "local", ...(quiet ? { quiet } : {}) });
  await Promise.all([add("Quiet one", true), add("Spoken one")]);
  await add("Spoken later");
  const told = notes.filter((n) => n.includes("new task"));
  assert.ok(!told.some((n) => n.includes("Quiet one")), told.join(" | "));
  assert.equal(told.filter((n) => n.includes("Spoken")).length, 2, told.join(" | "));
});

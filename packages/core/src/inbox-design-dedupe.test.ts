import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { designTaskGoal } from "@kesher/shared";
import { inboxFor, setup } from "./inbox-test-kit.js";
import type { TaskInbox } from "./inbox-runner.js";

/**
 * One open design task per screen (Roee, 06.12: HealthPage, RunsPage + runs-page.css, PersonasPage + Personas waited two
 * or three times each): every add path joins the open task of its screen, and the duplicates made before are folded on
 * load.
 */

const design = (screen: string, change: string) => ({ title: `עיצוב: ${screen}`, goal: designTaskGoal({ screen, change, refs: "" }), executor: "antigravity", kind: "design" });

test("a manual or connector design add for a screen with an open task returns that task with the change in its goal", async () => {
  const { root, repo } = await setup({});
  const { inbox } = inboxFor(repo, root, undefined);
  const first = await inbox.add(design("HealthPage", "A status row."));
  const again = await inbox.add(design("Health", "Bigger numbers."));
  assert.equal(again.id, first.id);
  assert.equal(again.existing, true);
  assert.match(again.goal, /A status row\.[\s\S]*Also changed since: Bigger numbers\./);
  // The same change again adds nothing; a code task is never joined.
  assert.equal((await inbox.add(design("health-page.css", "Bigger numbers."))).goal, again.goal);
  const code = await inbox.add({ title: "Fix HealthPage", goal: "Fix a crash.", executor: "antigravity", kind: "code" });
  assert.notEqual(code.id, first.id);
  const list = await inbox.list();
  assert.equal(list.filter((t) => t.kind === "design").length, 1);
  assert.equal(list.find((t) => t.id === first.id)!.existing, undefined, "the mark is never stored");
  await inbox.mirrorSettled();
});

test("a design add for a screen whose proposal waits for review is refused with the proposal's id", async () => {
  const { root, repo } = await setup({});
  const { inbox } = inboxFor(repo, root, undefined);
  inbox.useDesignProposals(async () => [{ id: "p-7", screen: "RunsPage", state: "new" }, { id: "p-8", screen: "Personas", state: "published" }]);
  await assert.rejects(inbox.add(design("runs-page.css", "x")), (e: Error & { code?: number }) => e.code === 409 && /p-7/.test(e.message));
  assert.equal((await inbox.add(design("Personas", "y"))).existing, undefined, "a published proposal does not block");
  await inbox.mirrorSettled();
});

test("a screen change joins the open design task of its screen instead of opening another", async () => {
  const { root, repo } = await setup({});
  const { inbox } = inboxFor(repo, root, undefined);
  const open = await inbox.add(design("RunsPage", "First look."));
  const auto = inbox as unknown as { openDesignTasks: (files: string[], source: { sha?: string; what: string }) => Promise<Array<{ id: string }>> };
  const made = await auto.openDesignTasks(["apps/web/src/runs-page.css", "apps/web/src/pages/PersonasPage.tsx", "apps/web/src/styles.css", "apps/web/src/main.tsx"], { sha: "abcdef0123", what: "Runs: a filter row" });
  // Only Personas is new; styles.css and main open nothing; Runs joined the open task with its commit.
  assert.deepEqual(made.length, 1);
  const list = await inbox.list();
  const opened = list.find((t) => t.id === made[0]!.id)!;
  assert.deepEqual([opened.executor, opened.runBy], ["ghostcli", "ghostcli"], "GhostCLI by default, not Antigravity");
  assert.deepEqual(list.filter((t) => t.kind === "design").map((t) => t.title).sort(), ["עיצוב: PersonasPage", "עיצוב: RunsPage"]);
  assert.match(list.find((t) => t.id === open.id)!.goal, /Also changed since \(commit abcdef0\): The screen's code changed/);
  await inbox.mirrorSettled();
});

test("on load, duplicate open design tasks fold into the oldest; running, started and ended ones stay; a second load changes nothing", async () => {
  const { root, repo } = await setup({});
  const row = (id: string, screen: string, status: string, extra: object = {}) => ({ id, title: `עיצוב: ${screen}`, executor: "antigravity", risk: "low", from: "self-work", base: "origin/main", allowedPaths: ["tools/design/scenarios/**"], forbiddenPaths: [], check: "", maxMinutes: 30, maxFiles: 6, goal: designTaskGoal({ screen, change: `change ${id}`, refs: "" }), kind: "design", status, runBy: "antigravity", branch: `agy/${id}`, ...extra });
  const tasks = [
    row("r-20261205-310", "HealthPage", "waiting"),
    row("r-20261205-312", "main", "waiting"),
    row("r-20261206-89", "RunsPage", "waiting"),
    row("r-20261206-91", "runs-page.css", "waiting"),
    row("r-20261206-92", "PersonasPage", "done"),
    row("r-20261206-93", "Personas", "waiting"),
    row("r-20261206-97", "Health", "waiting"),
    row("r-20261206-98", "Health", "waiting", { startedAt: 5 }),
  ];
  writeFileSync(join(root, "inbox.json"), JSON.stringify({ tasks, today: { date: "", used: 0 } }));
  const load = async (): Promise<TaskInbox> => inboxFor(repo, root, undefined).inbox;
  const list = await (await load()).list();
  const st = (id: string) => list.find((t) => t.id === id)!;
  assert.equal(st("r-20261206-91").status, "skipped");
  assert.match(st("r-20261206-91").note!, /duplicate of r-20261206-89/);
  assert.equal(st("r-20261206-97").status, "skipped");
  assert.match(st("r-20261205-310").goal, /Also changed since: change r-20261206-97/);
  assert.match(st("r-20261206-89").goal, /Also changed since: change r-20261206-91/);
  // Started, ended, alone or app-wide: untouched.
  for (const id of ["r-20261206-98", "r-20261206-93", "r-20261205-312", "r-20261205-310", "r-20261206-89"]) assert.notEqual(st(id).status, "skipped", id);
  assert.equal(st("r-20261206-92").status, "done");
  const again = await (await load()).list();
  assert.deepEqual(again.map((t) => [t.id, t.status, t.goal]), list.map((t) => [t.id, t.status, t.goal]));
});

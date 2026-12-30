import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { TaskBoard } from "./task-board.js";
import { TaskInbox, type RunCmd } from "./inbox-runner.js";
import { lanesOf } from "./work-feeder.js";

// What the app's loops ask of the task engine, answered by the app's own runner. kesherd's engine answers the same file
// (apps/kesherd/crates/kesher-core/tests/task_app_loops.rs), so the two modes stay alike.
const scenario = JSON.parse(readFileSync(new URL("../../../apps/kesherd/crates/kesher-core/tests/fixtures/task-app-loops.json", import.meta.url), "utf8")) as Scenario;

interface Seed { id: string; title: string; runBy?: string; status?: string; pushed?: boolean; hangsMinutes?: number }
interface Scenario { now: number; workList: string; settings: Record<string, unknown>; tasks: Seed[]; built: Seed; lost: Seed; expect: Record<string, unknown> }

const task = (s: Seed, now: number) => ({
  id: s.id, title: s.title, goal: "Add a small button to the list.", executor: s.runBy ?? "auto", runBy: s.runBy ?? "local", status: s.status ?? "waiting", risk: "low",
  check: "git status", branch: `kesher/${s.id.slice(-2)}`, allowedPaths: ["apps/**"], forbiddenPaths: [], maxMinutes: 20, maxFiles: 5, from: "roee", base: "origin/main",
  addedAt: now - 7_200_000, updatedAt: now, ...(s.pushed ? { pushed: true } : {}),
});

test("the app's loops get the same answers from the app's runner as from kesherd's", async () => {
  const root = mkdtempSync(join(tmpdir(), "kesher-loops-"));
  try {
    const gitConfig = join(root, "gitconfig");
    writeFileSync(gitConfig, "[user]\n\tname = Someone\n\temail = someone@example.com\n[init]\n\tdefaultBranch = main\n[core]\n\tautocrlf = false\n");
    const git: RunCmd = async (cwd, args) => {
      const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: "1" } });
      return { code: r.status ?? -1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
    };
    const sh = async (cwd: string, ...args: string[]) => assert.equal((await git(cwd, args)).code, 0, `git ${args.join(" ")}`);
    const origin = join(root, "origin.git");
    const repo = join(root, "repo");
    await sh(root, "init", "--quiet", "--bare", "-b", "main", origin);
    await sh(root, "clone", "--quiet", origin, repo);
    mkdirSync(join(repo, "docs"));
    writeFileSync(join(repo, "docs", "WORK_LIST.md"), scenario.workList);
    await sh(repo, "add", "-A");
    await sh(repo, "commit", "-q", "-m", "init");
    await sh(repo, "push", "-q", "origin", "HEAD:main");

    const file = join(root, "inbox.json");
    writeFileSync(file, JSON.stringify({ tasks: scenario.tasks.map((s) => task(s, scenario.now)) }));
    const settings = { ...scenario.settings, repo };
    const inbox = new TaskInbox({
      settings: () => settings,
      file,
      now: () => scenario.now,
      git,
      run: async (cwd, args) => (args[0] === "git" ? git(cwd, args.slice(1)) : { code: 1, out: "not in tests" }),
      startAgent: () => Promise.reject(new Error("no agent in this test")),
      board: new TaskBoard(join(root, "board.json")),
      notify: () => undefined,
      asksClosed: () => undefined,
      busy: async () => ({ free: true, reasons: [] }),
      me: { username: "someone", home: join(root, "home") },
      claude: { check: async () => ({ installed: true, loggedIn: true, account: "subscription" }), quota: async () => undefined },
      codex: { check: async () => ({ installed: true, loggedIn: true, account: "chatgpt" }) },
      coder: { ready: () => false, models: async () => [], free: { ghostcli: { ready: () => true, models: async () => ["ghostcli/made-up"] } } },
    } as unknown as ConstructorParameters<typeof TaskInbox>[0]);

    const byId = async (id: string) => (await inbox.list()).find((t) => t.id === id)!;
    const got: Record<string, unknown> = {};
    got.lanes = lanesOf(await inbox.state(true), scenario.now).map((l) => [l.executor, l.open, l.room]);
    // A run that hangs, set once the runner has loaded (a load puts a left run back in the line).
    const saved = JSON.parse(readFileSync(file, "utf8")) as { tasks: Array<Record<string, unknown>> };
    for (const s of scenario.tasks) {
      if (s.hangsMinutes) Object.assign(saved.tasks.find((t) => t.id === s.id)!, { status: "running", updatedAt: scenario.now - s.hangsMinutes * 60_000 });
    }
    writeFileSync(file, JSON.stringify(saved));
    got.queued = await inbox.localQueuedCount();
    assert.equal(await inbox.workList(), scenario.workList);
    got.idle = await inbox.claudeIdle();
    got.stuck = await inbox.releaseStuckBusy();
    got.moved = await inbox.releaseLocalQueue("it keeps failing");
    got.queuedAfter = await inbox.localQueuedCount();
    got.released = await Promise.all(["r-20261201-01", "r-20261201-02"].map(async (id) => [(await byId(id)).runBy, (await byId(id)).status]));
    const fixed = await inbox.ciFix("r-20261201-04", "a test failed");
    got.ciFix = [fixed.runBy, fixed.status, fixed.note];
    got.refused = await inbox.ciFix("r-20261201-05", "x").then(() => 0, (e: { code?: number }) => e.code);
    const before = new Set((await inbox.list()).map((t) => t.id));
    await inbox.restoreTask(task(scenario.built, scenario.now) as never);
    await inbox.restoreTask(task(scenario.lost, scenario.now) as never);
    got.restored = (await inbox.list()).filter((t) => !before.has(t.id)).map((t) => [t.title, t.source]);
    await inbox.startOnClaude("r-20261201-05");
    got.claude = [(await byId("r-20261201-05")).runBy, (await byId("r-20261201-05")).status];
    got.idleAfter = await inbox.claudeIdle();
    assert.deepEqual(got, scenario.expect);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

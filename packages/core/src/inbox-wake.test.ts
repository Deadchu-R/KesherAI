import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TaskInbox, TryCounter, type RunCmd, type TaskInboxDeps } from "./inbox-runner.js";

/**
 * The inbox keeps waking by itself all night (2026-12-01: no task started from 00:00 to 03:30): a stuck look is let
 * go, a failing step does not stop the pumps, and a task that stays waiting for quota is tried once per pass.
 */

const gitConfig = join(mkdtempSync(join(tmpdir(), "kesher-gitcfg-")), "gitconfig");
writeFileSync(gitConfig, "[user]\n\tname = Someone Real\n\temail = someone.real@example.com\n[init]\n\tdefaultBranch = main\n");
const git: RunCmd = async (cwd, args) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: "1" } });
  return { code: r.status ?? -1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
};
const sh = async (cwd: string, ...args: string[]) => {
  const r = await git(cwd, args);
  assert.equal(r.code, 0, `git ${args.join(" ")}: ${r.out}`);
  return r.out.trim();
};

/** A task file: `extra` frontmatter lines after the standard ones. */
const TASK = (id: string, executor: string, extra = "") => `---
id: ${id}
title: Add a clear button ${id}
executor: ${executor}
risk: medium
allowed_paths: [apps/**]
check: git status
max_files: 5
${extra}---

## Goal
Add a "Clear all" button.

## Acceptance
The button empties the list.
`;

/** A project with an origin, tasks on its inbox branch and (optionally) a research report on main. */
async function setup(tasks: Record<string, string>, report?: string) {
  const root = mkdtempSync(join(tmpdir(), "kesher-ocgo-"));
  const origin = join(root, "origin.git");
  const repo = join(root, "repo");
  await sh(root, "init", "--quiet", "--bare", "-b", "main", origin);
  await sh(root, "clone", "--quiet", origin, repo);
  await sh(repo, "checkout", "-q", "-b", "main");
  mkdirSync(join(repo, "apps"), { recursive: true });
  writeFileSync(join(repo, "apps", "a.ts"), "export const a = 1;\n");
  if (report) {
    mkdirSync(join(repo, "docs", "research"), { recursive: true });
    writeFileSync(join(repo, "docs", "research", "r1.md"), report);
  }
  await sh(repo, "add", "-A");
  await sh(repo, "commit", "-q", "-m", "init");
  await sh(repo, "push", "-q", "origin", "main");
  const claude = join(root, "claude");
  await sh(root, "clone", "--quiet", origin, claude);
  await sh(claude, "checkout", "-q", "--orphan", "kesher-inbox");
  await sh(claude, "rm", "-rfq", ".");
  mkdirSync(join(claude, "tasks"), { recursive: true });
  writeFileSync(join(claude, "tasks", "README.md"), "inbox\n");
  for (const [id, text] of Object.entries(tasks)) writeFileSync(join(claude, "tasks", `${id}.md`), text);
  await sh(claude, "add", "-A");
  await sh(claude, "commit", "-q", "-m", "tasks");
  await sh(claude, "push", "-q", "origin", "kesher-inbox");
  return { root, repo };
}

/** A fake OpenCode Go coder: writes a file in the worktree, or throws what `fail` says. */
function fakeCoder(o: { ready?: boolean; fail?: (model: string) => Error | undefined; listed?: string[]; idle?: (model: string) => boolean; free?: Record<string, string[]>; usage?: { used: number; limit: number; remaining: number } } = {}) {
  const runs: Array<{ model: string; title: string; prompt: string }> = [];
  const coder: NonNullable<TaskInboxDeps["coder"]> = {
    ready: () => o.ready ?? true,
    models: async () => o.listed ?? ["opencode-go/mimo-v2.6-flash", "opencode-go/mimo-v2.6-pro"],
    free: Object.fromEntries(Object.entries(o.free ?? {}).map(([id, ids]) => [id, { ready: () => true, models: async () => ids, ...(id === "openrouter" && o.usage ? { usage: async () => o.usage } : {}) }])),
    run: async ({ worktree, model, title, prompt, onStep }) => {
      runs.push({ model, title, prompt });
      const err = o.fail?.(model);
      if (err) throw err;
      onStep(2);
      if (o.idle?.(model)) return { text: "" };
      writeFileSync(join(worktree, "apps", "a.ts"), `export const a = ${runs.length + 1};\n`);
      return { text: "Changed apps/a.ts. Checked with git status." };
    },
  };
  return { coder, runs };
}

function inboxFor(repo: string, root: string, coder: TaskInboxDeps["coder"], settings: Record<string, unknown> = {}, now = () => Date.now(), extra: Partial<TaskInboxDeps> = {}) {
  const notes: string[] = [];
  const inbox = new TaskInbox({
    settings: () => ({ enabled: true, repo, branch: "kesher-inbox", dailyCap: 10, ...settings }), // read each time: a test may change `settings`
    file: join(root, "inbox.json"),
    git,
    run: async (cwd, args) => (args[0] === "git" ? git(cwd, args.slice(1)) : { code: 1, out: "not in tests" }),
    startAgent: () => {
      return Promise.reject(new Error("Antigravity must not start for an OpenCode Go task"));
    },
    notify: (t, b) => void notes.push(`${t} ${b}`),
    busy: async () => ({ free: true, reasons: [] }),
    ...(coder ? { coder } : {}),
    now,
    ...extra,
  });
  return { inbox, notes };
}


const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("wake: a sync stuck for over 10 minutes is let go, so the next tick starts a fresh one", async () => {
  const { root, repo } = await setup({});
  const { coder } = fakeCoder();
  let t = 1_000_000;
  const { inbox } = inboxFor(repo, root, coder, {}, () => t);
  try {
    await inbox.state(true);
    const priv = inbox as unknown as { syncing?: Promise<void>; syncingSince: number };
    priv.syncing = new Promise<void>(() => undefined); // never answers
    priv.syncingSince = t;
    t += 5 * 60_000;
    assert.equal(inbox.loopTick(), priv.syncing, "still within 10 minutes: the same look");
    t += 6 * 60_000;
    const fresh = inbox.loopTick();
    await Promise.race([fresh, sleep(5000).then(() => assert.fail("the fresh look must finish"))]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("wake: a step that throws in a look still wakes the pumps", async () => {
  const { root, repo } = await setup({});
  const { coder } = fakeCoder();
  const { inbox } = inboxFor(repo, root, coder);
  try {
    await inbox.state(true);
    let woke = 0;
    const priv = inbox as unknown as { loopWork: () => Promise<void>; pumpOpencode: () => Promise<void>; pumpGhostcli: () => Promise<void> };
    priv.loopWork = async () => {
      throw new Error("boom");
    };
    priv.pumpOpencode = async () => void woke++;
    priv.pumpGhostcli = async () => void woke++;
    await inbox.loopTick().catch(() => undefined);
    assert.equal(woke, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("wake: a task that stays waiting for quota is tried once per pass and does not hold the pass or the tasks behind it", async () => {
  const { root, repo } = await setup({
    "c-20261201-01": TASK("c-20261201-01", "opencode", "size: S\n"),
    "c-20261201-02": TASK("c-20261201-02", "opencode", "size: S\n"),
  });
  const { coder, runs } = fakeCoder({ listed: ["opencode-go/beam-free", "opencode-go/mimo-v2.6-flash"], idle: (m) => m === "opencode-go/beam-free" });
  const { inbox } = inboxFor(repo, root, coder, { opencode: { dailyCap: 0 } });
  try {
    await inbox.state(true);
    await inbox.sync();
    await Promise.race([inbox.pumpOpencode(), sleep(15_000).then(() => assert.fail("the pass must end"))]);
    await inbox.idle();
    assert.ok(runs.length <= 2, `each task at most once, got ${runs.length}`);
    for (const id of ["c-20261201-01", "c-20261201-02"]) assert.match((await inbox.task(id)).status, /^(waiting|deferred-quota)$/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("wake: a task is picked at most `max` times in one pass", () => {
  const c = new TryCounter(2);
  assert.equal(c.spent("a"), false);
  c.add("a");
  c.add("a");
  assert.equal(c.spent("a"), true);
  assert.equal(c.spent("b"), false);
});

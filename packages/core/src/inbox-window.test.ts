import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WINDOW_NOTE } from "@kesher/shared";
import { TaskInbox, type RunCmd, type TaskInboxDeps } from "./inbox-runner.js";
import { waitFor } from "./test-util.js";

/**
 * The autonomous work hours (Roee, 11.12): tasks may run at any hour; only the local model (this PC's own compute)
 * waits for the night window. Here the window is 23:00-08:00 and the clock says noon, so the window is closed.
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
};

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
`;

/** A project with an origin and the given tasks on its inbox branch. */
async function setup(tasks: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "kesher-window-"));
  const origin = join(root, "origin.git");
  const repo = join(root, "repo");
  await sh(root, "init", "--quiet", "--bare", "-b", "main", origin);
  await sh(root, "clone", "--quiet", origin, repo);
  await sh(repo, "checkout", "-q", "-b", "main");
  mkdirSync(join(repo, "apps"), { recursive: true });
  writeFileSync(join(repo, "apps", "a.ts"), "export const a = 1;\n");
  await sh(repo, "add", "-A");
  await sh(repo, "commit", "-q", "-m", "init");
  await sh(repo, "push", "-q", "origin", "main");
  const claude = join(root, "claude");
  await sh(root, "clone", "--quiet", origin, claude);
  await sh(claude, "checkout", "-q", "--orphan", "kesher-inbox");
  await sh(claude, "rm", "-rfq", ".");
  mkdirSync(join(claude, "tasks"), { recursive: true });
  for (const [id, text] of Object.entries(tasks)) writeFileSync(join(claude, "tasks", `${id}.md`), text);
  await sh(claude, "add", "-A");
  await sh(claude, "commit", "-q", "--allow-empty", "-m", "tasks");
  await sh(claude, "push", "-q", "origin", "kesher-inbox");
  return { root, repo };
}

/** A fake OpenCode Go / GhostCLI coder; with `gate`, each run waits for it before writing. */
function fakeCoder(gate?: Promise<void>) {
  const runs: string[] = [];
  const coder: NonNullable<TaskInboxDeps["coder"]> = {
    ready: () => true,
    models: async () => ["opencode-go/mimo-v2.6-flash", "opencode-go/mimo-v2.6-pro"],
    free: { ghostcli: { ready: () => true, models: async () => ["ghostcli/claude-opus-5-5"] } },
    run: async ({ worktree, model, onStep }) => {
      runs.push(model);
      onStep(1);
      if (gate) await gate;
      writeFileSync(join(worktree, "apps", "a.ts"), `export const a = ${runs.length + 1};\n`);
      return { text: "Changed apps/a.ts. Checked with git status." };
    },
  };
  return { coder, runs };
}

/** Noon today on this PC's clock: outside the 23:00-08:00 window. */
const NOON = (() => {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  return d.getTime();
})();
const HOURS = { autonomousHours: { enabled: true, from: "23:00", to: "08:00" } };
const EXECUTORS = { opencode: { enabled: true, useFree: false, useRelay: false, dailyCap: 60 }, ghostcli: { enabled: true, takeHeavy: false, goodHoursOnly: false, dailyCap: 30, models: [] } };

function inboxFor(repo: string, root: string, coder: TaskInboxDeps["coder"], extra: Partial<TaskInboxDeps> = {}) {
  return new TaskInbox({
    settings: () => ({ enabled: true, repo, branch: "kesher-inbox", dailyCap: 10, ...HOURS, ...EXECUTORS }),
    file: join(root, "inbox.json"),
    git,
    run: async (cwd, args) => (args[0] === "git" ? git(cwd, args.slice(1)) : { code: 1, out: "not in tests" }),
    startAgent: () => Promise.reject(new Error("Antigravity must not start here")),
    notify: () => undefined,
    busy: async () => ({ free: true, reasons: [] }),
    ...(coder ? { coder } : {}),
    now: () => NOON,
    ...extra,
  });
}

/** The inbox's private parts these tests reach into (the local line, the window's close step and the research loop). */
type Inner = {
  lines: { add(ex: "local" | "antigravity", id: string): number; ids(ex: "local"): string[] };
  closeWindow(): Promise<void>;
  feedFromResearch(): Promise<void>;
  saved: { research?: { seen: object; made: string[]; backlog: object[] } };
};

/** A research backlog with one small task for the local model. */
const backlog = () => ({ seen: {}, made: [], backlog: [{ key: "docs/research/BACKLOG.md#T-1", source: "docs/research/BACKLOG.md", title: "Tidy a note", body: "Tidy one note in docs.", who: "local", size: "S", status: "new" }] });

test("night window: closed, a queued OpenCode Go or GhostCLI task still starts and finishes", async () => {
  for (const [id, executor, pump] of [["c-20261211-01", "opencode", "pumpOpencode"], ["c-20261211-02", "ghostcli", "pumpGhostcli"]] as const) {
    const { root, repo } = await setup({ [id]: TASK(id, executor, "only_this: true\n") });
    const { coder, runs } = fakeCoder();
    const inbox = inboxFor(repo, root, coder);
    try {
      await inbox.sync();
      assert.equal((await inbox.state(true)).window?.open, false, "the window is closed at noon");
      await inbox[pump]();
      await inbox.idle();
      const t = await inbox.task(id);
      assert.deepEqual([t.runBy, t.status], [executor, "done"], executor);
      assert.notEqual(t.note, WINDOW_NOTE);
      assert.equal(runs.length, 1, executor);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("night window: closed, a queued local-model task waits in its line with the window note", async () => {
  const id = "c-20261211-03";
  const { root, repo } = await setup({ [id]: TASK(id, "local") });
  const inbox = inboxFor(repo, root, undefined);
  try {
    await inbox.sync();
    assert.equal((await inbox.task(id)).runBy, "local");
    (inbox as unknown as Inner).lines.add("local", id);
    const out = await inbox.pump("local");
    assert.equal(out.started, undefined, "nothing starts on the local model outside the hours");
    const t = await inbox.task(id);
    assert.equal(t.note, WINDOW_NOTE);
    assert.notEqual(t.boardState, "open", "not handed to self-work");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("night window: closing leaves a task written for the local model alone when a cloud executor runs it", async () => {
  const id = "c-20261215-01";
  const { root, repo } = await setup({ [id]: TASK(id, "opencode", "only_this: true\n") });
  let release!: () => void;
  const { coder } = fakeCoder(new Promise<void>((r) => (release = r)));
  const inbox = inboxFor(repo, root, coder);
  try {
    await inbox.sync();
    // As after a hand-over: the task's own executor is still the local model, the one that runs it is not.
    const saved = (inbox as unknown as { saved: { tasks: { id: string; executor: string; runBy: string }[] } }).saved.tasks.find((t) => t.id === id)!;
    saved.executor = "local";
    void inbox.pumpOpencode();
    await waitFor(async () => (await inbox.task(id)).status === "running");
    assert.deepEqual([saved.executor, saved.runBy], ["local", "opencode"]);
    await (inbox as unknown as Inner).closeWindow();
    assert.equal((await inbox.task(id)).status, "running");
    release();
    await waitFor(async () => (await inbox.task(id)).status === "done");
    await inbox.idle();
  } finally {
    release?.();
    rmSync(root, { recursive: true, force: true });
  }
});

test("night window: closing leaves a running cloud task alone; it finishes", async () => {
  const id = "c-20261211-04";
  const { root, repo } = await setup({ [id]: TASK(id, "opencode", "only_this: true\n") });
  let release!: () => void;
  const { coder } = fakeCoder(new Promise<void>((r) => (release = r)));
  const inbox = inboxFor(repo, root, coder);
  try {
    await inbox.sync();
    void inbox.pumpOpencode();
    await waitFor(async () => (await inbox.task(id)).status === "running");
    await (inbox as unknown as Inner).closeWindow();
    const mid = await inbox.task(id);
    assert.equal(mid.status, "running", "the window does not stop a cloud executor");
    assert.notEqual(mid.note, WINDOW_NOTE);
    release();
    await waitFor(async () => (await inbox.task(id)).status === "done");
    await inbox.idle();
  } finally {
    release?.();
    rmSync(root, { recursive: true, force: true });
  }
});

test("research loop: a local model that is off gets nothing, and the item stays in the backlog", async () => {
  const { root, repo } = await setup({});
  const inbox = inboxFor(repo, root, undefined, { selfWorkDown: () => true });
  try {
    await inbox.sync();
    const inner = inbox as unknown as Inner;
    inner.saved.research = backlog();
    await inner.feedFromResearch();
    assert.equal((await inbox.list()).length, 0);
    assert.deepEqual(inner.lines.ids("local"), []);
    assert.equal(inner.saved.research.backlog.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("research loop: closed, it still runs; the local task it adds only waits for self-work", async () => {
  const { root, repo } = await setup({});
  const inbox = inboxFor(repo, root, undefined);
  try {
    await inbox.sync();
    const inner = inbox as unknown as Inner;
    inner.saved.research = backlog();
    await inner.feedFromResearch();
    const [t] = await inbox.list();
    assert.ok(t);
    assert.deepEqual([t.runBy, t.status, t.startedAt], ["local", "queued", undefined]);
    assert.equal(await inbox.busyNow(), true, "closed: self-work is not restarted for it");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

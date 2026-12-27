import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type RunCmd, type TaskInboxDeps, TaskInbox } from "./inbox-runner.js";

/**
 * Shared fixtures of the inbox-opencode and inbox-failover tests (two files, so each stays well inside the per-file
 * time limit on a slow Windows runner, where every git process costs a lot): a local bare repo, a task file and fake coders.
 */

const gitConfig = join(mkdtempSync(join(tmpdir(), "kesher-gitcfg-")), "gitconfig");
writeFileSync(gitConfig, "[user]\n\tname = Someone Real\n\temail = someone.real@example.com\n[init]\n\tdefaultBranch = main\n");
/** Runs git in `cwd` with a fixed fake identity and no user or system config. */
export const git: RunCmd = async (cwd, args) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: "1" } });
  return { code: r.status ?? -1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
};
/** Runs git and asserts that it succeeded; returns its trimmed output. */
export const sh = async (cwd: string, ...args: string[]) => {
  const r = await git(cwd, args);
  assert.equal(r.code, 0, `git ${args.join(" ")}: ${r.out}`);
  return r.out.trim();
};

/** A task file: `extra` frontmatter lines after the standard ones. */
export const TASK = (id: string, executor: string, extra = "") => `---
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
export async function setup(tasks: Record<string, string>, report?: string) {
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
export function fakeCoder(o: { ready?: boolean; fail?: (model: string) => Error | undefined; listed?: string[]; idle?: (model: string) => boolean | string; free?: Record<string, string[]>; usage?: { used: number; limit: number; remaining: number } } = {}) {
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
      const idle = o.idle?.(model);
      // Changes nothing; a string is the agent's final report.
      if (idle) return { text: typeof idle === "string" ? idle : "" };
      writeFileSync(join(worktree, "apps", "a.ts"), `export const a = ${runs.length + 1};\n`);
      return { text: "Changed apps/a.ts. Checked with git status." };
    },
  };
  return { coder, runs };
}

/** How many times a test inbox tried to start Antigravity (it must stay 0 without the user's Run answer). */
let agyStarts = 0;
/** Reads / resets the counter. */
export const agyStartCount = { get starts() { return agyStarts; }, reset: () => void (agyStarts = 0) };

/** A TaskInbox over the test repo with fake notify, no real Antigravity and the given coder; `settings` is read live. */
export function inboxFor(repo: string, root: string, coder: TaskInboxDeps["coder"], settings: Record<string, unknown> = {}, now = () => Date.now(), extra: Partial<TaskInboxDeps> = {}) {
  const notes: string[] = [];
  const inbox = new TaskInbox({
    // Read each time: a test may change `settings`. `askFirst` is off here (these tests are about the automatic moves); a test of the ask sets it.
    settings: () => ({ enabled: true, repo, branch: "kesher-inbox", dailyCap: 10, ...settings, failover: { askFirst: false, ...(settings.failover as object | undefined) },
      // Training services are off on a new install: these tests turn them on.
      opencode: { freeTrainingOk: true, ...(settings.opencode as object | undefined) } as object as never,
      geminiCode: { freeTrainingOk: true, ...(settings.geminiCode as object | undefined) } as object as never }),
    file: join(root, "inbox.json"),
    git,
    run: async (cwd, args) => (args[0] === "git" ? git(cwd, args.slice(1)) : { code: 1, out: "not in tests" }),
    startAgent: () => {
      agyStarts++;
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

/** Syncs, then waits for the OpenCode Go loop to run what it can. */
export async function syncAndRun(inbox: TaskInbox): Promise<void> {
  await inbox.sync();
  await inbox.pumpOpencode();
  await inbox.idle();
}


/** A fake coder that edits a file, takes `steps` steps (as the guard sees them), then waits to be stopped if it is not finished. */
export function guardedCoder(o: { steps: Array<{ tool: string; args: unknown }>; hang?: boolean; onRun?: (n: number) => void; onInject?: (text: string) => void; value?: number; skew?: { add: (ms: number) => void; stall?: boolean } }) {
  let runs = 0;
  const coder: NonNullable<TaskInboxDeps["coder"]> = {
    ready: () => true,
    models: async () => ["opencode-go/mimo-v2.6-flash", "opencode-go/mimo-v2.6-pro"],
    free: {},
    run: async ({ worktree, signal, onStep, attach }) => {
      runs++;
      o.onRun?.(runs);
      attach?.(async (text) => o.onInject?.(text));
      writeFileSync(join(worktree, "apps", "a.ts"), `export const a = ${o.value ?? runs + 10};\n`);
      if (o.skew?.stall) o.skew.add(11 * 60_000);
      o.steps.forEach((s, i) => onStep(i + 1, s));
      if (o.hang) await new Promise<never>((_, rej) => signal.addEventListener("abort", () => rej(new Error("stopped")), { once: true }));
      return { text: "Changed apps/a.ts." };
    },
  };
  return { coder, runs: () => runs };
}

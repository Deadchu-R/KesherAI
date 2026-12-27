import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseCodexLine, type CodexRunEnd } from "./codex-exec.js";
import { TaskInbox, type RunCmd, type TaskInboxDeps } from "./inbox-runner.js";
import { rmRetry } from "./test-util.js";

/**
 * What the runner does with one Codex task, start to end, recorded for kesherd's run (K104, `tasks/run.rs`): the states
 * the task goes through, its events, its final record, the commit and the pushed files. `cargo test` (tests/task_run.rs)
 * replays the same JSONL through a real child process and compares. Here the fixture must still be what the runner does;
 * `TASK_RUN_WRITE=1` rewrites it after an intended change.
 */

const FIXTURE = fileURLToPath(new URL("../../../apps/kesherd/crates/kesher-core/tests/fixtures/task-run.json", import.meta.url));

const gitConfig = join(mkdtempSync(join(tmpdir(), "kesher-gitcfg-")), "gitconfig");
writeFileSync(gitConfig, "[user]\n\tname = Someone Real\n\temail = someone.real@example.com\n[init]\n\tdefaultBranch = main\n[core]\n\tautocrlf = false\n");
const git: RunCmd = async (cwd, args) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: "1" } });
  return { code: r.status ?? -1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
};
const sh = async (cwd: string, ...args: string[]) => {
  const r = await git(cwd, args);
  assert.equal(r.code, 0, `git ${args.join(" ")}: ${r.out}`);
  return r.out;
};

/** One made-up run: what Codex prints and writes, and what the check answers. */
interface Scenario {
  name: string;
  id: string;
  lines: unknown[];
  writes: Record<string, string>;
  check: { code: number; out: string };
}

const step = (id: string, command: string) => ({ type: "item.completed", item: { id, type: "command_execution", command, aggregated_output: "ok" } });
const RUN = [
  { type: "thread.started", thread_id: "th-1" },
  { type: "item.started", item: { id: "item_1", type: "command_execution", command: "cat apps/a.ts" } },
  step("item_1", "cat apps/a.ts"),
  { type: "item.completed", item: { id: "item_2", type: "file_change", changes: [{ path: "apps/a.ts", kind: "update" }] } },
  { type: "item.completed", item: { id: "item_3", type: "agent_message", text: "Changed apps/a.ts." } },
  { type: "turn.completed", usage: { input_tokens: 100, output_tokens: 20 } },
];
const SCENARIOS: Scenario[] = [
  { name: "done", id: "c-20261226-01", lines: RUN, writes: { "apps/a.ts": "export const a = 2;\n" }, check: { code: 0, out: "all good\n" } },
  { name: "a failed check", id: "c-20261226-02", lines: RUN, writes: { "apps/a.ts": "export const a = 3;\n" }, check: { code: 1, out: "one\ntwo\nthree\n1 test failed\n" } },
  { name: "outside the allowed paths", id: "c-20261226-03", lines: RUN, writes: { "apps/a.ts": "export const a = 4;\n", "tools/x.json": "{}\n" }, check: { code: 0, out: "all good\n" } },
  { name: "Codex failed with no change", id: "c-20261226-04", lines: [{ type: "thread.started", thread_id: "th-1" }, { type: "turn.failed", error: { message: "something broke" } }], writes: {}, check: { code: 0, out: "" } },
];

const TASK = (id: string) => `---
id: ${id}
title: Add a clear button ${id}
executor: codex
risk: medium
allowed_paths: [apps/**]
check: git status
max_files: 5
---

## Goal
Add a "Clear all" button.

## Acceptance
The button empties the list.
`;

async function setup(id: string) {
  const root = mkdtempSync(join(tmpdir(), "kesher-run-fixture-"));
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
  const lead = join(root, "lead");
  await sh(root, "clone", "--quiet", origin, lead);
  await sh(lead, "checkout", "-q", "--orphan", "kesher-inbox");
  await sh(lead, "rm", "-rfq", ".");
  mkdirSync(join(lead, "tasks"), { recursive: true });
  writeFileSync(join(lead, "tasks", `${id}.md`), TASK(id));
  await sh(lead, "add", "-A");
  await sh(lead, "commit", "-q", "-m", "tasks");
  await sh(lead, "push", "-q", "origin", "kesher-inbox");
  return { root, origin, repo };
}

type Task = Record<string, unknown>;
/** A task's state as the page shows it. */
const stateOf = (t: Task) => ({ status: t.status, note: t.note ?? null, steps: t.steps ?? 0 });
/** The record without clocks, commit ids and what the app adds after the run (the result file). */
function recordOf(t: Task) {
  const pick = ["status", "runBy", "branch", "note", "summary", "steps", "modelUsed", "mayTrain", "pushed", "files", "diff", "checks"];
  const out: Record<string, unknown> = Object.fromEntries(pick.filter((k) => t[k] !== undefined).map((k) => [k, t[k]]));
  out.checks = (t.checks as Array<{ name: string }>).filter((c) => c.name !== "leftovers");
  if (t.failure) out.failure = { ...(t.failure as object), at: undefined };
  out.codingRuns = (t.codingRuns as Task[]).map(({ agent, status, limited, stopped }) => ({ agent, status, limited, stopped }));
  out.chain = ((t.chain ?? []) as Task[]).map(({ by, status, files }) => ({ by, status, files }));
  return JSON.parse(JSON.stringify(out)) as Record<string, unknown>;
}

async function record(s: Scenario) {
  const { root, origin, repo } = await setup(s.id);
  const states: unknown[] = [];
  const events: string[] = [];
  let enabled = false;
  let chosen = { model: "", effort: "" };
  // The task at the run's own end; what the app does with it afterwards is not the run's.
  let final: Task | undefined;
  const note = (t: Task) => {
    if (final) return;
    if (t.endedAt !== undefined && t.status !== "running") final = structuredClone(t);
    const next = stateOf(t);
    if (JSON.stringify(states.at(-1)) !== JSON.stringify(next)) states.push(next);
  };
  let task: () => Task | undefined = () => undefined;
  const codex: NonNullable<TaskInboxDeps["codex"]> = {
    check: async () => ({ installed: true, version: "0.73.0", loggedIn: true, account: "chatgpt" }),
    run: async ({ worktree, model, effort, onEvent }) => {
      chosen = { model, effort: effort ?? "" };
      events.push("started");
      // Only this run is recorded: what the app starts after its end (the retry of a failure) is the caller's.
      enabled = false;
      const seen = new Set<string>();
      let end: CodexRunEnd = { code: 0, ok: false, text: "", stderr: "" };
      for (const line of s.lines) {
        for (const e of parseCodexLine(JSON.stringify(line))) {
          if (e.kind === "step" && e.id) {
            if (seen.has(e.id)) continue;
            seen.add(e.id);
          }
          if (e.kind === "text") end = { ...end, text: e.text };
          if (e.kind === "turn") end = { ...end, ok: e.ok, ...(e.ok ? {} : { code: 1, error: e.error! }) };
          onEvent(e);
        }
      }
      for (const [path, text] of Object.entries(s.writes)) {
        mkdirSync(dirname(join(worktree, path)), { recursive: true });
        writeFileSync(join(worktree, path), text);
      }
      return end;
    },
  };
  const inbox = new TaskInbox({
    settings: () => ({ enabled: true, repo, branch: "kesher-inbox", dailyCap: 10, commands: ["git status"], handoff: false, codex: { enabled } }),
    file: join(root, "inbox.json"),
    git,
    run: async (_cwd, args) => (args.join(" ") === "git status" ? s.check : { code: 1, out: "not in tests" }),
    startAgent: () => Promise.reject(new Error("Antigravity must not start for a Codex task")),
    notify: () => undefined,
    busy: async () => ({ free: true, reasons: [] }),
    codex,
  });
  try {
    await inbox.sync();
    const tasks = (inbox as unknown as { saved: { tasks: Task[] } }).saved.tasks;
    task = () => tasks.find((t) => t.id === s.id);
    const queued = structuredClone(task()!);
    assert.equal(queued.status, "waiting", JSON.stringify(queued));
    inbox.onChange(() => note(task()!));
    enabled = true;
    await inbox.pumpCodex();
    await inbox.idle();
    note(task()!);
    const t = final!;
    events.push(`ended ${String(t.status)}`);
    const branch = String(t.branch);
    const pushed = t.pushed ? await sh(origin, "ls-tree", "-r", "--name-only", branch) : "";
    const message = t.pushed ? await sh(origin, "log", "-1", "--format=%B", branch) : "";
    return { ...s, ...chosen, task: queued, expect: { states: states.filter((x) => (x as { status: string }).status !== "waiting"), events, record: recordOf(t), message, pushed } };
  } finally {
    await rmRetry(root);
  }
}

test("the runner's Codex run is the recorded one that kesherd's run replays", async () => {
  const scenarios = [];
  for (const s of SCENARIOS) scenarios.push(await record(s));
  if (process.env.TASK_RUN_WRITE) writeFileSync(FIXTURE, `${JSON.stringify({ scenarios }, null, 1)}\n`);
  const saved = JSON.parse(readFileSync(FIXTURE, "utf8")) as { scenarios: Array<{ name: string; expect: unknown }> };
  for (const [i, s] of scenarios.entries()) assert.deepEqual(JSON.parse(JSON.stringify(s.expect)), saved.scenarios[i]!.expect, s.name);
});

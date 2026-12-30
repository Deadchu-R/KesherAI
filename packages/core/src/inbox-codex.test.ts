import { test } from "node:test";
import { NO_DAILY_LIMIT } from "@kesher/shared";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildProviderQuotas, codexSettingsOf, todayTasksText } from "@kesher/shared";
import { applySetting, currentSetting } from "./chat-tools-settings.js";
import type { KesherConfig } from "./config.js";
import { TaskInbox, codingAlternate, codexMayPull, codexMayTake, type RunCmd, type TaskInboxDeps } from "./inbox-runner.js";
import type { CodexCheck, CodexRunEnd } from "./codex-exec.js";
import { rmRetry } from "./test-util.js";

/**
 * The `codex` executor (OpenAI Codex CLI on the PC with Roee's ChatGPT plan, the trial of 14.12): off by default; on,
 * a task runs by itself in its own worktree on a `codex/*` branch with its steps counted, is checked and pushed like the
 * others; an API-key sign-in, a usage limit and the daily cap hold it back; a sign-in problem fails it for the user; a
 * secret in what it read moves it to Claude; a sensitive task never reaches it; its trial report counts only failures
 * on Codex's side. A local bare repo and a fake Codex stand in for GitHub and the CLI.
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

const TASK = (id: string, o: { risk?: string; paths?: string; goal?: string; files?: number; executor?: string } = {}) => `---
id: ${id}
title: Add a clear button ${id}
executor: ${o.executor ?? "codex"}
risk: ${o.risk ?? "medium"}
allowed_paths: [${o.paths ?? "apps/**"}]
check: git status
max_files: ${o.files ?? 5}
---

## Goal
${o.goal ?? 'Add a "Clear all" button.'}

## Acceptance
The button empties the list.
`;

/** A project with an origin and these tasks on its inbox branch. */
async function setup(tasks: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "kesher-codex-inbox-"));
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
  writeFileSync(join(lead, "tasks", "README.md"), "inbox\n");
  for (const [id, text] of Object.entries(tasks)) writeFileSync(join(lead, "tasks", `${id}.md`), text);
  await sh(lead, "add", "-A");
  await sh(lead, "commit", "-q", "-m", "tasks");
  await sh(lead, "push", "-q", "origin", "kesher-inbox");
  return { root, repo };
}

/** A fake Codex: edits a file and reports two steps, or ends the way `end` says (after `read` was printed). */
function fakeCodex(o: { check?: Partial<CodexCheck>; read?: string; end?: () => Partial<CodexRunEnd> | undefined } = {}) {
  const runs: Array<{ model: string; effort?: string }> = [];
  const codex: NonNullable<TaskInboxDeps["codex"]> = {
    check: async () => ({ installed: true, version: "0.73.0", loggedIn: true, account: "chatgpt", ...o.check }),
    run: async ({ worktree, model, effort, onEvent, signal }) => {
      runs.push({ model, ...(effort ? { effort } : {}) });
      onEvent({ kind: "thread", id: "th-1" });
      onEvent({ kind: "step", id: "item_1", step: { tool: "shell", args: { command: "bash -lc 'cat apps/a.ts'" } } });
      if (o.read) onEvent({ kind: "output", text: o.read });
      if (signal.aborted) return { code: null, ok: false, text: "", stderr: "" };
      const end = o.end?.();
      if (end) return { code: 1, ok: false, text: "", stderr: "", ...end };
      onEvent({ kind: "step", id: "item_2", step: { tool: "edit", args: { changes: [{ path: "apps/a.ts", kind: "update" }] } } });
      writeFileSync(join(worktree, "apps", "a.ts"), `export const a = ${runs.length + 1};\n`);
      return { code: 0, ok: true, text: "Changed apps/a.ts.", threadId: "th-1", tokens: 250, stderr: "" };
    },
  };
  return { codex, runs };
}

function inboxFor(repo: string, root: string, codex: TaskInboxDeps["codex"], settings: Record<string, unknown> = {}, now = () => Date.now()) {
  const notes: string[] = [];
  const inbox = new TaskInbox({
    settings: () => ({ enabled: true, repo, branch: "kesher-inbox", dailyCap: 10, commands: ["git status"], handoff: false, ...settings }),
    file: join(root, "inbox.json"),
    git,
    run: async (cwd, args) => (args[0] === "git" ? git(cwd, args.slice(1)) : { code: 1, out: "not in tests" }),
    startAgent: () => Promise.reject(new Error("Antigravity must not start for a Codex task")),
    notify: (t, b) => void notes.push(`${t} ${b}`),
    busy: async () => ({ free: true, reasons: [] }),
    ...(codex ? { codex } : {}),
    now,
  });
  return { inbox, notes };
}

test("codexMayTake: code tasks a relay and a training service may get; security, research and (by default) large ones stay off", () => {
  const base = { kind: "code" as const, risk: "medium" as const, allowedPaths: ["apps/**"], title: "Add a button", goal: "Add a clear button.", check: "git status", maxFiles: 5 };
  assert.deepEqual(codexMayTake(base, false), { ok: true });
  assert.equal(codexMayTake({ ...base, risk: "high" }, false).ok, false);
  assert.equal(codexMayTake({ ...base, kind: "research" }, false).ok, false);
  assert.equal(codexMayTake({ ...base, allowedPaths: ["packages/core/src/auth/**"] }, false).ok, false);
  assert.equal(codexMayTake({ ...base, goal: "Rotate the API token and fix the password check." }, false).ok, false);
  const big = codexMayTake({ ...base, size: "L" }, false);
  assert.deepEqual([big.ok, !big.ok && big.sizeOnly], [false, true], "only the size: it goes to Claude");
  assert.deepEqual(codexMayTake({ ...base, size: "L" }, true), { ok: true });
});

test("codex: off by default; on and signed in with ChatGPT it runs by itself on a codex/* branch, checked, pushed and counted", async () => {
  const id = "c-20261214-01";
  const { root, repo } = await setup({ [id]: TASK(id) });
  const { codex, runs } = fakeCodex();
  let settings: Record<string, unknown> = {};
  const { inbox, notes } = inboxFor(repo, root, codex, {}, () => Date.now());
  const live: string[] = [];
  const ended: string[] = [];
  const deps = (inbox as unknown as { d: TaskInboxDeps }).d;
  deps.progress = (n) => void live.push(`${n.ref} ${n.title}`);
  deps.progressEnd = (ref) => void ended.push(ref);
  // The settings are read on every call: the same inbox sees Codex turned on later.
  const real = inbox as unknown as { d: { settings: () => Record<string, unknown> } };
  const base = real.d.settings;
  real.d.settings = () => ({ ...base(), ...settings });
  try {
    await inbox.sync();
    await inbox.pumpCodex();
    let t = await inbox.task(id);
    assert.deepEqual([t.runBy, t.status, runs.length], ["codex", "waiting", 0], "off by default: nothing runs");
    assert.match(t.note ?? "", /Codex is off/);
    settings = { codex: { enabled: true, model: "gpt-5-codex" } };
    await inbox.pumpCodex();
    await inbox.idle();
    t = await inbox.task(id);
    assert.deepEqual([t.status, t.pushed, t.steps, t.modelUsed], ["done", true, 2, "Codex · gpt-5-codex · medium"]);
    assert.match(t.branch, /^codex\/c-20261214-01-/);
    assert.deepEqual(runs, [{ model: "gpt-5-codex", effort: "medium" }]);
    assert.equal(live[0], `agy-${id} ◎ Codex: Add a clear button ${id}`, "a live progress note while it runs");
    assert.deepEqual(ended, [`agy-${id}`], "cleared, unless the end note replaced it");
    assert.match(await sh(repo, "ls-remote", "origin", t.branch), /refs\/heads\/codex\//);
    await sh(repo, "fetch", "-q", "origin", t.branch);
    assert.match(await sh(repo, "log", "-1", "--format=%B", "FETCH_HEAD"), /run by Codex/);
    assert.ok(notes.some((n) => n.startsWith("◎ Codex התחיל משימה")), notes.join("\n"));
    const st = await inbox.state(true);
    assert.deepEqual([st.codex?.installed, st.codex?.account, st.codex?.used, st.codex?.tokensToday], [true, "chatgpt", 1, 250]);
    assert.deepEqual(st.codex?.report?.today?.byTask, { tasks: 1, done: 1, failed: 0, stopped: 0, server: 0, limited: 0, handedOff: 0 });
    // The Quotas row and the connector's text.
    const row = buildProviderQuotas({ now: Date.now(), inbox: { codex: st.codex, codexEnabled: true, codexDailyCap: 20 } }).find((r) => r.id === "codex");
    assert.deepEqual([row?.state, row?.bars[0]?.used, row?.bars[0]?.limit, row?.todayByTask?.successPct], ["ok", 1, 20, 100]);
    assert.match(todayTasksText(row!), /today: 1 of 1 tasks done \(100% of all\), 100% on its side/);
  } finally {
    await rmRetry(root);
  }
});

test("codex: an API-key sign-in holds every task back; the daily cap does too", async () => {
  const a = "c-20261214-02";
  const { root, repo } = await setup({ [a]: TASK(a) });
  try {
    const key = fakeCodex({ check: { account: "api-key" } });
    const one = inboxFor(repo, root, key.codex, { codex: { enabled: true } });
    await one.inbox.sync();
    await one.inbox.pumpCodex();
    const t = await one.inbox.task(a);
    assert.deepEqual([t.status, key.runs.length], ["waiting", 0]);
    assert.match(t.note ?? "", /API key; sign in with ChatGPT/);
    const capped = fakeCodex();
    const two = inboxFor(repo, root, capped.codex, { codex: { enabled: true, dailyCap: 0 } });
    await two.inbox.pumpCodex();
    assert.match((await two.inbox.task(a)).note ?? "", /Today's limit of 0 Codex tasks/);
    assert.equal(capped.runs.length, 0);
  } finally {
    await rmRetry(root);
  }
});

test("codex: with no daily limit a task runs, and no daily limit is spoken of", async () => {
  const a = "c-20261214-02";
  const { root, repo } = await setup({ [a]: TASK(a) });
  try {
    const open = fakeCodex();
    const h = inboxFor(repo, root, open.codex, { codex: { enabled: true, dailyCap: NO_DAILY_LIMIT } });
    await h.inbox.sync();
    await h.inbox.pumpCodex();
    assert.equal(open.runs.length, 1);
    assert.doesNotMatch((await h.inbox.task(a)).note ?? "", /Today's limit/);
  } finally {
    await rmRetry(root);
  }
});

test("coding fallback follows the latest attempt and skips stops and reassigned tasks", () => {
  const first = { agent: "codex", status: "deferred-quota", limited: true, at: 1200, ms: 200, stopped: false } as const;
  const second = { ...first, agent: "claude", status: "failed", limited: false, at: 1800 } as const;
  assert.equal(codingAlternate({ runBy: "codex", status: first.status, codingRuns: [first] }), "claude");
  const task = { runBy: second.agent, status: second.status, codingRuns: [first, second] };
  assert.equal(codingAlternate(task), "codex");
  assert.equal(codingAlternate({ ...task, status: "waiting" }), undefined);
  assert.equal(codingAlternate({ ...task, codingRuns: [{ ...second, stopped: true }] }), undefined);
  assert.equal(codingAlternate({ ...task, status: "done", codingRuns: [{ ...second, status: "done" }] }), undefined);
});

test("codex: a usage limit defers the task until the reset Codex named and marks Codex out; the report counts it as Codex's", async () => {
  const id = "c-20261214-03";
  const { root, repo } = await setup({ [id]: TASK(id) });
  const until = Date.now() + 3 * 3_600_000;
  const { codex, runs } = fakeCodex({ end: () => (runs.length === 1 ? { error: "You've hit your usage limit.", limit: { until } } : undefined) });
  const { inbox } = inboxFor(repo, root, codex, { codex: { enabled: true }, failover: { enabled: false } });
  try {
    await inbox.sync();
    await inbox.pumpCodex();
    await inbox.idle();
    const t = await inbox.task(id);
    assert.deepEqual([t.status, t.retryAt, runs.length], ["deferred-quota", until, 1]);
    assert.deepEqual(t.codingRuns, [{ agent: "codex", status: t.status, at: t.endedAt, ms: t.endedAt! - t.startedAt!, limited: true, stopped: false }]);
    assert.match(t.note ?? "", /Codex's usage limit was reached/);
    const st = await inbox.state(true);
    assert.equal(st.codex?.until, until);
    assert.ok(st.limits?.some((l) => l.provider === "codex" && l.until === until));
    assert.equal(st.codex?.report?.today?.byTask.limited, 1);
    assert.equal(st.codex?.report?.today?.successPct, 0);
    await inbox.pumpCodex();
    assert.equal(runs.length, 1, "nothing starts before the reset");
  } finally {
    await rmRetry(root);
  }
});

test("15.12: a 429 or a limit with no reset named never marks Codex out; the task stays on Codex and tries again soon", async () => {
  const id = "c-20261215-04";
  const { root, repo } = await setup({ [id]: TASK(id) });
  const { codex, runs } = fakeCodex({ end: () => (runs.length === 1 ? { error: "exceeded retry limit, last status: 429 Too Many Requests", busy: true } : runs.length === 2 ? { error: "You've hit your usage limit.", limit: {} } : undefined) });
  const { inbox } = inboxFor(repo, root, codex, { codex: { enabled: true }, failover: { enabled: true } });
  try {
    await inbox.sync();
    await inbox.pumpCodex();
    await inbox.idle();
    let t = await inbox.task(id);
    assert.deepEqual([t.status, t.runBy, runs.length], ["deferred-quota", "codex", 1]);
    assert.ok((t.retryAt ?? 0) > Date.now(), "it tries again in a few minutes");
    assert.match(t.note ?? "", /not a used-up plan/);
    let st = await inbox.state(true);
    assert.equal(st.codex?.until, undefined, "Codex is not marked out");
    assert.ok(!st.limits?.some((l) => l.provider === "codex"));
    // The second try: a limit with no reset named; still no guessed reset.
    (await inbox.task(id)).retryAt = 0;
    await inbox.pumpCodex();
    await inbox.idle();
    t = await inbox.task(id);
    assert.deepEqual([t.status, t.runBy, runs.length], ["deferred-quota", "codex", 2]);
    st = await inbox.state(true);
    assert.equal(st.codex?.until, undefined);
    assert.ok(!st.limits?.some((l) => l.provider === "codex"));
  } finally {
    await rmRetry(root);
  }
});

test("codex: a sign-in problem fails the task for the user (sign in again) and is not counted against Codex", async () => {
  const id = "c-20261214-04";
  const { root, repo } = await setup({ [id]: TASK(id) });
  const { codex } = fakeCodex({ end: () => ({ error: "401 Unauthorized: token expired", auth: true }) });
  const { inbox } = inboxFor(repo, root, codex, { codex: { enabled: true } });
  try {
    await inbox.sync();
    await inbox.pumpCodex();
    await inbox.idle();
    const t = await inbox.task(id);
    assert.equal(t.status, "failed", "not retried: it would only fail the same way until the user signs in");
    assert.match(t.note ?? "", /sign in again: run codex login/);
    assert.deepEqual([t.failure?.code, t.failure?.side], ["auth", "user"]);
    const st = await inbox.state(true);
    assert.equal(st.codex?.loggedIn, false, "held back until it is checked again");
    assert.deepEqual(st.codex?.report?.today?.byTask.stopped, 1);
    assert.equal(st.codex?.report?.today?.successPct, undefined);
  } finally {
    await rmRetry(root);
  }
});

test("codex: a sensitive task never reaches Codex (it goes to Claude); a secret in what it read stops the run and moves it to Claude", async () => {
  const sens = "c-20261214-05";
  const leak = "c-20261214-06";
  const { root, repo } = await setup({ [sens]: TASK(sens, { paths: "packages/core/src/auth/**" }), [leak]: TASK(leak) });
  // Built from parts, so no scanner mistakes this test file for a real token.
  const key = "ghp" + "_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";
  const { codex, runs } = fakeCodex({ read: `TOKEN=${key}` });
  const { inbox } = inboxFor(repo, root, codex, { codex: { enabled: true } });
  try {
    await inbox.sync();
    // Each run's end starts the next pump by itself; a few rounds let both tasks settle.
    for (let i = 0; i < 4; i++) {
      await inbox.pumpCodex();
      await inbox.idle();
    }
    const s = await inbox.task(sens);
    assert.deepEqual([s.runBy, s.status, s.movedFrom?.from], ["claude", "waiting", "codex"]);
    assert.match(s.note ?? "", /not for Codex/);
    const l = await inbox.task(leak);
    assert.equal(runs.length, 1, "only the clean task ran");
    assert.deepEqual([l.runBy, l.movedFrom?.from], ["claude", "codex"]);
    assert.match(l.note ?? "", /holds a secret/);
    assert.ok(!(l.watchLog ?? []).some((w) => w.text.includes(key)), "the secret itself is never written down");
    const st = await inbox.state(true);
    assert.equal(st.codex?.report?.byTask?.stopped, 1, "a privacy stop is KesherAI's, not counted against Codex");
  } finally {
    await rmRetry(root);
  }
});

test("codex: a server failure waits and goes again (serverDrops), counted as Codex's server", async () => {
  const id = "c-20261214-07";
  const { root, repo } = await setup({ [id]: TASK(id) });
  const { codex } = fakeCodex({ end: () => ({ error: "stream disconnected: 503 Service Unavailable", server: true }) });
  const { inbox } = inboxFor(repo, root, codex, { codex: { enabled: true }, failover: { enabled: false } });
  try {
    await inbox.sync();
    await inbox.pumpCodex();
    await inbox.idle();
    const t = await inbox.task(id);
    assert.deepEqual([t.status, t.serverDrops], ["deferred-quota", 1]);
    assert.match(t.note ?? "", /Codex server unavailable, retrying in 2 min/);
    assert.ok((t.retryAt ?? 0) > Date.now());
    const st = await inbox.state(true);
    assert.equal(st.codex?.report?.today?.byTask.server, 1);
  } finally {
    await rmRetry(root);
  }
});

test("codexMayPull: an unstarted code task of another queue that Codex's rules allow; never one locked, sensitive, started or that left Codex", () => {
  const now = Date.now();
  const base = { id: "t1", kind: "code", risk: "medium", runBy: "ghostcli", executor: "ghostcli", status: "waiting", allowedPaths: ["apps/**"], title: "Add a button", goal: "Add a clear button.", check: "git status", maxFiles: 5 } as unknown as Parameters<typeof codexMayPull>[0];
  const none = new Set<string>();
  assert.equal(codexMayPull(base, none, false, now), true);
  assert.equal(codexMayPull({ ...base, model: "nvidia-nim/some-model" }, none, false, now), false, "the user picked its model");
  assert.equal(codexMayPull({ ...base, runBy: "local", status: "queued" }, none, false, now), true, "a self-work task waiting for the night");
  assert.equal(codexMayPull(base, new Set(["t1"]), false, now), false, "running");
  assert.equal(codexMayPull({ ...base, status: "done" }, none, false, now), false);
  assert.equal(codexMayPull({ ...base, runBy: "claude" }, none, false, now), false, "Claude's own tasks stay");
  assert.equal(codexMayPull({ ...base, runBy: "codex" }, none, false, now), false, "already Codex's");
  assert.equal(codexMayPull({ ...base, kind: "research" }, none, false, now), false);
  assert.equal(codexMayPull({ ...base, onlyThis: true }, none, false, now), false, "locked to its executor");
  assert.equal(codexMayPull({ ...base, risk: "high" }, none, false, now), false);
  assert.equal(codexMayPull({ ...base, sensitivity: { level: "sensitive", reasons: ["x"] } }, none, false, now), false);
  assert.equal(codexMayPull({ ...base, goal: "Rotate the API token and fix the password check." }, none, false, now), false, "security");
  assert.equal(codexMayPull({ ...base, movedFrom: { from: "codex", at: now } } as typeof base, none, false, now), false, "no bouncing back");
  assert.equal(codexMayPull({ ...base, status: "deferred-quota", retryAt: now + 60_000 }, none, false, now), false, "still waiting for its retry");
  assert.equal(codexMayPull({ ...base, size: "L" }, none, false, now), false, "large only with take heavy tasks");
  assert.equal(codexMayPull({ ...base, size: "L" }, none, true, now), true);
});

test("codex: with nothing of its own it takes the next allowed task from another queue and runs it; pull off takes none", async () => {
  const a = "c-20261214-11";
  const b = "c-20261214-12";
  const { root, repo } = await setup({ [a]: TASK(a, { executor: "ghostcli" }), [b]: TASK(b, { executor: "ghostcli", goal: "Rotate the API token and fix the password check." }) });
  try {
    const off = fakeCodex();
    const held = inboxFor(repo, root, off.codex, { codex: { enabled: true, pull: false } });
    await held.inbox.sync();
    await held.inbox.pumpCodex();
    await held.inbox.idle();
    assert.equal((await held.inbox.task(a)).runBy, "ghostcli", "pull off: it stays");
    assert.equal(off.runs.length, 0);
    const { codex, runs } = fakeCodex();
    const { inbox } = inboxFor(repo, root, codex, { codex: { enabled: true } });
    await inbox.sync();
    await inbox.pumpCodex();
    await inbox.idle();
    const t = await inbox.task(a);
    assert.equal(t.runBy, "codex");
    assert.match(t.branch, /^codex\//);
    assert.equal(runs.length, 1);
    assert.equal((await inbox.task(b)).runBy, "ghostcli", "a security task is never taken");
  } finally {
    await rmRetry(root);
  }
});

test("codexQuick: quick answers need Codex on and signed in, stay under their own daily cap, and ignore a running task", async () => {
  const { root, repo } = await setup({});
  try {
    const f = fakeCodex();
    const ask: NonNullable<NonNullable<TaskInboxDeps["codex"]>["ask"]> = async () => ({ code: 0, ok: true, text: "Blue", stderr: "" });
    const off = inboxFor(repo, root, { ...f.codex, ask }, {});
    assert.match(((await off.inbox.codexQuick(0)) as { error: string }).error, /Codex is off/);
    const on = inboxFor(repo, root, { ...f.codex, ask }, { codex: { enabled: true, askCap: 3 } });
    const ok = await on.inbox.codexQuick(2);
    assert.ok("ask" in ok && ok.ask === ask);
    assert.match(((await on.inbox.codexQuick(3)) as { error: string }).error, /limit of 3 Codex quick answers/);
    const key = inboxFor(repo, root, { ...fakeCodex({ check: { account: "api-key" } }).codex, ask }, { codex: { enabled: true } });
    assert.match(((await key.inbox.codexQuick(0)) as { error: string }).error, /API key/);
    const none = inboxFor(repo, root, f.codex, { codex: { enabled: true } });
    assert.match(((await none.inbox.codexQuick(0)) as { error: string }).error, /not available/);
  } finally {
    await rmRetry(root);
  }
});

test("codex: a task's own model and reasoning (gpt-6.3-astra@high) win over the settings; another provider's name is refused", async () => {
  const id = "c-20261214-02";
  const { root, repo } = await setup({ [id]: TASK(id) });
  const { codex, runs } = fakeCodex();
  const { inbox } = inboxFor(repo, root, codex, { codex: { enabled: false } });
  try {
    await inbox.sync();
    await assert.rejects(inbox.setModel(id, "a b"), /Codex model/);
    await inbox.setModel(id, "gpt-6.3-astra@high");
    const real = inbox as unknown as { d: { settings: () => Record<string, unknown> } };
    const base = real.d.settings;
    real.d.settings = () => ({ ...base(), codex: { enabled: true } });
    await inbox.pumpCodex();
    await inbox.idle();
    assert.deepEqual(runs, [{ model: "gpt-6.3-astra", effort: "high" }]);
    assert.equal((await inbox.task(id)).modelUsed, "Codex · gpt-6.3-astra · high");
  } finally {
    await rmRetry(root);
  }
});

test("codex: a run KesherAI stopped itself does not mark Codex signed out, whatever its output said", async () => {
  const id = "c-20261223-01";
  const { root, repo } = await setup({ [id]: TASK(id) });
  const { codex } = fakeCodex();
  const box: { inbox?: TaskInbox } = {};
  codex.run = async ({ signal }) => {
    void box.inbox!.stop(id); // not awaited: stop waits for this run to end
    while (!signal.aborted) await new Promise((r) => setTimeout(r, 10));
    return { code: null, ok: false, text: "", stderr: "Not logged in", auth: true };
  };
  const { inbox } = inboxFor(repo, root, codex, { codex: { enabled: true } });
  box.inbox = inbox;
  try {
    await inbox.sync();
    await inbox.pumpCodex();
    await inbox.idle();
    assert.equal((await inbox.state(true)).codex?.loggedIn, true);
  } finally {
    await rmRetry(root);
  }
});

test("codex: the signed-out mark holds from the failure (after a long run too) and a later successful check clears it", async () => {
  const id = "c-20261223-02";
  const { root, repo } = await setup({ [id]: TASK(id) });
  let clock = Date.UTC(2026, 11, 23, 10, 0);
  const { codex } = fakeCodex({
    end: () => {
      clock += 30 * 60_000; // the run took longer than a check stays fresh
      return { error: "unexpected status 401 Unauthorized", auth: true };
    },
  });
  codex.ask = async () => ({ code: 0, ok: true, text: "4", stderr: "" });
  const { inbox } = inboxFor(repo, root, codex, { codex: { enabled: true } }, () => clock);
  try {
    await inbox.sync();
    await inbox.pumpCodex();
    await inbox.idle();
    assert.equal((await inbox.state(true)).codex?.loggedIn, false, "not rechecked at once");
    assert.ok("error" in (await inbox.codexQuick(0)));
    clock += 11 * 60_000;
    assert.ok("ask" in (await inbox.codexQuick(0)), "a quick answer checks again too");
    assert.equal((await inbox.state(true)).codex?.loggedIn, true);
  } finally {
    await rmRetry(root);
  }
});

/** A fake Codex whose runs stay open until released, so what runs at once can be seen. */
function gatedCodex(end: (n: number) => Partial<CodexRunEnd> | undefined = () => undefined) {
  const open: Array<{ worktree: string; release: () => void }> = [];
  let started = 0;
  let most = 0;
  const codex: NonNullable<TaskInboxDeps["codex"]> = {
    check: async () => ({ installed: true, loggedIn: true, account: "chatgpt" }),
    run: async ({ worktree, signal }) => {
      const n = ++started;
      let release = (): void => undefined;
      const gate = new Promise<void>((r) => (release = r));
      signal.addEventListener("abort", () => release(), { once: true });
      const me = { worktree, release };
      open.push(me);
      most = Math.max(most, open.length);
      await gate;
      open.splice(open.indexOf(me), 1);
      if (signal.aborted) return { code: null, ok: false, text: "", stderr: "" };
      const bad = end(n);
      if (bad) return { code: 1, ok: false, text: "", stderr: "", ...bad };
      writeFileSync(join(worktree, "apps", "a.ts"), `export const a = ${n + 1};\n`);
      return { code: 0, ok: true, text: "Changed apps/a.ts.", stderr: "" };
    },
  };
  return { codex, open, started: () => started, most: () => most };
}

const until = async (what: () => boolean) => {
  for (let i = 0; i < 1500 && !what(); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(what(), "timed out waiting");
};

const ids = (n: number) => Array.from({ length: n }, (_, i) => `c-20261223-0${i + 1}`);

test("codex parallel: up to `parallel` tasks at once, each in its own worktree and branch; stop ends only its own", async () => {
  const all = ids(4);
  const { root, repo } = await setup(Object.fromEntries(all.map((id) => [id, TASK(id)])));
  const g = gatedCodex();
  const { inbox } = inboxFor(repo, root, g.codex, { codex: { enabled: true, parallel: 2, pull: false } });
  await inbox.sync();
  void inbox.pumpCodex();
  await until(() => g.open.length === 2);
  await inbox.pumpCodex();
  assert.equal(g.open.length, 2, "no third lane");
  assert.equal(new Set(g.open.map((o) => o.worktree)).size, 2);
  const running = (await inbox.list()).filter((t) => t.status === "running");
  assert.equal(running.length, 2);
  assert.equal(await inbox.stop(running[0]!.id), true);
  assert.equal((await inbox.task(running[1]!.id)).status, "running", "the other goes on");
  await until(() => g.started() === 3 && g.open.length === 2);
  while (g.started() < 4 || g.open.length) {
    g.open[0]?.release();
    await new Promise((r) => setTimeout(r, 20));
  }
  await inbox.idle();
  const end = await inbox.list();
  assert.equal(g.most(), 2);
  assert.equal(g.started(), 4, "each task starts once");
  assert.equal(end.filter((t) => t.status === "done").length, 3);
  assert.equal(end.filter((t) => t.pushed).length, 3);
  assert.equal(new Set(end.map((t) => t.branch)).size, 4);
});

test("codex parallel: too many requests drops to one at a time for an hour, then back", async () => {
  const all = ids(5);
  const { root, repo } = await setup(Object.fromEntries(all.map((id) => [id, TASK(id)])));
  let now = Date.parse("2026-12-23T10:00:00Z");
  const g = gatedCodex((n) => (n === 1 ? { busy: true, error: "429 too many requests" } : undefined));
  const { inbox } = inboxFor(repo, root, g.codex, { codex: { enabled: true, parallel: 2, pull: false } }, () => now);
  await inbox.sync();
  void inbox.pumpCodex();
  await until(() => g.open.length === 2);
  g.open[0]!.release();
  await until(() => g.open.length === 1);
  g.open[0]!.release();
  await until(() => g.started() === 3 && g.open.length === 1);
  await inbox.pumpCodex();
  assert.equal(g.open.length, 1, "one at a time");
  now += 61 * 60_000;
  await inbox.pumpCodex();
  await until(() => g.open.length === 2);
  await inbox.stopAll();
  await inbox.idle();
});

test("codex parallel: the daily cap is not passed by lanes that start together", async () => {
  const all = ids(4);
  const { root, repo } = await setup(Object.fromEntries(all.map((id) => [id, TASK(id)])));
  const g = gatedCodex();
  const { inbox } = inboxFor(repo, root, g.codex, { codex: { enabled: true, parallel: 4, dailyCap: 2, pull: false } });
  await inbox.sync();
  void inbox.pumpCodex();
  await until(() => g.open.length === 2);
  await inbox.pumpCodex();
  assert.equal(g.started(), 2);
  for (const o of [...g.open]) o.release();
  await inbox.idle();
  assert.equal(g.started(), 2);
});

test("codex parallel: the settings are cleaned, and a chat may change them", async () => {
  assert.deepEqual([codexSettingsOf({}).parallel, codexSettingsOf({ parallel: 99 }).parallel, codexSettingsOf({ parallel: 0 }).parallel], [3, 12, 1]);
  assert.equal(codexSettingsOf({ dailyCap: 700 }).dailyCap, 700);
  const config = { taskInbox: { codex: {}, ghostcli: {} } } as unknown as KesherConfig;
  for (const [key, value] of [["taskInbox.codex.parallel", 8], ["taskInbox.codex.dailyCap", 1000], ["taskInbox.ghostcli.parallel", 5]] as const) {
    await applySetting(config, key, value, () => undefined);
    assert.equal(currentSetting(config, key), value, key);
  }
  await applySetting(config, "taskInbox.codex.parallel", 13, () => undefined);
  assert.equal(currentSetting(config, "taskInbox.codex.parallel"), 8);
});

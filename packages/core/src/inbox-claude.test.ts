import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ClaudeQuota } from "@kesher/shared";
import { inboxSnapshot } from "./agent-activity.js";
import { TaskInbox, type RunCmd, type TaskInboxDeps } from "./inbox-runner.js";
import { hubInboxTask } from "./hub-client.js";
import type { ClaudeEvent, ClaudeRunEnd } from "./claude-exec.js";
import { hangWatchdog } from "./hang-watchdog.js";

/**
 * The `claude` executor (Claude Code on the PC with the user's own subscription): a task waits for the Run tap, runs
 * in its own worktree on a `claude/*` branch with every step counted, is checked and pushed like the others; the quota
 * thresholds, the daily cap, the login check and a usage-limit message hold it back. A local bare repo and a fake
 * Claude Code stand in for GitHub and the CLI.
 */

// For a hang that only Windows CI shows: the report says where the main thread is (stdout is blocking here, test-tmp.mjs).
const watchdog = hangWatchdog({ label: "inbox-claude" });
watchdog.markWrites(process.stdout);
const step = watchdog.step;
beforeEach((t) => step(`test: ${t.name}`));
afterEach((t) => step(`ended: ${t.name}`));

const gitConfig = join(mkdtempSync(join(tmpdir(), "kesher-gitcfg-")), "gitconfig");
writeFileSync(gitConfig, "[user]\n\tname = Someone Real\n\temail = someone.real@example.com\n[init]\n\tdefaultBranch = main\n");
const git: RunCmd = async (cwd, args) => {
  step(`git ${args.join(" ")} (in ${cwd})`);
  // The limit only ends a git that never returns, so that the test fails with its command instead of blocking.
  const r = spawnSync("git", args, { cwd, encoding: "utf8", timeout: 120_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: "1" } });
  step(`git ended ${r.status} ${r.error?.message ?? ""}`);
  return { code: r.status ?? -1, out: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error?.message ?? ""}` };
};
const sh = async (cwd: string, ...args: string[]) => {
  const r = await git(cwd, args);
  assert.equal(r.code, 0, `git ${args.join(" ")}: ${r.out}`);
  return r.out.trim();
};

const TASK = (id: string, title = `Add a clear button ${id}`) => `---
id: ${id}
title: ${title}
executor: claude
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

/** A project with an origin and these tasks on its inbox branch. */
async function setup(ids: string[], titles: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "kesher-claude-inbox-"));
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
  for (const id of ids) writeFileSync(join(lead, "tasks", `${id}.md`), TASK(id, titles[id]));
  await sh(lead, "add", "-A");
  await sh(lead, "commit", "-q", "-m", "tasks");
  await sh(lead, "push", "-q", "origin", "kesher-inbox");
  return { root, repo };
}

/** A fake Claude Code: edits a file and reports two steps, or ends the way `end` says. */
function fakeClaude(o: { account?: "subscription" | "api-key" | "none"; quota?: ClaudeQuota; end?: () => Partial<ClaudeRunEnd> } = {}) {
  const runs: Array<{ model: string; commands: readonly string[] }> = [];
  const claude: NonNullable<TaskInboxDeps["claude"]> = {
    check: async () => ({ installed: true, version: "2.1.331", loggedIn: o.account !== "none", account: o.account ?? "subscription", plan: "max" }),
    quota: async () => o.quota,
    run: async ({ worktree, model, commands, onEvent }) => {
      runs.push({ model, commands });
      onEvent({ kind: "init", model: "claude-sonnet-4-5" });
      onEvent({ kind: "step", step: { tool: "Read", args: { file_path: "apps/a.ts" } } });
      const end = o.end?.();
      if (end) return { code: 1, stderr: "", ...end };
      onEvent({ kind: "step", step: { tool: "Edit", args: { file_path: "apps/a.ts" } } });
      writeFileSync(join(worktree, "apps", "a.ts"), `export const a = ${runs.length + 1};\n`);
      return { code: 0, result: { ok: true, text: "Changed apps/a.ts." }, stderr: "" };
    },
  };
  return { claude, runs };
}

function inboxFor(repo: string, root: string, claude: TaskInboxDeps["claude"], settings: Record<string, unknown> = {}, now = () => Date.now()) {
  const notes: string[] = [];
  const inbox = new TaskInbox({
    settings: () => ({ enabled: true, repo, branch: "kesher-inbox", dailyCap: 10, ...settings }),
    file: join(root, "inbox.json"),
    git,
    run: async (cwd, args) => (args[0] === "git" ? git(cwd, args.slice(1)) : { code: 1, out: "not in tests" }),
    startAgent: () => Promise.reject(new Error("Antigravity must not start for a Claude Code task")),
    notify: (t, b) => void notes.push(`${t} ${b}`),
    busy: async () => ({ free: true, reasons: [] }),
    ...(claude ? { claude } : {}),
    now,
  });
  return { inbox, notes };
}

test("claude: a task waits for Run, then runs on a claude/* branch with its steps, checked, pushed and shown", async () => {
  const id = "c-20261124-01";
  const { root, repo } = await setup([id]);
  const { claude, runs } = fakeClaude();
  const { inbox, notes } = inboxFor(repo, root, claude, { commands: ["git status"], claude: { model: "sonnet" } });
  try {
    await inbox.sync();
    await inbox.pumpClaude();
    let t = await inbox.task(id);
    assert.deepEqual([t.runBy, t.status, runs.length], ["claude", "waiting", 0], "nothing runs before the tap");
    assert.match(t.branch, /^claude\/c-20261124-01-/);
    assert.ok(t.runAsk, "the PC asks");
    assert.ok(notes.some((n) => n.startsWith("✳ Run this task in Claude Code?") && n.includes("uses your Claude limits")), notes.join("\n"));
    // From the phone, Run answers the ask; a bare remote press is refused.
    await assert.rejects(inbox.run(id, { here: false }), /answers the PC's ask/);
    await inbox.answerRun(t.runAsk!.requestId, "allow", "phone-1");
    await inbox.idle();
    t = await inbox.task(id);
    assert.deepEqual([t.status, t.pushed, t.steps, t.modelUsed], ["done", true, 2, "Claude Code · claude-sonnet-4-5 · medium"]);
    assert.deepEqual(runs, [{ model: "sonnet", commands: ["git status"] }]);
    assert.match(await sh(repo, "ls-remote", "origin", t.branch), /refs\/heads\/claude\//);
    await sh(repo, "fetch", "-q", "origin", t.branch);
    assert.match(await sh(repo, "log", "-1", "--format=%B", "FETCH_HEAD"), /run by Claude Code/);
    assert.ok(notes.some((n) => n.startsWith("✳ Claude Code התחיל משימה")), notes.join("\n"));
    assert.deepEqual([inboxSnapshot(t, undefined, "asks")?.source, inboxSnapshot(t, undefined, "asks")?.state], ["inbox", "done"]);
    const st = await inbox.state(true);
    assert.deepEqual([st.claude?.installed, st.claude?.version, st.claude?.account, st.claude?.used, st.claude?.blocked], [true, "2.1.331", "subscription", 1, undefined]);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("claude: above the 5-hour or weekly threshold nothing starts until the reset; an unknown quota does not hold it", async () => {
  const id = "c-20261124-02";
  const { root, repo } = await setup([id]);
  const now = Date.now();
  const f = fakeClaude({ quota: { fiveHour: { usedPercentage: 81, resetsAt: now + 3_600_000 }, at: now } });
  const { inbox } = inboxFor(repo, root, f.claude);
  try {
    await inbox.sync();
    await assert.rejects(inbox.run(id, { here: true }), /5-hour usage is at 81% \(KesherAI stops at 80%\)/);
    const st = await inbox.state(true);
    assert.equal(st.claude?.blocked?.until, now + 3_600_000);
    assert.equal(f.runs.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
  const { root: r2, repo: repo2 } = await setup([id]);
  const g = fakeClaude();
  const { inbox: i2 } = inboxFor(repo2, r2, g.claude);
  try {
    await i2.sync();
    await i2.run(id, { here: true });
    await i2.idle();
    assert.equal((await i2.task(id)).status, "done");
    assert.equal((await i2.state(true)).claude?.quota, undefined, "shown as unknown");
  } finally {
    rmSync(r2, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("claude: a usage-limit message holds Claude Code: the held tasks go to Claude's own agent", async () => {
  const ids = ["c-20261124-03", "c-20261124-04"];
  const { root, repo } = await setup(ids);
  const until = Date.now() + 2 * 3_600_000;
  const f = fakeClaude({ end: () => ({ result: { ok: false, text: "Claude AI usage limit reached" }, limit: { until } }) });
  const { inbox } = inboxFor(repo, root, f.claude);
  try {
    await inbox.sync();
    await inbox.run(ids[0]!, { here: true });
    await inbox.idle();
    // The run ended deferred; the pump after it hands both unstarted tasks to Claude's own agent (r-20261203-71).
    const attempts = (await inbox.task(ids[0]!)).codingRuns;
    assert.deepEqual(attempts?.map((r) => [r.agent, r.limited]), [["claude", true]]);
    await inbox.pumpClaude();
    for (const id of ids) {
      const t = await inbox.task(id);
      assert.deepEqual([t.runBy, t.executor, t.status, t.movedFrom?.from], ["opus", "opus", "waiting", "claude"], id);
      assert.match(t.note ?? "", /Moved to Claude's own agent: Claude Code's quota guard holds it \(Claude's usage limit was reached/);
      const hub = hubInboxTask(t, Date.now());
      assert.deepEqual([hub?.state, hub?.executor], ["waiting", "claude"]);
      assert.match(hub?.result ?? "", /quota guard holds it/);
    }
    assert.equal(f.runs.length, 1, "nothing else started on Claude Code");
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("claude: a task locked to Claude Code stays while the quota guard holds it; under the threshold nothing moves", async () => {
  const id = "c-20261212-03";
  const { root, repo } = await setup([id]);
  const now = Date.now();
  const f = fakeClaude({ quota: { sevenDay: { usedPercentage: 97, resetsAt: now + 3_600_000 }, at: now } });
  const { inbox } = inboxFor(repo, root, f.claude);
  try {
    await inbox.sync();
    await inbox.setOnlyThis(id, true);
    await inbox.pumpClaude();
    assert.deepEqual([(await inbox.task(id)).runBy, (await inbox.task(id)).status], ["claude", "waiting"]);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
  const { root: r2, repo: repo2 } = await setup([id]);
  const g = fakeClaude({ quota: { sevenDay: { usedPercentage: 40, resetsAt: now + 3_600_000 }, at: now } });
  const { inbox: i2 } = inboxFor(repo2, r2, g.claude);
  try {
    await i2.sync();
    await i2.pumpClaude();
    assert.equal((await i2.task(id)).runBy, "claude");
  } finally {
    rmSync(r2, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("claude: an API-key login and a missing login are refused before anything starts; there is no daily cap", async () => {
  const id = "c-20261124-05";
  for (const [account, re] of [["api-key", /only with your Claude subscription/], ["none", /not signed in/]] as const) {
    const { root, repo } = await setup([id]);
    const f = fakeClaude({ account });
    const { inbox } = inboxFor(repo, root, f.claude);
    try {
      await inbox.sync();
      await assert.rejects(inbox.run(id, { here: true }), re);
      assert.equal(f.runs.length, 0);
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  }
  const ids = ["c-20261124-06", "c-20261124-07"];
  const { root, repo } = await setup(ids);
  const f = fakeClaude();
  // An old config file's `dailyCap` is ignored: the second task starts too.
  const { inbox } = inboxFor(repo, root, f.claude, { claude: { dailyCap: 1 } });
  try {
    await inbox.sync();
    await inbox.run(ids[0]!, { here: true });
    await inbox.idle();
    await inbox.run(ids[1]!, { here: true });
    await inbox.idle();
    assert.equal(f.runs.length, 2);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("claude: a partial run stays on Claude Code and resumes from its -partial branch; never handed to Antigravity (18.12)", async () => {
  const id = "c-20261218-58";
  const { root, repo } = await setup([id]);
  const f = fakeClaude();
  const seen: string[] = [];
  const run = f.claude.run;
  f.claude.run = async (o) => {
    seen.push(readFileSync(join(o.worktree, "apps", "a.ts"), "utf8").trim());
    return run(o);
  };
  // A failing check turns the changed run into "partial".
  const { inbox } = inboxFor(repo, root, f.claude, { claude: { askRun: false }, commands: ["git rev-parse --verify --quiet refs/heads/no-such-ref"] });
  try {
    await inbox.sync();
    await inbox.pumpClaude();
    for (let i = 0; i < 150 && f.runs.length < 2; i++) {
      await inbox.idle();
      await new Promise((r) => setTimeout(r, 20));
    }
    for (let i = 0; i < 150 && (await inbox.task(id)).status !== "partial"; i++) {
      await inbox.idle();
      await new Promise((r) => setTimeout(r, 20));
    }
    const t = await inbox.task(id);
    assert.equal(f.runs.length, 2, "the second run is on Claude Code again");
    assert.deepEqual(seen, ["export const a = 1;", "export const a = 2;"], "the second run starts from the first run's partial branch");
    assert.deepEqual([t.runBy, t.status, t.handoff], ["claude", "partial", undefined], "after two partials nobody Run-gated or closed gets it");
    assert.match(t.branch, /^claude\/.*-partial$/);
    assert.deepEqual(t.chain?.map((c) => `${c.by}:${c.status}`), ["claude:partial", "claude:partial"]);
    assert.match(t.chain?.[0]?.why ?? "", /stays on Claude Code/);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("claude: with Run tap per task off, its tasks run by themselves, one at a time", async () => {
  const ids = ["c-20261124-08", "c-20261124-09"];
  const { root, repo } = await setup(ids);
  const f = fakeClaude();
  const { inbox } = inboxFor(repo, root, f.claude, { claude: { askRun: false } });
  try {
    await inbox.sync();
    await inbox.pumpClaude();
    for (let i = 0; i < 100 && f.runs.length < 2; i++) {
      await inbox.idle();
      await new Promise((r) => setTimeout(r, 20));
    }
    await inbox.idle();
    assert.deepEqual(await Promise.all(ids.map(async (x) => (await inbox.task(x)).status)), ["done", "done"]);
    assert.equal((await inbox.task(ids[0]!)).runAsk, undefined, "no ask when it runs by itself");
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("claude: a task added for it starts at once, without waiting for the next look; with Run tap per task it only waits", async () => {
  const { root, repo } = await setup([]);
  const f = fakeClaude();
  const free = inboxFor(repo, root, f.claude, { claude: { askRun: false } }).inbox;
  try {
    const t = await free.add({ title: "Add a clear button", goal: "Add a Clear all button.", executor: "claude", risk: "medium" });
    for (let i = 0; i < 100 && f.runs.length < 1; i++) await new Promise((r) => setTimeout(r, 20));
    await free.idle();
    assert.equal(f.runs.length, 1, "started by the add itself: no sync, no pump call");
    assert.equal((await free.task(t.id)).runBy, "claude");
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
  const gated = await setup([]);
  const g = fakeClaude();
  const held = inboxFor(gated.repo, gated.root, g.claude).inbox;
  try {
    const t = await held.add({ title: "Add a clear button", goal: "Add a Clear all button.", executor: "claude", risk: "medium" });
    await held.idle();
    assert.equal(g.runs.length, 0);
    assert.equal((await held.task(t.id)).status, "waiting");
  } finally {
    rmSync(gated.root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("claude: Claude Code keeps its own line: a task queued while another runs starts by itself when it ends", async () => {
  const ids = ["c-20261218-01", "c-20261218-02"];
  const { root, repo } = await setup(ids);
  const f = fakeClaude();
  // Run tap per task stays on (the default): the Queue tap is the user's start for the second task.
  const { inbox } = inboxFor(repo, root, f.claude);
  try {
    await inbox.sync();
    await inbox.run(ids[0]!, { here: true });
    const q = await inbox.queueAdd(ids[1]!, "pc");
    assert.match(q.note ?? "", /Claude Code/);
    for (let i = 0; i < 100 && f.runs.length < 2; i++) {
      await inbox.idle();
      await new Promise((r) => setTimeout(r, 20));
    }
    await inbox.idle();
    assert.deepEqual(await Promise.all(ids.map(async (x) => (await inbox.task(x)).status)), ["done", "done"]);
    assert.equal(f.runs.length, 2);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("claude: a queued task is remembered over a restart and starts by itself (Run tap per task on)", async () => {
  const ids = ["c-20261221-11", "c-20261221-12"];
  const { root, repo } = await setup(ids);
  const before = fakeClaude({ account: "none" });
  const after = fakeClaude();
  try {
    // Claude Code cannot run yet, so the queued task is still waiting when KesherAI "restarts".
    const first = inboxFor(repo, root, before.claude).inbox;
    await first.sync();
    await first.queueAdd(ids[0]!, "pc");
    await first.idle();
    assert.equal(before.runs.length, 0);
    assert.equal((await first.task(ids[0]!)).queuedByUser, true);
    const second = inboxFor(repo, root, after.claude).inbox;
    await second.sync();
    for (let i = 0; i < 100 && after.runs.length < 1; i++) await new Promise((r) => setTimeout(r, 20));
    await second.idle();
    assert.equal((await second.task(ids[0]!)).status, "done");
    assert.equal((await second.task(ids[1]!)).status, "waiting", "not queued: still waits for Run");
    assert.equal(after.runs.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("claude: its line goes by category: a later 0a task runs before an earlier 16 one", async () => {
  const ids = ["c-20261218-03", "c-20261218-04"];
  const { root, repo } = await setup(ids, { [ids[0]!]: "16 – Redesign the clear button", [ids[1]!]: "0a – Autonomy: the queue by category" });
  const f = fakeClaude();
  const { inbox } = inboxFor(repo, root, f.claude, { claude: { askRun: false } });
  try {
    await inbox.sync();
    const rows = await inbox.list();
    const row = rows.find((t) => t.id === ids[1]);
    assert.equal(row?.category, "0a");
    // The sync may already have started Claude Code on it (it is first in line); else it waits as next.
    if (row?.status === "waiting") {
      assert.equal(row.order?.rank, 1);
      assert.match(row.order?.reason.en ?? "", /^Next in Claude Code's line: category 0a autonomy/);
    } else {
      assert.notEqual(rows.find((t) => t.id === ids[0])?.status, "running", "the 16 task did not start first");
    }
    await inbox.pumpClaude();
    for (let i = 0; i < 100 && f.runs.length < 2; i++) {
      await inbox.idle();
      await new Promise((r) => setTimeout(r, 20));
    }
    await inbox.idle();
    const [late16, early0a] = await Promise.all(ids.map((x) => inbox.task(x)));
    assert.deepEqual([late16?.status, early0a?.status], ["done", "done"]);
    assert.ok((early0a?.startedAt ?? Infinity) <= (late16?.startedAt ?? 0), "the 0a task started first");
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("claude: idle Claude Code pulls a task that has not started on another provider; the switch off keeps it there", async () => {
  for (const on of [true, false]) {
    const id = on ? "c-20261212-01" : "c-20261212-02";
    const { root, repo } = await setup([id]);
    const f = fakeClaude();
    let clock = Date.now();
    const { inbox } = inboxFor(repo, root, f.claude, { claude: { pullUnstarted: on } }, () => clock);
    try {
      await inbox.sync();
      await inbox.reassign(id, "antigravity");
      await inbox.pumpClaude();
      assert.equal((await inbox.task(id)).runBy, "antigravity", "its own line goes first");
      clock += 11 * 60_000;
      await inbox.pumpClaude();
      const t = await inbox.task(id);
      if (!on) {
        assert.equal(t.runBy, "antigravity");
        continue;
      }
      assert.equal(t.runBy, "claude");
      assert.equal(t.status, "waiting");
      assert.equal(t.movedFrom?.reason, "claude-pull");
      assert.equal(t.movedFrom?.from, "antigravity");
      assert.match(t.watchLog?.at(-1)?.text ?? "", /Claude Code took it from Antigravity/);
      assert.ok(t.runAsk, "Run tap per task: it waits for the Run");
      assert.equal(f.runs.length, 0);
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  }
});

/** A fake Claude Code that feeds `events` to the runner, then ends the way a killed run does when the runner aborted it. */
function cappedClaude(events: ClaudeEvent[], end?: Partial<ClaudeRunEnd>) {
  /** Events fed in each run (a stopped task may be run again). */
  const fed: number[] = [];
  const { claude } = fakeClaude();
  claude.run = async ({ onEvent, signal }) => {
    fed.push(0);
    for (const e of events) {
      if (signal?.aborted) break;
      onEvent(e);
      fed[fed.length - 1]!++;
    }
    if (end) return { code: 1, stderr: "", ...end };
    return signal?.aborted ? { code: -1, stderr: "killed" } : { code: 0, result: { ok: true, text: "Done." }, stderr: "" };
  };
  return { claude, fed };
}

/** Runs one Claude task to its end with these settings and returns it. */
async function runCapped(id: string, claude: TaskInboxDeps["claude"], claudeSettings: Record<string, unknown>) {
  const { root, repo } = await setup([id]);
  const { inbox } = inboxFor(repo, root, claude, { commands: ["pnpm test"], claude: { askRun: false, ...claudeSettings } });
  try {
    await inbox.sync();
    await inbox.pumpClaude();
    for (let i = 0; i < 150 && !["done", "failed", "partial"].includes((await inbox.task(id)).status); i++) {
      await inbox.idle();
      await new Promise((r) => setTimeout(r, 20));
    }
    return await inbox.task(id);
  } finally {
    // The status is final before the run has cleaned up (its worktree, the next pump, the inbox branch): wait for that
    // before the repository goes, or it works on in a deleted folder during the next test.
    step(`${id}: waiting for the inbox`);
    await inbox.idle();
    await inbox.flushCommits();
    await inbox.idle();
    step(`${id}: removing the repository`);
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

test("claude: a run past the token cap is aborted and the task ends with the token-cap note", async () => {
  const usage = (n: number): ClaudeEvent => ({ kind: "usage", id: `m${n}`, tokens: 400 });
  const { claude, fed } = cappedClaude([usage(1), usage(2), usage(3), usage(4), usage(5)]);
  const t = await runCapped("c-20261220-01", claude, { maxTokens: 1000 });
  assert.equal(fed[0], 3, "the run is aborted at the event that crossed the cap; later events are not fed");
  assert.notEqual(t.status, "done");
  assert.match(t.note ?? "", /Stopped at the token cap \(1,200 of 1,000 tokens/);
  assert.match(t.note ?? "", /raise the cap in Settings/);
});

test("claude: the same check failing twice in a row aborts the run with the repeated-failure note", async () => {
  const call = (n: number): ClaudeEvent => ({ kind: "step", id: `b${n}`, step: { tool: "Bash", args: { command: "pnpm test" } } });
  const fail = (n: number, line: number): ClaudeEvent => ({ kind: "toolResult", id: `b${n}`, error: `FAIL a.test.ts:${line} expected 1` });
  const { claude, fed } = cappedClaude([call(1), fail(1, 10), call(2), fail(2, 12), call(3), fail(3, 14)]);
  const t = await runCapped("c-20261220-02", claude, { sameFailureStop: 2 });
  assert.equal(fed[0], 4, "stopped at the second identical failure");
  assert.notEqual(t.status, "done");
  assert.match(t.note ?? "", /Stopped: the check "pnpm test" failed 2 times with the same error/);
});

test("claude: with the caps off the same events run to the end", async () => {
  const events: ClaudeEvent[] = [{ kind: "usage", id: "m1", tokens: 9_000_000 }, { kind: "step", id: "b1", step: { tool: "Bash", args: { command: "pnpm test" } } }, { kind: "toolResult", id: "b1", error: "x" }, { kind: "step", id: "b2", step: { tool: "Bash", args: { command: "pnpm test" } } }, { kind: "toolResult", id: "b2", error: "x" }];
  const { claude, fed } = cappedClaude(events);
  const t = await runCapped("c-20261220-03", claude, { maxTokens: 0, sameFailureStop: 0 });
  assert.equal(fed[0], events.length);
  assert.ok(!/Stopped/.test(t.note ?? ""), t.note);
});

test("claude: a run that ends on the turn cap gets its own note with the number of turns", async () => {
  const { claude } = cappedClaude([], { result: { ok: false, text: "", subtype: "error_max_turns" } });
  const t = await runCapped("c-20261220-04", claude, { maxTurns: 30 });
  assert.notEqual(t.status, "done");
  assert.match(t.note ?? "", /Stopped at the turn cap \(30 turns\)\. Split the task/);
  assert.ok(!/token cap|same error/.test(t.note ?? ""));
});

test("claude: waiting tasks in Claude's own line do not make Claude Code count as busy (the night self-check needs it idle)", async () => {
  const id = "c-20261124-77";
  const { root, repo } = await setup([id]);
  const { claude } = fakeClaude();
  const { inbox } = inboxFor(repo, root, claude, { commands: ["git status"], claude: { model: "sonnet" } });
  try {
    await inbox.sync();
    assert.equal((await inbox.task(id)).status, "waiting");
    assert.equal(await inbox.claudeIdle(), true);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("claude: the owner changes a waiting task's paths, only inside the allowed ones and never while it runs", async () => {
  const id = "c-20261224-01";
  const { root, repo } = await setup([id]);
  let during: unknown;
  const { claude } = fakeClaude();
  const run = claude.run;
  const { inbox } = inboxFor(repo, root, claude, { commands: ["git status"], allowedPaths: ["apps/**", "docs/**"] });
  claude.run = async (o) => {
    during = await inbox.setAllowedPaths(id, ["apps/**", "docs/**"]).then(() => "changed", (e: Error) => e.message);
    return run(o);
  };
  try {
    await inbox.sync();
    await assert.rejects(inbox.setAllowedPaths(id, ["packages/**"]), /inside the allowed paths/);
    await assert.rejects(inbox.setAllowedPaths(id, ["apps/../secret"]), /plain relative path/);
    await assert.rejects(inbox.setAllowedPaths(id, []), /1 to 20/);
    assert.deepEqual((await inbox.setAllowedPaths(id, ["apps/a.ts"])).allowedPaths, ["apps/a.ts"]);
    await inbox.run(id, { here: true });
    await inbox.pumpClaude();
    for (let i = 0; i < 600 && ["waiting", "queued", "running"].includes((await inbox.task(id)).status); i++) await new Promise((r) => setTimeout(r, 100));
    assert.match(String(during), /between runs/);
    assert.deepEqual((await inbox.task(id)).allowedPaths, ["apps/a.ts"]);
  } finally {
    await inbox.idle();
    await inbox.flushCommits();
    await inbox.idle();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("claude: a task added for an idle Claude Code (an @mention) starts at once, with no look of the branch (W8)", async () => {
  const { root, repo } = await setup([]);
  const { claude, runs } = fakeClaude();
  const { inbox } = inboxFor(repo, root, claude, { commands: ["git status"], allowedPaths: ["apps/**"], claude: { askRun: false } });
  try {
    await inbox.sync();
    const t = await inbox.add({ title: "Add a clear button", goal: "Add a Clear all button.", executor: "claude", risk: "low", check: "" });
    for (let i = 0; i < 600 && !runs.length; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(runs.length, 1, t.id);
  } finally {
    await inbox.idle();
    await inbox.flushCommits();
    await inbox.idle();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

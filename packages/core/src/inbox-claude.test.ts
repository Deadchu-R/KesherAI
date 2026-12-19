import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ClaudeQuota } from "@kesher/shared";
import { inboxSnapshot } from "./agent-activity.js";
import { TaskInbox, type RunCmd, type TaskInboxDeps } from "./inbox-runner.js";
import { hubInboxTask } from "./hub-client.js";
import type { ClaudeRunEnd } from "./claude-exec.js";

/**
 * The `claude` executor (Claude Code on the PC with the user's own subscription): a task waits for the Run tap, runs
 * in its own worktree on a `claude/*` branch with every step counted, is checked and pushed like the others; the quota
 * thresholds, the daily cap, the login check and a usage-limit message hold it back. A local bare repo and a fake
 * Claude Code stand in for GitHub and the CLI.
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
    assert.deepEqual([t.status, t.pushed, t.steps, t.modelUsed], ["done", true, 2, "Claude Code · claude-sonnet-4-5"]);
    assert.deepEqual(runs, [{ model: "sonnet", commands: ["git status"] }]);
    assert.match(await sh(repo, "ls-remote", "origin", t.branch), /refs\/heads\/claude\//);
    await sh(repo, "fetch", "-q", "origin", t.branch);
    assert.match(await sh(repo, "log", "-1", "--format=%B", "FETCH_HEAD"), /run by Claude Code/);
    assert.ok(notes.some((n) => n.startsWith("✳ Claude Code התחיל משימה")), notes.join("\n"));
    assert.deepEqual([inboxSnapshot(t, undefined, "asks")?.source, inboxSnapshot(t, undefined, "asks")?.state], ["inbox", "done"]);
    const st = await inbox.state(true);
    assert.deepEqual([st.claude?.installed, st.claude?.version, st.claude?.account, st.claude?.used, st.claude?.blocked], [true, "2.1.331", "subscription", 1, undefined]);
  } finally {
    rmSync(root, { recursive: true, force: true });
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
    rmSync(root, { recursive: true, force: true });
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
    rmSync(r2, { recursive: true, force: true });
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
    rmSync(root, { recursive: true, force: true });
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
    rmSync(root, { recursive: true, force: true });
  }
  const { root: r2, repo: repo2 } = await setup([id]);
  const g = fakeClaude({ quota: { sevenDay: { usedPercentage: 40, resetsAt: now + 3_600_000 }, at: now } });
  const { inbox: i2 } = inboxFor(repo2, r2, g.claude);
  try {
    await i2.sync();
    await i2.pumpClaude();
    assert.equal((await i2.task(id)).runBy, "claude");
  } finally {
    rmSync(r2, { recursive: true, force: true });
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
      rmSync(root, { recursive: true, force: true });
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
    rmSync(root, { recursive: true, force: true });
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
    rmSync(root, { recursive: true, force: true });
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
    rmSync(root, { recursive: true, force: true });
  }
});

test("claude: with tasks at once at 2, two Claude Code tasks run side by side; Run is refused only when both lanes are busy", async () => {
  const ids = ["c-20261219-01", "c-20261219-02", "c-20261219-03"];
  const { root, repo } = await setup(ids);
  let live = 0;
  let most = 0;
  const gates: Array<() => void> = [];
  const worktrees = new Set<string>();
  const f = fakeClaude();
  const run = f.claude.run;
  f.claude.run = async (o) => {
    live++;
    most = Math.max(most, live);
    worktrees.add(o.worktree);
    await new Promise<void>((r) => gates.push(r));
    try {
      return await run(o);
    } finally {
      live--;
    }
  };
  const { inbox } = inboxFor(repo, root, f.claude, { claude: { parallel: 2 } });
  try {
    await inbox.sync();
    await inbox.run(ids[0]!, { here: true });
    // One lane is busy, one is free: the second Run starts beside it instead of being refused.
    await inbox.run(ids[1]!, { here: true });
    for (let i = 0; i < 200 && live < 2; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(live, 2, "two Claude Code tasks run at once");
    assert.equal(worktrees.size, 2, "each in its own worktree");
    // Both lanes busy: the third is refused, and says so.
    await assert.rejects(inbox.run(ids[2]!, { here: true }), /all 2 lanes busy/);
    while (gates.length) gates.shift()!();
    await inbox.idle();
    assert.deepEqual(await Promise.all(ids.slice(0, 2).map(async (x) => (await inbox.task(x)).status)), ["done", "done"]);
    assert.equal(most, 2);
    // A lane is free again: the third starts now.
    await inbox.run(ids[2]!, { here: true });
    for (let i = 0; i < 200 && !gates.length; i++) await new Promise((r) => setTimeout(r, 20));
    while (gates.length) gates.shift()!();
    await inbox.idle();
    assert.equal((await inbox.task(ids[2]!)).status, "done");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("claude: a one-off override (3 until a time) widens the lanes, then the setting counts again", async () => {
  const ids = ["c-20261219-04", "c-20261219-05"];
  const { root, repo } = await setup(ids);
  let clock = Date.parse("2026-12-19T08:00:00Z");
  const gates: Array<() => void> = [];
  const f = fakeClaude();
  const run = f.claude.run;
  f.claude.run = async (o) => {
    await new Promise<void>((r) => gates.push(r));
    return run(o);
  };
  const until = Date.parse("2026-12-19T09:00:00Z");
  const { inbox } = inboxFor(repo, root, f.claude, { claude: { parallel: 1, parallelOverride: { lanes: 3, until } } }, () => clock);
  try {
    await inbox.sync();
    await inbox.run(ids[0]!, { here: true });
    // The override has ended: back to the setting (1), so the second Run is refused while the first runs.
    clock = until + 1;
    await assert.rejects(inbox.run(ids[1]!, { here: true }), /all 1 lane busy/);
    clock = until - 60_000;
    await inbox.run(ids[1]!, { here: true });
    for (let i = 0; i < 200 && gates.length < 2; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(gates.length, 2, "both run while the override lasts");
    while (gates.length) gates.shift()!();
    await inbox.idle();
  } finally {
    rmSync(root, { recursive: true, force: true });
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
    rmSync(root, { recursive: true, force: true });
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
    rmSync(root, { recursive: true, force: true });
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
      rmSync(root, { recursive: true, force: true });
    }
  }
});

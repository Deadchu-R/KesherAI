import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { agent } from "@agentclientprotocol/sdk";
import { INBOX_GIT_MISSING, type InboxTaskView } from "@kesher/shared";
import { AcpAgent } from "./acp.js";
import { modelAgent } from "./acp-models.test.js";
import { TaskInbox, ghostcliMayPull, isQuotaError, rememberFail, nextInLineTitle, quotaUntil, requeueBranchFailures, requeueSearchFailures, searchRetryDue, SEARCH_RETRY_MS, type RunCmd } from "./inbox-runner.js";
import { DispatchLog, DispatchRuns } from "./dispatch-runs.js";
import { TaskBoard } from "./task-board.js";
import { Notifier, inboxAskButtons } from "./notify.js";
import { inboxRunAnswer } from "./ask-note.js";
import { KesherConfigSchema } from "./config.js";
import { waitFor, rmRetry } from "./test-util.js";

/** Notification settings as a fresh config has them. */
const NOTE_SETTINGS = KesherConfigSchema.parse({}).notifications;

// The tester's own git identity, as a user's global config would have it: the inbox must never commit with it.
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

const TASK = (id: string, paths = "[apps/**]") => `---
id: ${id}
title: Clear all downloads
executor: antigravity
risk: low
allowed_paths: ${paths}
check: git status
max_files: 5
---

## Goal
Add a "Clear all" button.
`;

/** A project with an `origin` (a bare repo) and a task on its inbox branch, as Claude would push it. */
async function setup(tasks: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "kesher-inbox-"));
  const origin = join(root, "origin.git");
  const repo = join(root, "repo");
  await sh(root, "init", "--quiet", "--bare", "-b", "main", origin);
  await sh(root, "clone", "--quiet", origin, repo);
  await sh(repo, "checkout", "-q", "-b", "main");
  mkdirSync(join(repo, "apps"), { recursive: true });
  writeFileSync(join(repo, "apps", "a.ts"), "export const a = 1;\n");
  writeFileSync(join(repo, "AGENTS.md"), "rules\n");
  await sh(repo, "add", "-A");
  await sh(repo, "commit", "-q", "-m", "init");
  await sh(repo, "push", "-q", "origin", "main");
  // Claude's side: another clone writes tasks/ on the inbox branch.
  const claude = join(root, "claude");
  await sh(root, "clone", "--quiet", origin, claude);
  await sh(claude, "checkout", "-q", "--orphan", "kesher-inbox");
  await sh(claude, "rm", "-rfq", ".");
  for (const [id, text] of Object.entries(tasks)) {
    mkdirSync(join(claude, "tasks"), { recursive: true });
    writeFileSync(join(claude, "tasks", `${id}.md`), text);
  }
  await sh(claude, "add", "-A");
  await sh(claude, "commit", "-q", "-m", "tasks");
  await sh(claude, "push", "-q", "origin", "kesher-inbox");
  return { root, origin, repo };
}

/** A fake `agy acp`: asks for a push (denied by the policy), an install (asked), edits a file in its folder. */
function fakeAgy(write: Record<string, string>, seen: { prompts: number; push?: string; install?: string; mode?: string; cancels?: number; before?: (cwd: string) => Promise<void> }) {
  let cwd = "";
  return agent()
    .onRequest("initialize", () => ({ protocolVersion: 1, agentInfo: { name: "fake-agy" }, authMethods: [] }))
    .onRequest("session/new", ({ params }) => {
      cwd = params.cwd;
      return { sessionId: "s1", modes: { currentModeId: "default", availableModes: [{ id: "default", name: "Default" }, { id: "accept-edits", name: "Accept edits" }] }, configOptions: [{ id: "model", name: "Model", category: "model", type: "select", currentValue: "gemini-flash", options: [{ value: "gemini-flash", name: "Gemini 3.8 Flash" }] }] };
    })
    .onRequest("session/set_mode", ({ params }) => {
      seen.mode = params.modeId;
      return {};
    })
    .onRequest("session/prompt", async ({ params, client }) => {
      seen.prompts++;
      const sessionId = params.sessionId;
      const options = [
        { optionId: "yes", name: "Allow", kind: "allow_once" as const },
        { optionId: "no", name: "Deny", kind: "reject_once" as const },
      ];
      const push = await client.request("session/request_permission", { sessionId, toolCall: { toolCallId: "t1", title: "git push", kind: "execute", rawInput: { command: "git push origin HEAD" } }, options });
      seen.push = push.outcome.outcome === "selected" ? push.outcome.optionId : "cancelled";
      // The real agy ends its turn "cancelled" after a refused step.
      if (seen.cancels && seen.prompts <= seen.cancels) return { stopReason: "cancelled" };
      const install = await client.request("session/request_permission", { sessionId, toolCall: { toolCallId: "t2", title: "to filter the list", kind: "execute", rawInput: { command: "pnpm add fuse.js" } }, options });
      seen.install = install.outcome.outcome === "selected" ? install.outcome.optionId : "cancelled";
      const python = await client.request("session/request_permission", { sessionId, toolCall: { toolCallId: "t3", title: "a script", kind: "execute", rawInput: { command: "python gen.py" } }, options });
      void python;
      await client.notify("session/update", { sessionId, update: { sessionUpdate: "plan", entries: [{ content: "Edit the page", priority: "high", status: "completed" }] } });
      await seen.before?.(cwd);
      for (const [p, text] of Object.entries(write)) {
        mkdirSync(dirname(join(cwd, p)), { recursive: true });
        writeFileSync(join(cwd, p), text);
      }
      await client.notify("session/update", { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Changed apps/a.ts. Checked with git status." } } });
      return { stopReason: "end_turn" };
    });
}

/** The heavy job the test pretends runs (heavy-gate.ts), if any. */
let heavyNow: string | undefined;

async function inboxFor(repo: string, root: string, write: Record<string, string>, seen: { prompts: number; push?: string; install?: string; mode?: string; cancels?: number; before?: (cwd: string) => Promise<void> }, now = () => Date.now(), approvalMs = 300, run?: RunCmd) {
  const notes: string[] = [];
  const noteOpts: Array<{ path?: string; actions?: Array<{ label: string; path: string }>; ask?: { requestId: string; question: string; until: number } } | undefined> = [];
  const closed: string[] = [];
  const board = new TaskBoard(join(root, "board.json"));
  const settings: Record<string, unknown> = { enabled: true, repo, branch: "kesher-inbox", dailyCap: 2, askSteps: true };
  const inbox = new TaskInbox({
    settings: () => settings,
    file: join(root, "inbox.json"),
    git,
    run: run ?? (git.length ? async (cwd, args) => (args[0] === "git" ? git(cwd, args.slice(1)) : { code: 1, out: "not in tests" }) : git),
    startAgent: (_cwd, h) => AcpAgent.connect(fakeAgy(write, seen), h),
    board,
    notify: (t, b, o) => void (notes.push(`${t} ${b}`), noteOpts.push(o)),
    asksClosed: (ids) => void closed.push(...ids),
    // A game is running: Antigravity runs in the cloud, so Run still goes ahead.
    busy: async () => ({ free: false, reasons: ["game: Elden Ring"] }),
    me: { username: "someone", home: join(root, "home", "someone") },
    now,
    heavy: () => heavyNow,
    approvalMs,
  });
  return { inbox, notes, noteOpts, board, settings, closed };
}

const settle = async (inbox: TaskInbox, id: string) => {
  await inbox.idle();
  return inbox.task(id);
};

test("inbox run: a turn that ends cancelled after a refused step continues; after three it fails naming the step", async () => {
  for (const [cancels, status] of [[1, "done"], [3, "waiting"]] as const) {
    const id = `c-20261227-0${cancels}`;
    const { root, repo } = await setup({ [id]: TASK(id) });
    const seen = { prompts: 0, cancels } as { prompts: number; cancels: number };
    const { inbox } = await inboxFor(repo, root, { "apps/a.ts": "export const a = 2;\n" }, seen);
    try {
      await inbox.sync();
      await inbox.run(id, { here: true });
      const t = await settle(inbox, id);
      assert.equal(t.status, status, t.note);
      assert.equal(seen.prompts, cancels === 1 ? 2 : 3, "at most two more prompts");
      // A failed run goes back to the queue for another try; its note names the refused step.
      if (status === "waiting") assert.match(t.note ?? "", /cancelled after a refused step: git push.*back in the queue/, "the failure names the refused step");
    } finally {
      await rmRetry(root);
    }
  }
});

test("inbox run: Run on the PC, the policy, KesherAI's checks, one agy branch and the result pushed", async () => {
  const { root, origin, repo } = await setup({ "c-20261119-02": TASK("c-20261119-02") });
  const seen = { prompts: 0 } as { prompts: number; push?: string; install?: string; mode?: string };
  const { inbox, notes, board } = await inboxFor(repo, root, { "apps/a.ts": "export const a = 2;\n" }, seen);
  try {
    await inbox.sync();
    let t = await inbox.task("c-20261119-02");
    assert.equal(t.status, "waiting");
    assert.equal(t.runBy, "antigravity");
    assert.ok(t.runAsk, "the PC asks right away");
    assert.ok(notes.some((n) => /Run this task in Antigravity\?/.test(n)), "and the phone is told");
    assert.ok((await board.read()).tasks.some((x) => x.id === t.boardId && /\[Inbox c-20261119-02\]/.test(x.title)), "on the shared board");

    t = await inbox.run("c-20261119-02", { here: true });
    assert.equal(t.status, "running");
    assert.equal((await inbox.run("c-20261119-02", { here: true })).status, "running", "a second Run on the running task starts nothing");
    // The install is asked; nobody answers within the (test) 300 ms, so it is denied.
    t = await settle(inbox, "c-20261119-02");
    assert.equal(seen.prompts, 1, "one prompt per Run");
    assert.equal(seen.mode, "accept-edits");
    assert.equal(seen.push, "no", "git push is denied by the policy");
    assert.equal(seen.install, "no", "an unanswered ask is denied");
    assert.equal(t.status, "done", t.note);
    assert.equal(t.branch, "agy/c-20261119-02-clear-all-downloads");
    assert.equal(t.pushed, true);
    assert.equal(t.modelUsed, "Gemini 3.8 Flash");
    assert.deepEqual(t.files, [{ path: "apps/a.ts", added: 1, removed: 1 }]);
    assert.ok(t.checks?.every((c) => c.ok));
    assert.ok(t.decisions?.some((d) => d.verdict === "deny" && /only KesherAI/.test(d.rule)));
    assert.ok(t.decisions?.some((d) => d.verdict === "deny" && d.tier === "blocked"), "each decision carries its tier");
    assert.ok(t.decisions?.some((d) => d.verdict === "ask" && d.tier === "ask"), "an unsure step is on the Needs-approval tier");
    assert.ok(t.decisions?.some((d) => d.verdict === "ask" && d.answer === "timeout"));
    // On origin: the work branch (by KesherAI's own identity) and the result file; main untouched.
    const remote = await sh(origin, "branch", "--list");
    assert.match(remote, /agy\/c-20261119-02-clear-all-downloads/);
    assert.equal(await sh(origin, "log", "-1", "--format=%an <%ae>", "agy/c-20261119-02-clear-all-downloads"), "KesherAI <kesherai@noreply.invalid>");
    assert.equal(await sh(origin, "rev-list", "--count", "main"), "1", "main is never pushed");
    const result = await sh(origin, "show", "kesher-inbox:results/c-20261119-02.md");
    assert.match(result, /status: done/);
    assert.match(result, /branch: agy\/c-20261119-02-clear-all-downloads/);
    const item = (await board.read()).tasks.find((x) => x.id === t.boardId);
    assert.equal(item?.status, "done");
    assert.equal((await inbox.state(true)).today.used, 1);
  } finally {
    await rmRetry(root);
  }
});

test("inbox run: a task in a Python project with pytest ends done, checked by the detected command", async () => {
  const task = TASK("c-20261119-30").replace("check: git status\n", "");
  const { root, repo } = await setup({ "c-20261119-30": task });
  writeFileSync(join(repo, "pytest.ini"), "[pytest]\n");
  await sh(repo, "add", "-A");
  await sh(repo, "commit", "-q", "-m", "pytest");
  await sh(repo, "push", "-q", "origin", "main");
  const ran: string[] = [];
  const run: RunCmd = async (cwd, args) => {
    if (args[0] === "git") return git(cwd, args.slice(1));
    ran.push(args.join(" "));
    return { code: 0, out: "1 passed" };
  };
  const { inbox } = await inboxFor(repo, root, { "apps/a.ts": "export const a = 2;\n" }, { prompts: 0 }, undefined, undefined, run);
  try {
    await inbox.sync();
    await inbox.run("c-20261119-30", { here: true });
    const t = await settle(inbox, "c-20261119-30");
    const python = process.platform === "win32" ? "python" : "python3";
    assert.deepEqual(ran, [`${python} -B -m pytest -p no:cacheprovider`]);
    assert.equal(t.status, "done", t.note);
    assert.equal((await inbox.state(true)).detectedCheck, ran[0]);
  } finally {
    await rmRetry(root);
  }
});

test("inbox run: from the phone, Run is the answer to the PC's ask — one answer, one task; expired asks start nothing", async () => {
  const { root, repo } = await setup({ "c-20261119-03": TASK("c-20261119-03") });
  const seen = { prompts: 0 };
  let clock = Date.now();
  const { inbox } = await inboxFor(repo, root, { "apps/a.ts": "export const a = 3;\n" }, seen, () => clock);
  try {
    await inbox.sync();
    await assert.rejects(inbox.run("c-20261119-03", { here: false }), (e: { code?: number }) => e.code === 403);
    const ask = (await inbox.task("c-20261119-03")).runAsk!;
    assert.equal(await inbox.answerRun("not-the-id", "allow", "phone-1"), undefined);
    assert.equal(await inbox.answerRun(ask.requestId, "allow", ""), undefined, "no verified sender, nothing starts");
    // "Not now" uses the ask up.
    assert.equal((await inbox.answerRun(ask.requestId, "deny", "phone-1"))?.status, "waiting");
    assert.equal(await inbox.answerRun(ask.requestId, "allow", "phone-1"), undefined, "a used ask cannot start it");
    // A new ask expires after its 30 (here 0.3 s of clock) minutes.
    const again = (await inbox.askRun("c-20261119-03")).runAsk!;
    clock += 1000;
    assert.equal(await inbox.answerRun(again.requestId, "allow", "phone-1"), undefined);
    // A fresh one answered in time runs the task once.
    const fresh = (await inbox.askRun("c-20261119-03")).runAsk!;
    assert.equal(inbox.openAsks().length, 1);
    const t = await inbox.answerRun(fresh.requestId, "allow", "phone-1");
    assert.equal(t?.status, "running");
    assert.equal(await inbox.answerRun(fresh.requestId, "allow", "phone-1"), undefined, "a yes is never remembered");
    await settle(inbox, "c-20261119-03");
    assert.equal(seen.prompts, 1);
  } finally {
    await rmRetry(root);
  }
});

test("inbox run: Run from the hub drops the PC's own ask at once and the phone's later Run tap starts nothing", async () => {
  const { root, repo } = await setup({ "c-20261121-01": TASK("c-20261121-01") });
  const seen = { prompts: 0 };
  const { inbox } = await inboxFor(repo, root, { "apps/a.ts": "export const a = 4;\n" }, seen);
  try {
    await inbox.sync();
    const ask = (await inbox.task("c-20261121-01")).runAsk!;
    assert.ok(ask, "the PC asked 'Run this?' for the waiting task");
    // Every change is reported at once: the first one after Run already says running, with no ask left.
    const seenStates: string[] = [];
    inbox.onChange(() => void inbox.list().then((l) => seenStates.push(`${l[0]?.status}/${l[0]?.runAsk ? "ask" : "noask"}`)));
    await inbox.run("c-20261121-01", { approvedBy: "hub:dphone" });
    await inbox.idle();
    assert.equal(seenStates[0], "running/noask");
    assert.equal(inbox.openAsks().length, 0, "no ask is left for the phone to show");
    // The push's Run button on the old ask: quiet no-op, and a second Run on the task changes nothing.
    assert.equal(await inbox.answerRun(ask.requestId, "allow", "phone-1"), undefined);
    await settle(inbox, "c-20261121-01");
    assert.equal(seen.prompts, 1, "one Run is one run");
  } finally {
    await rmRetry(root);
  }
});

test("inbox run: a second Run on a task that is already starting is a quiet no-op", async () => {
  const { root, repo } = await setup({ "c-20261121-02": TASK("c-20261121-02") });
  const seen = { prompts: 0 };
  const { inbox } = await inboxFor(repo, root, { "apps/a.ts": "export const a = 5;\n" }, seen);
  try {
    await inbox.sync();
    const first = inbox.run("c-20261121-02", { approvedBy: "hub:dphone" });
    const second = inbox.run("c-20261121-02", { approvedBy: "phone-1" });
    const [a, b] = await Promise.all([first, second]);
    assert.equal(a.status, "running");
    assert.equal(b.status, "running");
    await settle(inbox, "c-20261121-02");
    assert.equal(seen.prompts, 1);
  } finally {
    await rmRetry(root);
  }
});

/** A clock stopped at the moment it was made. */
function frozen(): () => number {
  const at = Date.now();
  return () => at;
}

/**
 * Three Antigravity tasks: A runs, B and C are pressed Run while A runs (they queue). The inbox's clock stands still
 * unless a test gives its own: an ask lives `approvalMs` (300 ms here) on that clock, and on a loaded PC more than
 * that passed between the ask and the test's answer, so the ask was already expired.
 */
async function queuedThree(ask = true, now: () => number = frozen(), approvalMs?: number) {
  const ids = ["c-20261122-01", "c-20261122-02", "c-20261122-03"];
  const { root, repo } = await setup(Object.fromEntries(ids.map((id) => [id, TASK(id)])));
  const seen = { prompts: 0 };
  const h = await inboxFor(repo, root, { "apps/a.ts": "export const a = 5;\n" }, seen, now, approvalMs);
  h.settings.dailyCap = 9;
  h.settings.askBeforeNext = { antigravity: ask, local: false };
  await h.inbox.sync();
  await h.inbox.run(ids[0]!, { here: true });
  await h.inbox.queueAdd(ids[1]!, "pc");
  await h.inbox.queueAdd(ids[2]!, "pc");
  await h.inbox.idle();
  return { ...h, ids, root, seen };
}

test("inbox queue: after a finish it stops and asks \"Next in line — Start?\"; nothing starts by itself", async () => {
  const { inbox, notes, ids, root, seen } = await queuedThree();
  try {
    const [a, b, c] = await Promise.all(ids.map((id) => inbox.task(id)));
    assert.equal(a!.status, "done");
    assert.equal(seen.prompts, 1, "only the first task ran");
    assert.equal(b!.status, "waiting");
    assert.deepEqual([b!.runAsk?.next?.done, b!.runAsk?.next?.more], [a!.title, 1]);
    assert.equal(c!.runAsk, undefined, "the third is not asked yet");
    assert.ok(notes.some((n) => n.startsWith("🟢 אנטיגרוויטי פנוי") && n.includes("Next in line:")), "one freed-slot note names the next");
    assert.equal(notes.filter((n) => n.startsWith("✦ Next in line")).length, 0, "no second note for the ask");
    assert.equal(inbox.openAsks().length, 1);
  } finally {
    await rmRetry(root);
  }
});

test("inbox queue: Start runs the asked task (and the next one is asked after it); the answer needs a verified sender", async () => {
  const { inbox, ids, root, seen } = await queuedThree();
  try {
    const ask = (await inbox.task(ids[1]!)).runAsk!;
    assert.equal(await inbox.answerRun(ask.requestId, "allow", ""), undefined, "no sender, nothing starts");
    const started = await inbox.answerRun(ask.requestId, "allow", "hub:dphone");
    assert.equal(started?.status, "running");
    await inbox.idle();
    assert.equal(seen.prompts, 2);
    assert.equal((await inbox.task(ids[1]!)).status, "done");
    const third = await inbox.task(ids[2]!);
    assert.equal(third.status, "waiting");
    assert.equal(third.runAsk?.next?.more, 0);
  } finally {
    await rmRetry(root);
  }
});

test("inbox queue: Skip leaves the task waiting and asks about the one after; Skip on the last asks nothing", async () => {
  const { inbox, ids, root, seen } = await queuedThree();
  try {
    const first = (await inbox.task(ids[1]!)).runAsk!;
    await inbox.answerRun(first.requestId, "deny", "pc"); // a phone's "No" on this ask is a Skip
    const b = await inbox.task(ids[1]!);
    assert.deepEqual([b.status, b.runAsk, /Skipped for now/.test(b.note ?? "")], ["waiting", undefined, true]);
    const second = (await inbox.task(ids[2]!)).runAsk!;
    assert.ok(second, "asks again for the one after");
    await inbox.answerRun(second.requestId, "skip", "pc");
    assert.equal((await inbox.task(ids[2]!)).runAsk, undefined);
    assert.equal(inbox.openAsks().length, 0);
    assert.equal(seen.prompts, 1, "nothing ran");
  } finally {
    await rmRetry(root);
  }
});

test("inbox queue: Clear empties the line, its tasks go back to waiting for Run, and a Run press starts one", async () => {
  const { inbox, ids, root, seen } = await queuedThree();
  try {
    const ask = (await inbox.task(ids[1]!)).runAsk!;
    await inbox.answerRun(ask.requestId, "clear", "pc");
    for (const id of [ids[1]!, ids[2]!]) {
      const t = await inbox.task(id);
      assert.deepEqual([t.status, t.runAsk, /queue was cleared/.test(t.note ?? "")], ["waiting", undefined, true]);
    }
    assert.equal(inbox.openAsks().length, 0);
    assert.equal(seen.prompts, 1);
    assert.equal((await inbox.run(ids[2]!, { here: true })).status, "running");
    await inbox.idle();
  } finally {
    await rmRetry(root);
  }
});

test("inbox queue: an ask nobody answers expires and clears the line (nothing starts later)", async () => {
  const { inbox, ids, root } = await queuedThree(true, Date.now);
  try {
    assert.ok((await inbox.task(ids[1]!)).runAsk);
    await waitFor(async () => inbox.openAsks().length === 0 && /queue was cleared/.test((await inbox.task(ids[2]!)).note ?? ""));
    assert.equal(inbox.openAsks().length, 0);
    assert.match((await inbox.task(ids[2]!)).note ?? "", /queue was cleared/);
  } finally {
    await rmRetry(root);
  }
});

test("inbox queue: the ask's title fits 160 characters, however long the titles are", () => {
  const t = nextInLineTitle("x".repeat(300), "y".repeat(300));
  assert.ok(t.length <= 160);
  assert.match(t, /^Done: x+….*Next in line: y+… — Start\?$/);
  assert.equal(nextInLineTitle("A", "B"), "Done: A. Next in line: B — Start?");
});

test("inbox: a new task's replaces list skips the old ones that have not started, with a note", async () => {
  const old = TASK("c-20261122-10");
  const keep = TASK("c-20261122-11");
  const fresh = `${TASK("c-20261122-12").replace("max_files: 5", "max_files: 5\nreplaces: [c-20261122-10, c-20261122-99, ../x]")}`;
  const { root, repo } = await setup({ "c-20261122-10": old, "c-20261122-11": keep, "c-20261122-12": fresh });
  const { inbox } = await inboxFor(repo, root, {}, { prompts: 0 });
  try {
    await inbox.sync();
    const [o, k, f] = await Promise.all(["c-20261122-10", "c-20261122-11", "c-20261122-12"].map((id) => inbox.task(id)));
    assert.deepEqual([o.status, o.note, o.runAsk], ["skipped", "Replaced by c-20261122-12.", undefined]);
    assert.equal(k.status, "waiting");
    assert.equal(f.status, "waiting");
    assert.deepEqual(f.replaces, ["c-20261122-10", "c-20261122-99"], "only valid ids are kept");
    assert.equal(inbox.openAsks().some((a) => a.title === o.title && a.ask.requestId === o.runAsk?.requestId), false);
  } finally {
    await rmRetry(root);
  }
});

test("inbox run: a research report's personal paths are redacted (~ and <user>) and it is pushed; the same path in code still blocks", async () => {
  const { root, origin, repo } = await setup({ "c-20261122-30": TASK("c-20261122-30", "[docs/research/**]"), "c-20261122-31": TASK("c-20261122-31", "[docs/research/**, apps/**]") });
  const home = join(root, "home", "someone");
  const report = `# Findings\n\nThe log is at ${home}/AppData/kesher.log (also ${home.replace(/\//g, "\\")}\\AppData).\nOn Windows: C:\\Users\\Someone\\Desktop and D:/work/someone/notes.\n`;
  try {
    const a = await inboxFor(repo, root, { "docs/research/r-20261122-30.md": report }, { prompts: 0 });
    await a.inbox.sync();
    await a.inbox.run("c-20261122-30", { here: true });
    const t = await settle(a.inbox, "c-20261122-30");
    assert.equal(t.pushed, true, t.note);
    assert.ok(t.checks?.some((c) => c.name === "report redaction" && c.ok));
    assert.ok(t.checks?.some((c) => c.name === "secrets and privacy" && c.ok));
    const pushed = await sh(origin, "show", `${t.branch}:docs/research/r-20261122-30.md`);
    assert.ok(!pushed.toLowerCase().includes("someone"), pushed);
    assert.match(pushed, /~\/AppData\/kesher\.log/);
    assert.match(pushed, /D:\/work\/<user>\/notes/);

    // A report with an email still blocks; a code file with the home path still blocks (nothing is redacted there).
    const b = await inboxFor(repo, root, { "docs/research/r-20261122-31.md": `${report}Contact: someone@gmail.com\n`, "apps/p.ts": `export const p = "${home}/x";\n` }, { prompts: 0 });
    await b.inbox.sync();
    await b.inbox.run("c-20261122-31", { here: true });
    const u = await settle(b.inbox, "c-20261122-31");
    assert.equal(u.status, "failed");
    assert.equal(u.pushed, false);
    const scan = u.checks?.find((c) => c.name === "secrets and privacy");
    assert.ok(scan && !scan.ok && /email address in docs\/research/.test(scan.note) && /personal path in apps\/p\.ts/.test(scan.note), scan?.note);
  } finally {
    await rmRetry(root);
  }
});

test("inbox run: work outside the allowed paths or with a secret is never committed or pushed", async () => {
  const { root, origin, repo } = await setup({ "c-20261119-04": TASK("c-20261119-04") });
  const seen = { prompts: 0 };
  const { inbox } = await inboxFor(repo, root, { "apps/a.ts": "export const a = 4;\n", ".github/workflows/x.yml": "on: push\n", "apps/k.ts": `export const k = "sk-ant-${"x".repeat(30)}";\n` }, seen);
  try {
    await inbox.sync();
    await inbox.run("c-20261119-04", { here: true });
    const t = await settle(inbox, "c-20261119-04");
    assert.equal(t.status, "failed");
    assert.equal(t.pushed, false);
    assert.match(t.note ?? "", /Not committed or pushed/);
    assert.ok(t.checks?.some((c) => c.name === "paths" && !c.ok));
    assert.ok(t.checks?.some((c) => c.name === "secrets and privacy" && !c.ok && !c.note.includes("sk-ant")));
    assert.doesNotMatch(await sh(origin, "branch", "--list"), /agy\//);
    assert.equal((await inbox.state(true)).lastError, undefined);
    assert.match(await sh(origin, "show", "kesher-inbox:results/c-20261119-04.md"), /status: failed/);
  } finally {
    await rmRetry(root);
  }
});

/** The agent's own commit of a file, then its own commit that takes the file out again. */
async function commitThenRemove(cwd: string, path: string, text: string, message = "add") {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), text);
  await sh(cwd, "add", "--", path);
  await sh(cwd, "commit", "-q", "-m", message);
  await sh(cwd, "rm", "-q", "--", path);
  await sh(cwd, "commit", "-q", "-m", "remove");
}

test("inbox run: every commit of the run is held to the secrets scan and the path rules, not only the net diff", async () => {
  const cases: Array<[string, string, string, string, RegExp]> = [
    ["apps/k.ts", `export const k = "sk-ant-${"x".repeat(30)}";\n`, "add", "secrets and privacy", /API key in apps\/k\.ts/],
    [".github/workflows/x.yml", "on: push\n", "add", "paths", /outside the allowed paths: \.github\/workflows\/x\.yml/],
    ["apps/b.ts", "export const b = 1;\n", "write to someone@gmail.com", "secrets and privacy", /email address in commit message/],
  ];
  for (const [path, text, message, name, note] of cases) {
    const { root, origin, repo } = await setup({ "c-20261119-31": TASK("c-20261119-31") });
    const seen = { prompts: 0, before: (cwd: string) => commitThenRemove(cwd, path, text, message) };
    const { inbox } = await inboxFor(repo, root, { "apps/a.ts": "export const a = 4;\n" }, seen);
    try {
      await inbox.sync();
      await inbox.run("c-20261119-31", { here: true });
      const t = await settle(inbox, "c-20261119-31");
      assert.ok(t.status !== "done" && t.status !== "partial", t.note);
      assert.equal(t.pushed, false);
      assert.match(t.note ?? "", /Not committed or pushed/);
      assert.match(t.checks?.find((c) => c.name === name && !c.ok)?.note ?? "", note);
      assert.doesNotMatch(await sh(origin, "branch", "--list"), /agy\//);
    } finally {
      await rmRetry(root);
    }
  }
});

test("inbox run: a branch sent back for another run is not pushed when a new commit on it fails the scan", async () => {
  const { root, origin, repo } = await setup({ "c-20261119-32": TASK("c-20261119-32") });
  const { inbox } = await inboxFor(repo, root, { "apps/a.ts": "export const a = 4;\n" }, { prompts: 0 });
  try {
    await inbox.sync();
    await inbox.run("c-20261119-32", { here: true });
    const t = await settle(inbox, "c-20261119-32");
    assert.equal(t.pushed, true, t.note);
    const wt = join(root, "later");
    await sh(repo, "worktree", "add", "-q", wt, t.branch);
    await commitThenRemove(wt, "apps/k.ts", `export const k = "sk-ant-${"x".repeat(30)}";\n`);
    await sh(repo, "worktree", "remove", "--force", wt);
    await inbox.ciFix("c-20261119-32", "the build failed");
    await inbox.idle();
    assert.doesNotMatch(await sh(origin, "branch", "--list"), /-partial/);
  } finally {
    await rmRetry(root);
  }
});

test("inbox: a declined task file, the daily cap, and the quota", async () => {
  const { root, repo } = await setup({ "c-20261119-05": "not a task", "c-20261119-06": TASK("c-20261119-06") });
  const { inbox, settings } = await inboxFor(repo, root, {}, { prompts: 0 });
  try {
    await inbox.sync();
    assert.equal((await inbox.task("c-20261119-05")).status, "declined");
    // A task from the hub for Antigravity is prepared and waits for the user's Run, like any other.
    await inbox.fromHub({ taskId: "T-77", title: "From the phone", spec: "Fix the gap" }, "t9");
    const hub = await inbox.task("h-t-77");
    assert.deepEqual([hub.status, hub.runBy, hub.from, hub.boardId, !!hub.runAsk], ["waiting", "antigravity", "hub", "t9", true]);
    // A task another device wrote to Google Drive (tasks-sync.ts): queued once, "claude" runs as Opus.
    assert.equal(await inbox.fromDrive({ id: "g-0123456789abcdef", title: "From Drive", goal: "Add a test", executor: "claude" }), true);
    assert.equal(await inbox.fromDrive({ id: "g-0123456789abcdef", title: "Again", goal: "x", executor: "local" }), false);
    assert.equal(await inbox.fromDrive({ id: "Bad id", title: "x", goal: "x", executor: "local" }), false);
    const drive = await inbox.task("g-0123456789abcdef");
    assert.deepEqual([drive.runBy, drive.from, drive.title], ["opus", "device", "From Drive"]);
    // Security scan 167: a Drive task is never taken by a runner by itself; local and auto go to Antigravity's Run ask.
    for (const [id, executor] of [["g-1111111111aaaaaa", "local"], ["g-2222222222bbbbbb", "auto"]] as const) {
      assert.equal(await inbox.fromDrive({ id, title: "Device task", goal: "Do it", executor }), true);
      const d = await inbox.task(id);
      assert.deepEqual([d.runBy, d.from, d.status, !!d.runAsk], ["antigravity", "device", "waiting", true]);
    }
    settings.dailyCap = 0;
    await assert.rejects(inbox.run("c-20261119-06", { here: true }), /limit of 0/);
    assert.ok(isQuotaError("RESOURCE_EXHAUSTED: quota exceeded, retry in 1h35m"));
    assert.equal(quotaUntil("quota exceeded, retry in 1h35m", 0).until, 95 * 60_000);
    assert.equal(quotaUntil("quota", 0).estimated, true);
  } finally {
    await rmRetry(root);
  }
});

test("inbox: Who does it — a task goes back in the queue for the new executor, or moves out to a chat", async () => {
  const { root, repo } = await setup({ "c-20261120-01": TASK("c-20261120-01") });
  const { inbox } = await inboxFor(repo, root, {}, { prompts: 0 });
  try {
    await inbox.fromHub({ taskId: "T-88", title: "From the phone", spec: "Fix the gap" }, "t9");
    let t = await inbox.reassign("h-t-88", "local");
    assert.deepEqual([t.runBy, t.status, !!t.runAsk], ["local", "queued", false]);
    t = await inbox.reassign("h-t-88", "antigravity");
    assert.deepEqual([t.runBy, t.status, !!t.runAsk], ["antigravity", "waiting", true], "Antigravity asks for Run again");
    assert.equal(await inbox.handToChat("h-t-88", "a build agent", async () => "Fix"), "Fix");
    t = await inbox.task("h-t-88");
    assert.equal(t.status, "skipped");
    assert.match(t.note ?? "", /^Moved: to a build agent/);
  } finally {
    await rmRetry(root);
  }
});

test("0b approval cards: a step waiting at a Needs-approval gate is listed for the phone until it ends; a restart drops it", async () => {
  const root = mkdtempSync(join(tmpdir(), "kesher-inbox-"));
  let clock = Date.now();
  const make = () => new TaskInbox({ settings: () => ({ dailyCap: 2 }), file: join(root, "inbox.json"), git, run: git, startAgent: () => Promise.reject(new Error("no")), notify: () => undefined, busy: async () => ({ free: true, reasons: [] }), now: () => clock, approvalMs: 1000 });
  const inbox = make();
  try {
    assert.deepEqual(inbox.openSteps(), [], "not loaded: nothing");
    await inbox.fromHub({ taskId: "T-90", title: "Fix the tests", spec: "Make them pass" }, "t9");
    const saved = (inbox as unknown as { saved: { tasks: InboxTaskView[] } }).saved;
    const t = saved.tasks.find((x) => x.id === "h-t-90")!;
    assert.deepEqual(inbox.openSteps(), [], "a waiting task has no step to approve");
    t.status = "needs-approval";
    t.pending = { requestId: "h-t-90-1", what: "pnpm test", where: t.branch, rule: "a command the policy is unsure about", until: clock + 1000, editable: true };
    assert.deepEqual(inbox.openSteps().map((s) => [s.id, s.title, s.pending.requestId, s.pending.editable]), [["h-t-90", "Fix the tests", "h-t-90-1", true]]);
    clock += 2000;
    assert.deepEqual(inbox.openSteps(), [], "an ended ask is not shown");
    clock -= 2000;
    await (inbox as unknown as { save: () => Promise<void> }).save();
    const again = make();
    await again.state(true);
    assert.deepEqual(again.openSteps(), [], "after a restart the step no longer waits, so the phone never answers it");
  } finally {
    await rmRetry(root);
  }
});

test("inbox: a chat agent's message ask — one answer, one message, counted against the same daily limit", async () => {
  const root = mkdtempSync(join(tmpdir(), "kesher-inbox-"));
  let clock = Date.now();
  const notes: string[] = [];
  const settings = { dailyCap: 2 };
  const inbox = new TaskInbox({ settings: () => settings, file: join(root, "inbox.json"), git, run: git, startAgent: () => Promise.reject(new Error("no")), notify: (t) => void notes.push(t), busy: async () => ({ free: true, reasons: [] }), now: () => clock, approvalMs: 1000 });
  try {
    const a = inbox.askMessage({ title: "@antigravity: fix", text: "fix the gap", where: "KesherAI" });
    assert.equal(a.ask.left, 2);
    assert.ok(notes.some((n) => /Run this in Antigravity\?/.test(n)), "the phone is told");
    assert.equal(inbox.openAsks().length, 1, "and the hub sends it");
    assert.equal(await inbox.answerMessage(a.ask.requestId, "allow", ""), false, "no verified sender");
    assert.equal(await inbox.answerMessage(a.ask.requestId, "allow", "phone-1"), true);
    assert.equal(await a.answer, "allow");
    assert.equal(await inbox.answerMessage(a.ask.requestId, "allow", "phone-1"), false, "used up");
    assert.equal((await inbox.state(true)).today.used, 1);
    const b = inbox.askMessage({ title: "t", text: "x", where: "p" });
    assert.equal(await inbox.answerMessage(b.ask.requestId, "deny", "pc"), true);
    assert.equal(await b.answer, "deny");
    assert.equal((await inbox.state(true)).today.used, 1, "Not now costs nothing");
    const c = inbox.askMessage({ title: "t", text: "x", where: "p" });
    clock += 2000;
    assert.equal(await inbox.answerMessage(c.ask.requestId, "allow", "pc"), false, "expired");
    assert.equal(await c.answer, "timeout");
    const d = inbox.askMessage({ title: "t", text: "x", where: "p" });
    await inbox.answerMessage(d.ask.requestId, "allow", "pc");
    assert.throws(() => inbox.askMessage({ title: "t", text: "x", where: "p" }), /limit of 2/);
    assert.equal(inbox.openAsks().length, 0);
  } finally {
    await rmRetry(root);
  }
});

test("inbox: a pushed screen change opens one design task per screen a day; main's commits too", async () => {
  const { root, repo } = await setup({ "c-20261203-01": TASK("c-20261203-01") });
  let clock = Date.now();
  const { inbox, notes } = await inboxFor(repo, root, { "apps/web/src/pages/Day.tsx": "export const Day = () => null;\n", "apps/web/src/day-view.ts": "export const x = 1;\n" }, { prompts: 0 }, () => clock);
  try {
    await inbox.sync();
    await inbox.run("c-20261203-01", { here: true });
    const t = await settle(inbox, "c-20261203-01");
    assert.equal(t.status, "done", t.note);
    let designs = (await inbox.state(true)).tasks.filter((x) => x.kind === "design");
    assert.deepEqual(designs.map((d) => d.title), ["עיצוב: Day"], "one task for the screen; the logic file opens none");
    const d = designs[0]!;
    assert.equal(d.runBy, "ghostcli", "GhostCLI by default, never Claude");
    assert.equal(d.onlyThis, true, "a quota failover never moves it");
    assert.deepEqual(d.allowedPaths, ["tools/design/scenarios/**"]);
    assert.match(d.goal, /Design the screen "Day"/);
    assert.match(d.goal, /inbox task c-20261203-01, branch agy\/c-20261203-01/);
    assert.match(d.goal, /apps\/web\/src\/pages\/Day\.tsx/);
    assert.ok(notes.some((n) => /A design task opened/.test(n)));
    // Commits that reach main later: the same screen today opens nothing, a new screen opens its task, the inbox task's
    // own commit (merged) is skipped, and a server-only change opens nothing.
    const claude = join(root, "claude-main");
    await sh(root, "clone", "--quiet", "-b", "main", join(root, "origin.git"), claude);
    const commit = async (files: Record<string, string>, msg: string) => {
      for (const [p, text] of Object.entries(files)) {
        mkdirSync(dirname(join(claude, p)), { recursive: true });
        writeFileSync(join(claude, p), text);
      }
      await sh(claude, "add", "-A");
      await sh(claude, "commit", "-q", "-m", msg);
    };
    await commit({ "apps/web/src/pages/Day.tsx": "export const Day = () => 1;\n", "apps/web/src/Week.tsx": "export const W = 1;\n" }, "Day and week screens");
    await commit({ "apps/web/src/Month.tsx": "export const M = 1;\n" }, "Inbox c-20261203-01: Clear all downloads");
    await commit({ "packages/core/src/x.ts": "export const y = 1;\n" }, "server only");
    await sh(claude, "push", "-q", "origin", "main");
    clock += 16 * 60_000;
    await inbox.sync();
    designs = (await inbox.state(true)).tasks.filter((x) => x.kind === "design");
    assert.deepEqual(designs.map((x) => x.title).sort(), ["עיצוב: Day", "עיצוב: Week"]);
    assert.match(designs.find((x) => x.title === "עיצוב: Week")!.goal, /branch main, commit [0-9a-f]{7}\): Day and week screens/);
  } finally {
    await rmRetry(root);
  }
});

test("inbox: Claude's work list is read from origin/main through git, and missing is undefined", async () => {
  const { root, repo } = await setup({ "c-20261120-09": TASK("c-20261120-09") });
  const { inbox } = await inboxFor(repo, root, {}, { prompts: 0 });
  try {
    assert.equal(await inbox.workList(), undefined, "no docs/WORK_LIST.md on main yet");
    // Claude pushes the list to main from another clone; the PC's checkout never changes.
    const claude = join(root, "claude-main");
    await sh(root, "clone", "--quiet", "-b", "main", join(root, "origin.git"), claude);
    mkdirSync(join(claude, "docs"), { recursive: true });
    writeFileSync(join(claude, "docs", "WORK_LIST.md"), "## Now\n- ⬜ Next thing.\n");
    await sh(claude, "add", "-A");
    await sh(claude, "commit", "-q", "-m", "work list");
    await sh(claude, "push", "-q", "origin", "main");
    assert.equal(await inbox.workList(), "## Now\n- ⬜ Next thing.\n");
    assert.equal(existsSync(join(repo, "docs", "WORK_LIST.md")), false);
    // The real list is 740 KB: over the old 512 KB limit it read as "no list" (10.12 to 24.12).
    const big = `## Now\n${"- ⬜ A line of the list.\n".repeat(30_000)}`;
    writeFileSync(join(claude, "docs", "WORK_LIST.md"), big);
    await sh(claude, "commit", "-q", "-am", "a long list");
    await sh(claude, "push", "-q", "origin", "main");
    const again = await inboxFor(repo, root, {}, { prompts: 0 });
    assert.equal((await again.inbox.workList())?.length, big.length);
  } finally {
    await rmRetry(root);
  }
});

test("inbox: git missing (Windows without Git) shows as such, not as \"no inbox branch yet\"", async () => {
  const root = mkdtempSync(join(tmpdir(), "kesher-inbox-"));
  const repo = join(root, "repo");
  mkdirSync(join(repo, ".git"), { recursive: true });
  // What the runner answers when git cannot be started (server/build-inbox.ts, inbox-spawn.ts startErrorText).
  const noGit: RunCmd = async () => ({ code: -1, out: INBOX_GIT_MISSING });
  const inbox = new TaskInbox({ settings: () => ({ enabled: true, repo, branch: "kesher-inbox" }), file: join(root, "inbox.json"), git: noGit, run: noGit, startAgent: () => Promise.reject(new Error("no")), notify: () => undefined, busy: async () => ({ free: true, reasons: [] }) });
  try {
    await inbox.sync();
    const s = await inbox.state(true);
    assert.equal(s.lastError, INBOX_GIT_MISSING);
    assert.deepEqual(s.tasks, []);
    assert.equal(await inbox.workList(), undefined);
  } finally {
    await rmRetry(root);
  }
});

test("inbox: credit, upgrade and billing offers count as a quota stop (never paid)", () => {
  for (const m of ["You have run out of AI credits", "Buy more credits to continue", "Please upgrade your plan", "Billing is required", "429 RESOURCE_EXHAUSTED"]) assert.ok(isQuotaError(m), m);
  assert.ok(!isQuotaError("The agent crashed: ENOENT"));
});

const RESEARCH_TASK = (id: string) => `---
id: ${id}
title: How do others sync notes
kind: research
risk: low
---

## Goal
How do Obsidian and Notion sync notes?
`;

test("inbox: free-Gemini research runs by itself, one at a time, and waits with a note while no Gemini connection exists", async () => {
  const { root, repo } = await setup({ "r-20261121-01": RESEARCH_TASK("r-20261121-01") });
  const notes: string[] = [];
  let ready = false;
  const asked: string[] = [];
  const inbox = new TaskInbox({
    settings: () => ({ enabled: true, repo, branch: "kesher-inbox" }),
    file: join(root, "inbox.json"),
    git,
    run: async () => ({ code: 1, out: "not in tests" }),
    startAgent: () => Promise.reject(new Error("Antigravity must not start for a Gemini task")),
    notify: (t, b) => void notes.push(`${t} ${b}`),
    busy: async () => ({ free: true, reasons: [] }),
    research: { ready: () => ready, run: async (q) => (asked.push(q), "# Sync\n\nText [1]\n\n## Sources\n\n1. [A](https://a.example/x)") },
  });
  try {
    await inbox.sync();
    await inbox.idle();
    let t = await inbox.task("r-20261121-01");
    assert.deepEqual([t.runBy, t.kind, t.status, t.allowedPaths], ["gemini", "research", "waiting", ["docs/research/r-20261121-01.md"]]);
    assert.match(t.note ?? "", /Waiting for a Gemini connection/);
    assert.equal(asked.length, 0);
    await assert.rejects(inbox.run("r-20261121-01", { here: true }), /runs by itself/);
    ready = true;
    await inbox.pumpGemini();
    t = await inbox.task("r-20261121-01");
    assert.deepEqual([t.status, t.note, t.researchReport?.startsWith("# Sync")], ["done", undefined, true]);
    // The page's state leaves the report's text out (scan 2026-11-27: every poll carried every report).
    assert.equal((await inbox.state(false)).tasks.find((x) => x.id === "r-20261121-01")?.researchReport, undefined);
    assert.match(asked[0]!, /How do others sync notes\n\nHow do Obsidian/);
    assert.match(await sh(repo, "show", "origin/kesher-inbox:results/r-20261121-01.md").catch(async () => (await sh(repo, "fetch", "-q", "origin", "kesher-inbox"), sh(repo, "show", "FETCH_HEAD:results/r-20261121-01.md"))), /status: done[\s\S]*## Research report\n# Sync/);
  } finally {
    await rmRetry(root);
  }
});

test("inbox: a Gemini limit or billing error defers the task to the reset; one automatic retry, never a loop", async () => {
  const { root, repo } = await setup({ "r-20261121-02": RESEARCH_TASK("r-20261121-02") });
  let now = 1_000_000;
  let calls = 0;
  let fail: string | undefined = "429 RESOURCE_EXHAUSTED: quota exceeded, retry in 30m";
  const inbox = new TaskInbox({
    settings: () => ({ enabled: true, repo, branch: "kesher-inbox" }),
    file: join(root, "inbox.json"),
    git,
    run: async () => ({ code: 1, out: "not in tests" }),
    startAgent: () => Promise.reject(new Error("no")),
    notify: () => undefined,
    busy: async () => ({ free: true, reasons: [] }),
    now: () => now,
    research: { ready: () => true, run: async () => (calls++, fail ? Promise.reject(new Error(fail)) : "# R\n\nok") },
  });
  try {
    await inbox.sync();
    await inbox.idle();
    let t = await inbox.task("r-20261121-02");
    assert.deepEqual([t.status, calls, t.retryAt], ["deferred-quota", 1, 1_000_000 + 30 * 60_000]);
    // Before the reset nothing runs, however often it is pumped.
    for (let i = 0; i < 3; i++) await inbox.pumpGemini();
    assert.equal(calls, 1);
    // After the reset: the one automatic retry; a second limit error ends it deferred, with no further retry.
    now += 31 * 60_000;
    fail = "Please upgrade your plan or buy credits";
    await inbox.pumpGemini();
    t = await inbox.task("r-20261121-02");
    assert.deepEqual([t.status, calls, t.autoRetried, t.retryAt], ["deferred-quota", 2, true, undefined]);
    now += 3 * 60 * 60_000;
    await inbox.pumpGemini();
    assert.equal(calls, 2, "no loop: a second stop waits for the user");
  } finally {
    await rmRetry(root);
  }
});

test("inbox: a research whose web search found nothing waits and tries again with a longer wait each time (30, 60, 120 minutes), then fails (not a quota stop, no GhostCLI move)", async () => {
  const { root, repo } = await setup({ "r-20261127-01": RESEARCH_TASK("r-20261127-01") });
  let now = 1_000_000;
  let calls = 0;
  const fail = "Web search returned nothing (duckduckgo: Search answered 429 (a bot check or rate limit).); no report written";
  const inbox = new TaskInbox({
    settings: () => ({ enabled: true, repo, branch: "kesher-inbox" }),
    file: join(root, "inbox.json"),
    git,
    run: async () => ({ code: 1, out: "not in tests" }),
    startAgent: () => Promise.reject(new Error("no")),
    notify: () => undefined,
    busy: async () => ({ free: true, reasons: [] }),
    now: () => now,
    research: { ready: () => true, run: async () => (calls++, Promise.reject(new Error(fail))) },
  });
  try {
    await inbox.sync();
    await inbox.idle();
    let t = await inbox.task("r-20261127-01");
    assert.deepEqual([t.status, t.runBy, calls, t.searchRetry, t.retryAt, t.autoRetried, t.searchTries], ["deferred-quota", "gemini", 1, "waiting", 1_000_000 + SEARCH_RETRY_MS, undefined, 1]);
    assert.match(t.note ?? "", /duckduckgo: Search answered 429[\s\S]*not the model's failure/);
    await inbox.pumpGemini();
    assert.equal(calls, 1, "nothing before the cooldown ends");
    for (const n of [2, 3]) {
      now += SEARCH_RETRY_MS * 2 ** (n - 2) + 1;
      await inbox.pumpGemini();
      t = await inbox.task("r-20261127-01");
      assert.deepEqual([t.status, calls, t.searchTries, t.retryAt], ["deferred-quota", n, n, now + SEARCH_RETRY_MS * 2 ** (n - 1)]);
    }
    now += 4 * SEARCH_RETRY_MS + 1;
    await inbox.pumpGemini();
    t = await inbox.task("r-20261127-01");
    assert.deepEqual([t.status, calls], ["failed", 4]);
    assert.match(t.note ?? "", /^The research failed: Web search returned nothing \(duckduckgo/);
    now += 3 * 60 * 60_000;
    await inbox.pumpGemini();
    assert.equal(calls, 4, "the tries are used: no further retry");
  } finally {
    await rmRetry(root);
  }
});

test("inbox: a blocked web search never moves the research to Antigravity by itself (r-20261220-65); the task waits and says why", async () => {
  const { root, repo } = await setup({ "r-20261128-05": RESEARCH_TASK("r-20261128-05").replace("kind: research", "executor: gemini\nkind: research"), "r-20261128-06": RESEARCH_TASK("r-20261128-06").replace("kind: research", "executor: gemini\nonly_this: true\nkind: research") });
  const now = 1_000_000;
  const fail = "Web search returned nothing (duckduckgo: Search answered 202 (a bot check).); no report written";
  const notes: string[] = [];
  const inbox = new TaskInbox({
    settings: () => ({ enabled: true, repo, branch: "kesher-inbox", failover: { askFirst: false } }),
    file: join(root, "inbox.json"),
    git,
    run: async () => ({ code: 1, out: "not in tests" }),
    startAgent: () => Promise.reject(new Error("no")),
    notify: (t, b) => void notes.push(`${t} ${b}`),
    busy: async () => ({ free: true, reasons: [] }),
    now: () => now,
    agQuota: async () => ({ at: now, models: [{ name: "Gemini 3 Pro", left: 0.9 }] }),
    research: { ready: () => true, run: async () => Promise.reject(new Error(fail)) },
  });
  try {
    await inbox.loopTick();
    await inbox.sync();
    await inbox.idle();
    await inbox.loopTick();
    const waits = await inbox.task("r-20261128-05");
    assert.notEqual(waits.runBy, "antigravity", "Antigravity needs the owner's OK per run: nothing moves there by itself");
    assert.equal(waits.movedFrom, undefined);
    assert.equal(notes.filter((n) => n.includes("moved to")).length, 0);
    const kept = await inbox.task("r-20261128-06");
    assert.deepEqual([kept.runBy, kept.status, kept.onlyThis, kept.movedFrom], ["gemini", "deferred-quota", true, undefined]);
    const off = await inbox.setOnlyThis("r-20261128-06", false);
    assert.equal(off.onlyThis, undefined);
    await inbox.loopTick();
    assert.notEqual((await inbox.task("r-20261128-06")).runBy, "antigravity");
  } finally {
    await rmRetry(root);
  }
});

test("inbox: a task gets a category from its words, a hand-set one wins and is saved", async () => {
  const { root, repo } = await setup({ "r-20261201-01": RESEARCH_TASK("r-20261201-01") });
  const mk = () => new TaskInbox({
    settings: () => ({ enabled: true, repo, branch: "kesher-inbox" }),
    file: join(root, "inbox.json"),
    git,
    run: async () => ({ code: 1, out: "not in tests" }),
    startAgent: () => Promise.reject(new Error("no")),
    notify: () => undefined,
    busy: async () => ({ free: true, reasons: [] }),
  });
  try {
    const inbox = mk();
    await inbox.sync();
    const t = await inbox.task("r-20261201-01");
    assert.ok(t.category, "classified when it came in");
    assert.equal(t.categoryManual, undefined);
    const set = await inbox.setCategory("r-20261201-01", "0b");
    assert.deepEqual([set.category, set.categoryManual], ["0b", true]);
    await assert.rejects(inbox.setCategory("r-20261201-01", "nope"), /Unknown category/);
    // Saved: a new instance reading the file still has it.
    const again = mk();
    await again.sync();
    assert.equal((await again.task("r-20261201-01")).category, "0b");
    const auto = await again.setCategory("r-20261201-01", "");
    assert.equal(auto.categoryManual, undefined);
    // The task chat's "to the top" and its Undo of a skip.
    assert.equal((await again.setPriority("r-20261201-01", "high")).priority, "high");
    assert.equal((await again.setPriority("r-20261201-01", "normal")).priority, undefined);
    await assert.rejects(again.unskip("r-20261201-01"), /not skipped/);
    await again.skip("r-20261201-01");
    assert.equal((await again.unskip("r-20261201-01")).status, "waiting");
  } finally {
    await rmRetry(root);
  }
});

test("inbox: research that failed on an empty search before this update goes back once, by itself", () => {
  const base = { title: "x", status: "failed", runBy: "gemini", endedAt: 5 } as unknown as InboxTaskView;
  const tasks = [
    { ...base, id: "a", note: "The research failed: Web search returned nothing; no report written" },
    { ...base, id: "b", note: "The research failed: The model wrote no report." },
    { ...base, id: "c", note: "The research failed: Web search returned nothing; no report written", searchRetry: "used" as const },
    { ...base, id: "d", runBy: "antigravity" as const, note: "Web search returned nothing" },
  ];
  assert.deepEqual(requeueSearchFailures(tasks, 99), ["a"]);
  assert.deepEqual([tasks[0]!.status, tasks[0]!.retryAt, tasks[0]!.searchRetry, tasks[0]!.endedAt], ["deferred-quota", 99, "waiting", undefined]);
  assert.equal(searchRetryDue("Web search returned nothing (bing: x); no report written", undefined), true);
  assert.equal(searchRetryDue("429 RESOURCE_EXHAUSTED", undefined), false);
});

test("inbox: a start that failed on a left-over branch goes back in line once, by itself", () => {
  const err = "Preparing worktree (new branch 'agy/c-1') fatal: a branch named 'agy/c-1' already exists";
  const base = { title: "x", runBy: "antigravity", endedAt: 5 } as unknown as InboxTaskView;
  const tasks = [
    { ...base, id: "a", status: "waiting" as const, note: `Not started from the queue: ${err}` },
    { ...base, id: "b", status: "failed" as const, runBy: "opencode" as const, note: `Could not make the work folder: ${err}` },
    { ...base, id: "c", status: "waiting" as const, note: err, branchRetried: true },
    { ...base, id: "d", status: "done" as const, note: err },
    { ...base, id: "e", status: "failed" as const, note: "The agent changed no files." },
  ];
  assert.deepEqual(requeueBranchFailures(tasks), ["a", "b"]);
  assert.deepEqual([tasks[1]!.status, tasks[1]!.branchRetried, tasks[1]!.endedAt], ["waiting", true, undefined]);
  assert.deepEqual(requeueBranchFailures(tasks), [], "only once");
});

test("inbox: Gemini busy (503 overloaded) waits 15 minutes and tries once more, then succeeds", async () => {
  const { root, repo } = await setup({ "r-20261121-03": RESEARCH_TASK("r-20261121-03") });
  let now = 1_000_000;
  let calls = 0;
  let fail: string | undefined = "POST …/chat/completions → 503 Service Unavailable: The model is overloaded. Please try again later.";
  const inbox = new TaskInbox({
    settings: () => ({ enabled: true, repo, branch: "kesher-inbox" }),
    file: join(root, "inbox.json"),
    git,
    run: async () => ({ code: 1, out: "not in tests" }),
    startAgent: () => Promise.reject(new Error("no")),
    notify: () => undefined,
    busy: async () => ({ free: true, reasons: [] }),
    now: () => now,
    research: { ready: () => true, run: async () => (calls++, fail ? Promise.reject(new Error(fail)) : "# R\n\nok") },
  });
  try {
    await inbox.sync();
    await inbox.idle();
    let t = await inbox.task("r-20261121-03");
    assert.deepEqual([t.status, calls, t.retryAt], ["deferred-quota", 1, 1_000_000 + 15 * 60_000]);
    now += 16 * 60_000;
    fail = undefined;
    await inbox.pumpGemini();
    t = await inbox.task("r-20261121-03");
    assert.deepEqual([t.status, calls], ["done", 2]);
  } finally {
    await rmRetry(root);
  }
});

// The ask lives 300 ms in most tests here (approvalMs) and openAsks() drops expired asks. The Windows CI runner spawns
// git slowly and synchronously (spawnSync blocks the event loop), so with the 300 ms default the ask expired before the
// poll below looked (0.6.506 added one more git fetch per sync). The test therefore uses a longer ask life (4 s).
test("inbox queue: even with the ask setting off, Antigravity's next queued task never starts without a Start answer", async () => {
  const { inbox, notes, ids, root, seen } = await queuedThree(false, undefined, 4_000);
  try {
    await inbox.idle();
    await inbox.pump();
    await inbox.sync();
    await inbox.idle();
    assert.equal(seen.prompts, 1, "only the tapped first run ran");
    assert.equal((await inbox.task(ids[1]!)).status, "waiting");
    assert.equal((await inbox.task(ids[2]!)).status, "waiting");
    // The ask is made after the run's end settles; slower machines (Windows CI) need a moment.
    for (let i = 0; i < 200 && inbox.openAsks().length === 0; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(inbox.openAsks().length, 1, "one ask at a time, for the first in line");
    assert.equal((await inbox.task(ids[1]!)).runAsk?.next?.done !== undefined, true, "the ask is for the first in line");
    assert.equal(notes.filter((n) => n.startsWith("🟢 אנטיגרוויטי:") && n.includes("התחילה")).length, 0, "no \"started\" note");
  } finally {
    await rmRetry(root);
  }
});

test("inbox queue: a slow machine (a sync that takes longer than the ask's life) loses a short ask, a long ask survives (the Windows CI failure)", async () => {
  for (const [approvalMs, want] of [[300, 0], [4_000, 1]] as const) {
    let skew = 0; // the clock jumps as a slow synchronous git spawn would make it
    const { inbox, root } = await queuedThree(false, () => Date.now() + skew, approvalMs);
    try {
      await inbox.idle();
      skew += 1000;
      assert.equal(inbox.openAsks().length, want, `approvalMs ${approvalMs}`);
    } finally {
      await rmRetry(root);
    }
  }
});

test("inbox queue: a heavy job holds the next queued task back until it is over", async () => {
  heavyNow = "Unreal build";
  const { inbox, ids, root, seen } = await queuedThree(false, undefined, 4_000);
  try {
    assert.equal(seen.prompts, 1, "the next one waits for the heavy job");
    const b = await inbox.task(ids[1]!);
    assert.equal(b.status, "waiting");
    assert.match(b.note ?? "", /waiting for Unreal build/);
    heavyNow = undefined;
    await inbox.pump();
    await inbox.idle();
    await inbox.idle();
    assert.equal(seen.prompts, 1, "when the job is over the next one is asked about, not started");
    for (let i = 0; i < 200 && inbox.openAsks().length === 0; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(inbox.openAsks().length, 1);
  } finally {
    heavyNow = undefined;
    await rmRetry(root);
  }
});

test("inbox run: Run while another task runs is refused (409) with the PC's words, and Add to queue is the way", async () => {
  const ids = ["c-20261122-11", "c-20261122-12"];
  const { root, repo } = await setup(Object.fromEntries(ids.map((id) => [id, TASK(id)])));
  const seen = { prompts: 0 };
  const h = await inboxFor(repo, root, { "apps/a.ts": "export const a = 5;\n" }, seen);
  h.settings.dailyCap = 9;
  try {
    await h.inbox.sync();
    await h.inbox.run(ids[0]!, { here: true });
    await assert.rejects(h.inbox.run(ids[1]!, { here: true }), (e: Error & { code?: number }) => e.code === 409 && e.message === "משימה רצה, אין להריץ עד שתסתיים");
    await assert.rejects(h.inbox.queueAdd(ids[1]!, ""), (e: Error & { code?: number }) => e.code === 403, "a tap without a verified sender queues nothing");
    const q = await h.inbox.queueAdd(ids[1]!, "pc");
    assert.equal(q.queued, 1);
    assert.deepEqual(h.inbox.queues().antigravity, [ids[1]]);
    await h.inbox.queueRemove(ids[1]!);
    assert.deepEqual(h.inbox.queues().antigravity, []);
    await h.inbox.idle();
  } finally {
    await rmRetry(root);
  }
});

test("inbox queue: an Antigravity task that ends with another one waiting gets a fresh Next-in-line ask and one note", async () => {
  const ids = ["c-20261122-21", "c-20261122-22"];
  const { root, repo } = await setup(Object.fromEntries(ids.map((id) => [id, TASK(id)])));
  const seen = { prompts: 0 };
  const h = await inboxFor(repo, root, { "apps/a.ts": "export const a = 5;\n" }, seen);
  h.settings.dailyCap = 9;
  try {
    await h.inbox.sync();
    await h.inbox.run(ids[0]!, { here: true });
    await h.inbox.idle();
    const b = await h.inbox.task(ids[1]!);
    assert.ok(b.runAsk?.next, "the waiting task is asked, so the phone shows Run");
    assert.equal(h.notes.filter((n) => n.startsWith("🟢 אנטיגרוויטי פנוי")).length, 1, "one note per freed slot");
    assert.equal(h.notes.filter((n) => /^[✓✕◐⏸] c-2026/.test(n)).length, 0, "the plain end note is replaced");
  } finally {
    await rmRetry(root);
  }
});

test("inbox queue: the next queued task is the oldest created, not the first tapped", async () => {
  const ids = ["c-20261122-31", "c-20261122-32", "c-20261122-33"];
  const { root, repo } = await setup(Object.fromEntries(ids.map((id) => [id, TASK(id)])));
  const seen = { prompts: 0 };
  const h = await inboxFor(repo, root, { "apps/a.ts": "export const a = 5;\n" }, seen);
  h.settings.dailyCap = 9;
  h.settings.askBeforeNext = { antigravity: false, local: false };
  try {
    await h.inbox.sync();
    await h.inbox.run(ids[0]!, { here: true });
    // The newest is tapped first, the older second: the older still goes first.
    await h.inbox.queueAdd(ids[2]!, "pc");
    const q = await h.inbox.queueAdd(ids[1]!, "pc");
    assert.equal(q.queued, 1, "the older task is next in line");
    assert.equal(h.inbox.queues().antigravity.length, 2);
    assert.equal((await h.inbox.list()).find((t) => t.id === ids[2])?.queued, 2);
    for (let i = 0; i < 4; i++) await h.inbox.idle();
    const [b, c] = await Promise.all([h.inbox.task(ids[1]!), h.inbox.task(ids[2]!)]);
    assert.ok((b.startedAt ?? 0) <= (c.startedAt ?? 0), "oldest started first");
  } finally {
    await rmRetry(root);
  }
});

test("standing task: a fresh copy of the template appears when Antigravity is idle, once, and never runs by itself", async () => {
  const tpl = "c-20261122-16";
  const { root, repo } = await setup({ [tpl]: TASK(tpl) });
  const seen = { prompts: 0 };
  const h = await inboxFor(repo, root, { "apps/a.ts": "export const a = 5;\n" }, seen);
  h.settings.dailyCap = 9;
  h.settings.loop = false; // with the work loop on, the copy is offered once a day (inbox-opencode.test.ts)
  try {
    await h.inbox.sync();
    assert.equal((await h.inbox.list()).filter((t) => t.standing).length, 0, "the template itself waits: Antigravity is not idle");
    await h.inbox.run(tpl, { here: true });
    await h.inbox.idle();
    await h.inbox.sync();
    let copies = (await h.inbox.list()).filter((t) => t.standing);
    assert.equal(copies.length, 1);
    assert.match(copies[0]!.id, /^c-\d{8}-next-1$/);
    assert.equal(copies[0]!.status, "waiting");
    assert.equal(copies[0]!.runAsk, undefined, "no ask, no auto run");
    await h.inbox.sync();
    copies = (await h.inbox.list()).filter((t) => t.standing);
    assert.equal(copies.length, 1, "at most one at a time");
    assert.equal(seen.prompts, 1, "only the template ran");
  } finally {
    await rmRetry(root);
  }
});

test("inbox queue: the freed-slot note's Run button goes through answerRun once; the ask's notification is then cleared", async () => {
  const ids = ["c-20261122-41", "c-20261122-42", "c-20261122-43"];
  const { root, repo } = await setup(Object.fromEntries(ids.map((id) => [id, TASK(id)])));
  const seen = { prompts: 0 };
  const h = await inboxFor(repo, root, { "apps/a.ts": "export const a = 5;\n" }, seen);
  h.settings.dailyCap = 9;
  // The phone app's notifications, through the real notifier and its one-time codes.
  const shown: Array<{ t: string; id: string; body?: string; actions?: Array<{ label: string; path: string }> }> = [];
  const notifier = new Notifier(() => NOTE_SETTINGS, { app: { deliver: async (m) => (shown.push(m), true), hasReceivers: () => true } });
  const answered: string[] = [];
  notifier.runAnswer = inboxRunAnswer({ answerMessage: (r, d, by) => h.inbox.answerMessage(r, d, by), answerRun: (r, d, by) => (answered.push(`${d}:${by}`), h.inbox.answerRun(r, d, by)) }, () => undefined);
  try {
    await h.inbox.sync();
    await h.inbox.run(ids[0]!, { here: true });
    await h.inbox.idle();
    const freed = h.noteOpts.filter((o, i) => h.notes[i]!.startsWith("🟢 אנטיגרוויטי פנוי") && o?.ask);
    assert.equal(freed.length, 1, "one note with Run / Not now per freed slot");
    const ask = freed[0]!.ask!;
    assert.equal(ask.question, (await h.inbox.list()).find((t) => t.runAsk?.requestId === ask.requestId)?.title, "the question is the waiting task's title");
    await notifier.ask({ kind: "run", ref: "ref-1", group: ask.requestId, title: "next", body: "", question: ask.question, path: "#/task-inbox", buttons: inboxAskButtons(ask.requestId, "en") });
    const note = shown.find((m) => m.t === "show")!;
    assert.deepEqual(note.actions!.map((a) => a.label), ["▶ Run", "Not now"]);
    assert.ok(note.body!.startsWith(ask.question), "the question itself is on the phone");
    const code = /quick-run\/([\w-]{32})$/.exec(note.actions![0]!.path)![1]!;
    assert.equal(await notifier.quickAsk("quick-run", "x".repeat(32)), "gone", "an unknown code does nothing");
    assert.equal(await notifier.quickAsk("quick-cancel", code), "gone", "a Run code works only as Run");
    assert.equal(await notifier.quickAsk("quick-run", code), "ok");
    assert.deepEqual(answered, ["allow:notification"], "through answerRun, as the notification's own press");
    assert.equal(await notifier.quickAsk("quick-run", code), "answered", "one-time: a second tap is told it was answered");
    await h.inbox.idle();
    assert.equal(seen.prompts, 2);
    assert.ok(h.closed.includes(ask.requestId), "the ask is reported closed");
    notifier.askAnswered(ask.requestId);
    assert.ok(shown.some((m) => m.t === "clear" && m.id === "ref-1"), "and its notification is cleared on the phone");
  } finally {
    notifier.close();
    await rmRetry(root);
  }
});

test("inbox models: the default for its kind (Opus for code with a check), Opus out of quota falls back to Sonnet, noted in the result", async () => {
  const { root, repo } = await setup({ "c-20261122-40": TASK("c-20261122-40") });
  const seen = { prompts: [] as string[] } as { setModel?: string; prompts: string[] };
  const refs: Array<string | undefined> = [];
  const progress: Array<{ ref: string; body: string }> = [];
  const inbox = new TaskInbox({
    settings: () => ({ enabled: true, repo, branch: "kesher-inbox", dailyCap: 5 }),
    file: join(root, "inbox.json"),
    git,
    run: async (cwd, args) => (args[0] === "git" ? git(cwd, args.slice(1)) : { code: 1, out: "not in tests" }),
    startAgent: (_cwd, h) => AcpAgent.connect(modelAgent(seen, "claude-opus-4.6"), h),
    notify: (_t, _b, o) => void refs.push(o?.ref),
    progress: (n) => void progress.push(n),
    busy: async () => ({ free: true, reasons: [] }),
    approvalMs: 300,
  });
  try {
    await inbox.sync();
    const before = await inbox.state(true);
    assert.deepEqual(before.models?.map((m) => m.name), ["Claude Opus 4.6 (Thinking)", "Claude Sonnet 4.6 (Thinking)", "Gemini 3.8 Flash (Medium)"], "known names before Antigravity was asked");
    await inbox.run("c-20261122-40", { here: true });
    const t = await settle(inbox, "c-20261122-40");
    assert.equal(seen.prompts[0], "claude-opus-4.6", "a code task with a check starts on Opus");
    assert.equal(seen.prompts[1], "claude-sonnet-4.6", `then Sonnet, by itself (${t.note})`);
    assert.equal(t.modelUsed, "Claude Sonnet 4.6 (Thinking)");
    assert.match(t.modelFallback ?? "", /Opus 4\.6.*quota.*→ Claude Sonnet/);
    assert.equal(progress[0]?.ref, "agy-c-20261122-40", "a live progress note while it runs");
    assert.match(progress[0]!.body, /^[▓░]{5} \d+\/\d+/);
    assert.equal(refs.at(-1), "agy-c-20261122-40", "the freed-slot note replaces it (same id)");
    const after = await inbox.state(true);
    assert.ok(!after.models?.some((m) => /Neon/.test(m.name)), "an unavailable model is not offered");
    assert.ok(after.models?.some((m) => /GPT-OSS/.test(m.name)), "the agent's own list after a run");
    await assert.rejects(inbox.setModel("c-20261122-40", "Gemini 4 Neon"), /does not offer/);
    assert.equal((await inbox.setModel("c-20261122-40", "GPT-OSS 120B (Medium)")).model, "GPT-OSS 120B (Medium)");
    assert.equal((await inbox.setModel("c-20261122-40", "")).model, undefined, "empty: back to the default");
  } finally {
    await rmRetry(root);
  }
});

test("inbox models: after a quota answer the next model finishes; the task is not deferred and only the first stays marked", async () => {
  for (const asText of [false, true]) {
    const { root, repo } = await setup({ "c-20261122-41": TASK("c-20261122-41") });
    const seen = { prompts: [] as string[] } as { setModel?: string; prompts: string[] };
    const inbox = new TaskInbox({
      settings: () => ({ enabled: true, repo, branch: "kesher-inbox", dailyCap: 5 }),
      file: join(root, "inbox.json"),
      git,
      run: async (cwd, args) => (args[0] === "git" ? git(cwd, args.slice(1)) : { code: 1, out: "not in tests" }),
      startAgent: (_cwd, h) => AcpAgent.connect(modelAgent(seen, "claude-opus-4.6", { asText, edits: true }), h),
      notify: () => undefined,
      busy: async () => ({ free: true, reasons: [] }),
      approvalMs: 300,
    });
    try {
      await inbox.sync();
      await inbox.run("c-20261122-41", { here: true });
      const t = await settle(inbox, "c-20261122-41");
      assert.equal(seen.prompts[1], "claude-sonnet-4.6", t.note);
      assert.notEqual(t.status, "deferred-quota", t.note);
      const saved = JSON.parse(readFileSync(join(root, "inbox.json"), "utf8")) as { familyUntil?: Record<string, number>; quota?: unknown };
      assert.deepEqual(Object.keys(saved.familyUntil ?? {}), ["opus"]);
      assert.equal(saved.quota, undefined);
    } finally {
      await rmRetry(root);
    }
  }
});

test("inbox run: step ask ids stay unique once the decision log is full", async () => {
  const { root, repo } = await setup({ "c-20261122-42": TASK("c-20261122-42") });
  const { inbox } = await inboxFor(repo, root, {}, { prompts: 0 });
  try {
    await inbox.sync();
    const inner = inbox as unknown as {
      saved: { tasks: InboxTaskView[] };
      permission(t: InboxTaskView, a: object, p: object, ctx: object): Promise<unknown>;
    };
    const t = inner.saved.tasks[0]!;
    const ask = async (before: number) => {
      t.decisions = Array.from({ length: before }, () => ({ at: 0, verdict: "allow" as const, what: "x", rule: "r" }));
      const answered = inner.permission(t, {}, { kind: "execute", title: "a script", rawInput: { command: "python gen.py" }, options: [] }, { worktree: repo, allowedPaths: ["apps/**"], forbiddenPaths: [] });
      await waitFor(() => !!t.pending);
      const id = t.pending!.requestId;
      delete t.pending;
      await answered;
      return id;
    };
    assert.equal(await ask(59), `${t.id}-60`);
    const first = await ask(60);
    assert.match(first, new RegExp(`^${t.id}-60-[0-9a-f]{16}$`));
    assert.notEqual(await ask(60), first);
  } finally {
    await rmRetry(root);
  }
});

test("an end notice that did not finish says why", async () => {
  const { endBody } = await import("./inbox-runner.js");
  assert.equal(endBody({ title: "T", note: "Today's limit of 10 OpenCode Go tasks is reached." }, "deferred-quota"), "T\nToday's limit of 10 OpenCode Go tasks is reached.");
  assert.equal(endBody({ title: "T", pushed: true, branch: "b", note: "x" }, "done"), "T · b");
});

test("the request budget grows with the task's size", async () => {
  const { requestBudget } = await import("./inbox-runner.js");
  assert.deepEqual([requestBudget({ size: "S" }), requestBudget({ size: "M" }), requestBudget({ size: "L" }, 100)], [80, 120, 200]);
});

test("scratch output files are told apart from work", async () => {
  const { isScratchFile } = await import("./inbox-runner.js");
  assert.deepEqual(["base-out.txt", "test-out.txt", "run.log", "apps/x/output.txt", "notes.tmp"].map(isScratchFile), [true, true, true, true, true]);
  assert.deepEqual(["README.txt", "LICENSE.txt", "docs/plan.txt", "apps/web/src/a.ts", "requirements.txt"].map(isScratchFile), [false, false, false, false, false]);
  // Shell-redirect leftovers (11.12) are scratch; ordinary names with dots, dashes, @ or brackets are not.
  assert.deepEqual(["!hk.has(k)).sort()", "x => y", "a;b", "$null"].map(isScratchFile), [true, true, true, true]);
  assert.deepEqual(["apps/[id]/page.tsx", "@types/x.d.ts", "a-b_c.v2.ts"].map(isScratchFile), [false, false, false]);
  assert.deepEqual(["prev_llamacpp.test.ts", "old-config.json", "server.ts.bak", "app.orig"].map(isScratchFile), [true, true, true, true]);
  assert.deepEqual(["previews.ts", "copyright.md", "packages/core/src/old.ts"].map(isScratchFile), [false, false, false]);
});

test("a failure goes back to the queue unless a safety rule stopped it", async () => {
  const { retryable } = await import("./inbox-runner.js");
  assert.equal(retryable("Stopped at the request budget (120)."), true);
  assert.equal(retryable("POST https://x/v1 → 502 Bad Gateway"), true);
  assert.equal(retryable("Privacy guard: skip. A file this run read holds 1 key"), false);
  assert.equal(retryable("Not committed or pushed: outside the allowed paths: a.txt"), false);
});

test("rememberFail keeps why a run did not succeed, and a done run clears it", () => {
  const t = { id: "x", title: "x", status: "failed", note: "Antigravity quota spent" } as Parameters<typeof rememberFail>[0];
  rememberFail(t, "deferred-quota", 5);
  assert.deepEqual(t.lastFail, { at: 5, status: "deferred-quota", note: "Antigravity quota spent" });
  t.note = "Queued";
  assert.equal(t.lastFail?.note, "Antigravity quota spent");
  rememberFail(t, "done", 6);
  assert.equal(t.lastFail, undefined);
});

test("fetchRepairing removes a broken remote-tracking ref and fetches again", async () => {
  const { brokenRemoteRef, fetchRepairing } = await import("./inbox-runner.js");
  assert.equal(brokenRemoteRef("fatal: bad object refs/remotes/origin/release\nerror: did not send all necessary objects"), "refs/remotes/origin/release");
  assert.equal(brokenRemoteRef("fatal: bad object refs/heads/main"), undefined);
  assert.equal(brokenRemoteRef("fatal: bad object refs/remotes/../x"), undefined);
  const calls: string[][] = [];
  let broken = true;
  const fake = async (_cwd: string, args: string[]) => {
    calls.push(args);
    if (args[0] === "update-ref") { broken = false; return { code: 0, out: "" }; }
    return broken ? { code: 128, out: "fatal: bad object refs/remotes/origin/release" } : { code: 0, out: "" };
  };
  const r = await fetchRepairing(fake as never, "/repo", ["fetch", "--quiet", "origin"]);
  assert.equal(r.code, 0);
  assert.deepEqual(calls.map((c) => c[0]), ["fetch", "update-ref", "fetch"]);
  assert.deepEqual(calls[1], ["update-ref", "-d", "refs/remotes/origin/release"]);
  // Another failure is left alone.
  calls.length = 0;
  const other = await fetchRepairing((async (_c: string, a: string[]) => (calls.push(a), { code: 1, out: "Could not resolve host" })) as never, "/repo", ["fetch"]);
  assert.equal(other.code, 1);
  assert.equal(calls.length, 1);
});

test("fetchRepairing removes a damaged (empty) ref file git cannot delete, and fetches without auto-maintenance", async () => {
  const { fetchRepairing } = await import("./inbox-runner.js");
  const gitDir = process.platform === "win32" ? "C:\\repo\\.git" : "/repo/.git";
  const sep = process.platform === "win32" ? "\\" : "/";
  const refFile = [gitDir, "refs", "remotes", "origin", "release"].join(sep);
  const files = new Map<string, string>([[refFile, ""]]);
  const removed: string[] = [];
  const calls: string[][] = [];
  const fake = async (_cwd: string, args: string[]) => {
    calls.push(args);
    if (args[0] === "update-ref") return { code: 128, out: "fatal: cannot lock ref 'refs/remotes/origin/release'" };
    if (args[0] === "rev-parse") return { code: 0, out: gitDir + "\n" };
    return files.has(refFile) ? { code: 128, out: "fatal: bad object refs/remotes/origin/release" } : { code: 0, out: "" };
  };
  const r = await fetchRepairing(fake as never, "/repo", ["fetch", "--quiet", "origin"], undefined, { read: async (p) => files.get(p), remove: async (p) => (removed.push(p), void files.delete(p)) });
  assert.equal(r.code, 0);
  assert.deepEqual(calls[0], ["fetch", "--no-auto-maintenance", "--quiet", "origin"]);
  assert.ok(removed.includes(refFile));
  // A ref file holding a valid id is never removed.
  files.set(refFile, "a".repeat(40) + "\n");
  removed.length = 0;
  const r2 = await fetchRepairing(fake as never, "/repo", ["fetch"], undefined, { read: async (p) => files.get(p), remove: async (p) => void removed.push(p) });
  assert.notEqual(r2.code, 0);
  assert.deepEqual(removed, []);
});

test("freshTaskId: tasks within 14 days of the newest on the branch are read, older ones never come back", async () => {
  const { freshTaskId } = await import("./inbox-runner.js");
  const fresh = freshTaskId(["o-20261101-03", "o-20261113-01", "r-20261127-14"]);
  assert.ok(fresh("r-20261127-14"));
  assert.ok(fresh("o-20261113-01"));
  assert.equal(fresh("o-20261101-03"), false);
  assert.ok(fresh("weird-id"), "no day: read");
  assert.ok(freshTaskId([])("x-20200101-01"), "an empty branch reads everything");
  // A task dated years ahead does not hide the real ones; a clock far behind every id still measures from the branch.
  const now = Date.UTC(2026, 10, 27);
  const typo = freshTaskId(["o-20261120-01", "o-29991231-01"], now);
  assert.ok(typo("o-20261120-01"));
  assert.equal(freshTaskId(["o-20261101-03", "r-20261127-14"], Date.UTC(2020, 0, 1))("o-20261101-03"), false);
});

test("inbox: an ended run adds one row to the dispatcher's run results, and the task gets a dispatch preview", async () => {
  const { root, repo } = await setup({ "r-20261128-90": RESEARCH_TASK("r-20261128-90") });
  const runs = new DispatchRuns(join(root, "dispatch-runs.jsonl"));
  const inbox = new TaskInbox({
    settings: () => ({ enabled: true, repo, branch: "kesher-inbox" }),
    file: join(root, "inbox.json"),
    git,
    run: async () => ({ code: 1, out: "not in tests" }),
    startAgent: () => Promise.reject(new Error("no")),
    notify: () => undefined,
    busy: async () => ({ free: true, reasons: [] }),
    research: { ready: () => true, run: async () => "# Sync\n\nText [1]\n\n## Sources\n\n1. [A](https://a.example/x)" },
    runs,
  });
  try {
    await inbox.sync();
    await inbox.pumpGemini();
    assert.equal((await inbox.task("r-20261128-90")).status, "done");
    await inbox.sync();
    const rows = await runs.rows();
    assert.equal(rows.length, 1, "later saves never add the run twice");
    assert.deepEqual([rows[0]!.executor, rows[0]!.cls, rows[0]!.ok, rows[0]!.status], ["gemini", "research", true, "done"]);
    const stats = await inbox.dispatchStats();
    assert.deepEqual([stats.length, stats[0]!.runs, stats[0]!.ok], [1, 1, 1]);
    const p = await inbox.dispatchPreview("r-20261128-90");
    assert.equal(p.cls, "research");
    assert.ok(p.excluded.some((e) => e.executor === "claude"));
  } finally {
    await rmRetry(root);
  }
});

/** A research task with a risk and, when given, a priority (for the dispatcher tests). */
const DISPATCH_TASK = (id: string, risk = "low", priority = "") => RESEARCH_TASK(id).replace("risk: low", `risk: ${risk}${priority ? `\npriority: ${priority}` : ""}`);

/** An inbox (paused: nothing runs) whose run results favour GhostCLI on research by far; GhostCLI is connected. */
async function dispatchInbox(tasks: Record<string, string>, dispatch?: { on?: boolean; exploration?: number; model?: string; threads?: number }, extra: Partial<ConstructorParameters<typeof TaskInbox>[0]> = {}, even = false) {
  const { root, repo } = await setup(tasks);
  const runs = new DispatchRuns(join(root, "dispatch-runs.jsonl"));
  for (let i = 0; i < 10; i++) {
    await runs.append({ at: i, id: `g${i}`, executor: "gemini", model: "", kind: "research", cls: "research", risk: "low", ok: even || i < 1, status: even || i < 1 ? "done" : "failed", minutes: 2 });
    await runs.append({ at: i, id: `c${i}`, executor: "ghostcli", model: "m", kind: "research", cls: "research", risk: "low", ok: even || i < 9, status: even || i < 9 ? "done" : "failed", minutes: 2 });
  }
  const log = new DispatchLog(join(root, "dispatch-log.jsonl"));
  const no = () => Promise.reject(new Error("not in tests"));
  const inbox = new TaskInbox({
    settings: () => ({ enabled: true, paused: true, repo, branch: "kesher-inbox", ...(dispatch ? { dispatch } : {}) }),
    file: join(root, "inbox.json"),
    git,
    run: async () => ({ code: 1, out: "not in tests" }),
    startAgent: no,
    notify: () => undefined,
    busy: async () => ({ free: true, reasons: [] }),
    research: { ready: () => true, run: no, viaModel: no },
    coder: { ready: () => false, models: async () => [], run: no, free: { ghostcli: { ready: () => true, models: async () => [] } } },
    runs,
    dispatchLog: log,
    ...extra,
  });
  return { root, inbox, log };
}

test("dispatcher on: an auto task goes to the top pick, waiting rows get their rank and reason, each decision is logged", async () => {
  const { root, inbox, log } = await dispatchInbox({ "r-20261128-91": DISPATCH_TASK("r-20261128-91"), "r-20261128-92": DISPATCH_TASK("r-20261128-92", "low", "high") });
  try {
    await inbox.sync();
    assert.equal((await inbox.task("r-20261128-91")).runBy, "ghostcli", "9/10 beats 1/10 and the routing table's Gemini");
    const st = await inbox.state(true);
    const order = (id: string) => st.tasks.find((t) => t.id === id)!.order!;
    assert.equal(order("r-20261128-92").rank, 1, "the urgent one first although it came second");
    assert.equal(order("r-20261128-91").rank, 2);
    assert.match(order("r-20261128-92").reason.he, /^ראשון · future עתיד: דחוף, GhostCLI: 9\/10 הצליחו במחקר/);
    assert.deepEqual(st.settings.dispatch, { on: true, exploration: 0.3, threads: 4 });
    const rows = await log.newest();
    assert.equal(rows.filter((r) => r.what === "assign").length, 2);
    assert.ok(rows.every((r) => r.executor === "ghostcli" && r.excluded.some((e) => e.executor === "claude")));
  } finally {
    await inbox.idle();
    await rmRetry(root);
  }
});

test("dispatcher: the hard rules hold (a sensitive task goes only to Claude, never GhostCLI or Gemini), and off restores the old routing exactly", async () => {
  const { root, inbox, log } = await dispatchInbox({ "r-20261128-93": DISPATCH_TASK("r-20261128-93", "high") });
  try {
    await inbox.sync();
    const t = await inbox.task("r-20261128-93");
    // Sorted as sensitive when it was added (high risk): an "auto" task goes only to Claude, so neither the free Gemini
    // key nor GhostCLI ever sees it, and the dispatcher's scorer is not asked.
    assert.equal(t.runBy, "opus", "a sensitive auto task goes to Claude, never GhostCLI or Gemini");
    assert.equal(t.sensitivity?.level, "sensitive");
    assert.deepEqual(await log.newest(), []);
  } finally {
    await inbox.idle();
    await rmRetry(root);
  }
  const off = await dispatchInbox({ "r-20261128-94": DISPATCH_TASK("r-20261128-94"), "r-20261128-95": DISPATCH_TASK("r-20261128-95", "low", "high") }, { on: false });
  try {
    await off.inbox.sync();
    const st = await off.inbox.state(true);
    assert.deepEqual(st.tasks.map((t) => t.runBy), ["gemini", "gemini"], "the routing table, as before the dispatcher");
    // Off: no dispatcher reason; a waiting row shows only its place in its executor's line (by category, 18.12).
    assert.ok(st.tasks.every((t) => t.order === undefined || / line: /.test(t.order.reason.en)), JSON.stringify(st.tasks.map((t) => t.order)));
    assert.deepEqual(await off.log.newest(), []);
    assert.deepEqual(st.settings.dispatch, { on: false, exploration: 0.3, threads: 4 });
  } finally {
    await off.inbox.idle();
    await rmRetry(off.root);
  }
});

/** A fake dispatcher model: every call is answered by `answer(system)`; counts the calls. */
function fakeDispatchModel(answer: (system: string) => string) {
  const seen = { asks: 0, models: [] as string[], threads: [] as number[] };
  return {
    seen,
    dep: {
      ask: async (model: string, threads: number) => {
        seen.models.push(model);
        seen.threads.push(threads);
        return async (system: string) => (seen.asks++, answer(system));
      },
      peakRssMb: async () => 1800,
    },
  };
}

test("dispatcher model (D3): a near-tie goes to the model's pick among the allowed, its reason is logged in both languages; no model setting = nothing asked", async () => {
  const fake = fakeDispatchModel(() => JSON.stringify({ pick: "gemini", he: "מהיר יותר כאן", en: "faster here" }));
  const on = await dispatchInbox({ "r-20261128-96": DISPATCH_TASK("r-20261128-96") }, { model: "Qwen3.5-2B-Q4_K_M.gguf", threads: 6 }, { dispatchModel: fake.dep }, true);
  try {
    await on.inbox.sync();
    assert.equal((await on.inbox.task("r-20261128-96")).runBy, "gemini", "equal scores: the model's pick of the two allowed");
    const row = (await on.log.newest())[0]!;
    assert.deepEqual([row.reason, row.reasonHe], ["faster here", "מהיר יותר כאן"]);
    assert.deepEqual([fake.seen.models, fake.seen.threads], [["Qwen3.5-2B-Q4_K_M.gguf"], [6]]);
  } finally {
    await rmRetry(on.root);
  }
  // The same data with no model set: the model is never asked and the log row has no Hebrew reason from it.
  const quiet = fakeDispatchModel(() => "{}");
  const off = await dispatchInbox({ "r-20261128-97": DISPATCH_TASK("r-20261128-97") }, undefined, { dispatchModel: quiet.dep }, true);
  try {
    await off.inbox.sync();
    assert.equal(quiet.seen.asks, 0);
    assert.equal((await off.log.newest())[0]!.reasonHe, undefined);
  } finally {
    await rmRetry(off.root);
  }
});

test("dispatcher model (D3): a game (busy PC) pauses it, a model that names a forbidden executor changes nothing, hard rules hold", async () => {
  const evil = fakeDispatchModel(() => JSON.stringify({ pick: "claude", he: "x", en: "x" }));
  const base = await dispatchInbox({ "r-20261128-98": DISPATCH_TASK("r-20261128-98") }, { model: "m.gguf" }, { dispatchModel: evil.dep }, true);
  let ghostcli: string;
  try {
    await base.inbox.sync();
    ghostcli = (await base.inbox.task("r-20261128-98")).runBy;
    assert.notEqual(ghostcli, "claude");
    assert.ok(evil.seen.asks >= 1);
  } finally {
    await rmRetry(base.root);
  }
  const game = fakeDispatchModel(() => JSON.stringify({ pick: "gemini", he: "x", en: "x" }));
  const busy = await dispatchInbox({ "r-20261128-99": DISPATCH_TASK("r-20261128-99") }, { model: "m.gguf" }, { dispatchModel: game.dep, busy: async () => ({ free: false, reasons: ["game"], games: 1 }) }, true);
  try {
    await busy.inbox.sync();
    assert.equal(game.seen.asks, 0, "the model is not asked while a game runs");
    assert.equal((await busy.inbox.task("r-20261128-99")).runBy, ghostcli, "the plain scorer decides");
    await assert.rejects(busy.inbox.dispatchMeasure("m.gguf"), /busy/);
  } finally {
    await rmRetry(busy.root);
  }
});

test("dispatcher model (D3): the measure route's result has the documented shape", async () => {
  const fake = fakeDispatchModel((system) => (system.startsWith("You sort") ? "{\"cls\":\"code\"}" : JSON.stringify({ pick: "ghostcli", he: "א", en: "a" })));
  const t = await dispatchInbox({ "r-20261128-81": DISPATCH_TASK("r-20261128-81") }, { threads: 3 }, { dispatchModel: fake.dep });
  try {
    // A second measure while one runs is refused (each loads a model and takes the processor).
    const [m, second] = await Promise.allSettled([t.inbox.dispatchMeasure("Gemma-3-1B.gguf"), t.inbox.dispatchMeasure("Gemma-3-1B.gguf")]);
    assert.match(String(second.status === "rejected" ? second.reason : ""), /already running/);
    assert.ok(m.status === "fulfilled");
    const again = await t.inbox.dispatchMeasure("Gemma-3-1B.gguf");
    assert.equal(again.samples, 10, "the next measure runs once the first is done");
    assert.deepEqual(Object.keys(m.value).sort(), ["calls", "model", "ms", "parsed", "peakRssMb", "samples", "threads", "withinBudget"]);
    assert.deepEqual([m.value.model, m.value.threads, m.value.samples, m.value.peakRssMb, m.value.parsed === m.value.calls], ["Gemma-3-1B.gguf", 3, 10, 1800, true]);
    assert.deepEqual(Object.keys(m.value.ms), ["p50", "p95"]);
  } finally {
    await rmRetry(t.root);
  }
  const none = await dispatchInbox({ "r-20261128-82": DISPATCH_TASK("r-20261128-82") }, undefined);
  try {
    await assert.rejects(none.inbox.dispatchMeasure("x.gguf"), /engine/);
  } finally {
    await rmRetry(none.root);
  }
});

test("inbox: the Gemini reader's research items go by their file, also when the file is named only in the summary", async () => {
  const root = mkdtempSync(join(tmpdir(), "kesher-inbox-"));
  const noGit: RunCmd = async () => ({ code: -1, out: INBOX_GIT_MISSING });
  const inbox = new TaskInbox({ settings: () => ({ enabled: false, repo: root, branch: "kesher-inbox" }), file: join(root, "inbox.json"), git: noGit, run: noGit, startAgent: () => Promise.reject(new Error("no")), notify: () => undefined, busy: async () => ({ free: true, reasons: [] }) });
  try {
    await inbox.recordResearch({ title: "Gemini research: a", summary: "a: saved to docs/research/gemini-a.md; 2 tasks.", source: "docs/research/gemini-a.md" });
    await inbox.recordResearch({ title: "Gemini research: b", summary: "b: saved to gemini-b.md; 1 task." });
    await inbox.recordResearch({ title: "Gemini research: c", summary: "c: saved to gemini-c.md; 0 tasks." });
    assert.equal(await inbox.dropResearch(["docs/research/gemini-a.md", "gemini-b.md"]), 2);
    assert.deepEqual((await inbox.state(true)).tasks.map((t) => t.title), ["Gemini research: c"]);
  } finally {
    await rmRetry(root);
  }
});

test("inbox: new ids never repeat after tasks leave the list (03.12: r-20261203-01..09 were handed out again)", async () => {
  const root = mkdtempSync(join(tmpdir(), "kesher-inbox-ids-"));
  const noGit: RunCmd = async () => ({ code: -1, out: INBOX_GIT_MISSING });
  const make = () => new TaskInbox({ settings: () => ({ enabled: false, repo: root, branch: "kesher-inbox" }), file: join(root, "inbox.json"), git: noGit, run: noGit, startAgent: () => Promise.reject(new Error("no")), notify: () => undefined, busy: async () => ({ free: true, reasons: [] }) });
  const inbox = make();
  try {
    const ids: string[] = [];
    for (const x of ["a", "b", "c"]) ids.push((await inbox.recordResearch({ title: `R ${x}`, summary: `${x}: saved to r-${x}.md; 0 tasks.` })).id);
    ids.push((await inbox.add({ title: "Fix a thing", goal: "Fix it." })).id);
    // Two research items are dropped (gone from the list entirely), one task is skipped.
    assert.equal(await inbox.dropResearch(["r-a.md", "r-b.md"]), 2);
    await inbox.skip(ids[3]!);
    ids.push((await inbox.recordResearch({ title: "R d", summary: "d: saved to r-d.md; 0 tasks." })).id);
    ids.push((await inbox.add({ title: "Fix another", goal: "Fix it too." })).id);
    // A fresh runner on the same saved state (an app restart) keeps counting from where it was.
    ids.push((await make().recordResearch({ title: "R e", summary: "e: saved to r-e.md; 0 tasks." })).id);
    assert.equal(new Set(ids).size, ids.length, ids.join(", "));
    assert.deepEqual(ids.map((id) => Number(id.slice(-2))), [1, 2, 3, 4, 5, 6, 7]);
  } finally {
    await rmRetry(root);
  }
});

test("task inbox: a report's tasks become runnable work by size (S → self-work queued, M → Antigravity waiting, research → free lane), never Claude", async () => {
  const root = mkdtempSync(join(tmpdir(), "kesher-inbox-rtasks-"));
  const noGit: RunCmd = async () => ({ code: -1, out: INBOX_GIT_MISSING });
  const notes: string[] = [];
  const inbox = new TaskInbox({ settings: () => ({ enabled: false, repo: root, branch: "kesher-inbox" }), file: join(root, "inbox.json"), git: noGit, run: noGit, startAgent: () => Promise.reject(new Error("no")), notify: (t) => void notes.push(t), busy: async () => ({ free: true, reasons: [] }) });
  try {
    const made = await inbox.addResearchTasks([
      { title: "Add a copy button", goal: "Add a copy button\n\nHow to check: it copies\n\nFrom research: R (#/research/g)", check: "it copies", size: "S", kind: "code", executor: "local" },
      { title: "Voice mode screen", goal: "Voice mode screen\n\nHow to check: opens\n\nFrom research: R (#/research/g)", check: "opens", size: "M", kind: "code", executor: "antigravity" },
      { title: "Compare TTS engines", goal: "Compare TTS engines\n\nFrom research: R (#/research/g)", check: "", size: "L", kind: "research", executor: "auto" },
    ], "docs/research/g.md");
    assert.deepEqual(made.map((t) => [t.runBy, t.status, t.from, t.source]), [["local", "queued", "self-work", "docs/research/g.md"], ["antigravity", "waiting", "self-work", "docs/research/g.md"], [made[2]!.runBy, "waiting", "self-work", "docs/research/g.md"]]);
    assert.ok(made.every((t) => t.runBy !== "claude" && t.runBy !== "opus"));
    assert.equal(made[1]!.acceptance, "opens");
    assert.equal(notes.length, 1, "one notification for the set, no ask per task");
  } finally {
    await rmRetry(root);
  }
});

test("task inbox: a report never adds the same task twice; a duplicate of an open task is noted, of a done or skipped one dropped", async () => {
  const root = mkdtempSync(join(tmpdir(), "kesher-inbox-rdedupe-"));
  const noGit: RunCmd = async () => ({ code: -1, out: INBOX_GIT_MISSING });
  const inbox = new TaskInbox({ settings: () => ({ enabled: false, repo: root, branch: "kesher-inbox" }), file: join(root, "inbox.json"), git: noGit, run: noGit, startAgent: () => Promise.reject(new Error("no")), notify: () => undefined, busy: async () => ({ free: true, reasons: [] }) });
  const item = (title: string) => ({ title, goal: `${title}\n\nFrom research: R`, check: "", size: "S" as const, kind: "code" as const, executor: "local" as const });
  try {
    const first = await inbox.addResearchTasks([item("Add a copy button"), item("Voice mode screen")], "docs/research/a.md");
    assert.equal(first.length, 2);
    // Re-import of the same report (also after the task list was trimmed): nothing new.
    assert.equal((await inbox.addResearchTasks([item("Add a copy button"), item("Voice mode screen")], "docs/research/a.md")).length, 0);
    // Another report, same task with other case/punctuation: not added; the open task gets a note.
    assert.equal((await inbox.addResearchTasks([item("ADD A COPY BUTTON!")], "docs/research/b.md")).length, 0);
    const open = (await inbox.state(true)).tasks.find((t) => t.id === first[0]!.id)!;
    assert.match(open.note ?? "", /Also in docs\/research\/b\.md/);
    // A done and a skipped task are not added again either.
    await inbox.skip(first[1]!.id);
    assert.equal((await inbox.addResearchTasks([item("Voice mode screen")], "docs/research/c.md")).length, 0);
  } finally {
    await rmRetry(root);
  }
});

test("inbox: tasks dropped by the 300 cap are not read again as new, and re-added ones are repaired once", async () => {
  const ids = ["o-20261130-01", "o-20261130-02", "o-20261130-03"];
  const { root, repo } = await setup(Object.fromEntries(ids.map((id) => [id, TASK(id)])));
  // o-01 and o-02 have results on the branch (as after yesterday's skips) and are not in the PC's list.
  const claude = join(root, "claude");
  mkdirSync(join(claude, "results"), { recursive: true });
  for (const id of ids.slice(0, 2)) writeFileSync(join(claude, "results", `${id}.md`), `---\nid: ${id}\nstatus: skipped\nexecutor: antigravity\n---\n\n## Summary\nSkipped by you.\n`);
  await sh(claude, "add", "-A");
  await sh(claude, "commit", "-q", "-m", "results");
  await sh(claude, "push", "-q", "origin", "kesher-inbox");
  const { inbox } = await inboxFor(repo, root, {}, { prompts: 0 });
  await inbox.sync();
  const list = await inbox.list();
  // First look: o-03 comes (no result); o-01 and o-02 never come as new.
  assert.deepEqual(list.map((t) => t.id).sort(), ["o-20261130-03"]);
  assert.equal(list[0]!.status, "waiting");
});

test("inbox: a task that came back as waiting although its result is on the branch goes back to the result's status", async () => {
  const id = "o-20261130-01";
  const { root, repo } = await setup({ [id]: TASK(id) });
  const h = await inboxFor(repo, root, {}, { prompts: 0 });
  await h.inbox.sync();
  assert.equal((await h.inbox.list())[0]!.status, "waiting");
  // The result is pushed afterwards (as when the PC wrote it before the task was dropped and re-added).
  const claude = join(root, "claude");
  mkdirSync(join(claude, "results"), { recursive: true });
  writeFileSync(join(claude, "results", `${id}.md`), `---\nid: ${id}\nstatus: skipped\nexecutor: antigravity\n---\n\n## Summary\nReplaced by o-9.\n`);
  await sh(claude, "add", "-A");
  await sh(claude, "commit", "-q", "-m", "results");
  await sh(claude, "push", "-q", "origin", "kesher-inbox");
  await h.inbox.sync();
  const t = (await h.inbox.list())[0]!;
  assert.equal(t.status, "skipped");
  assert.equal(t.note, "Replaced by o-9.");
  assert.equal(t.resultWritten, true);
  // Looking again changes nothing and adds nothing.
  await h.inbox.sync();
  assert.equal((await h.inbox.list()).length, 1);
});

test("inbox: a fresh sync (Refresh now) reads Antigravity's quota again after 20 s; a plain one waits 5 minutes", async () => {
  const { root, repo } = await setup({ "r-20261203-01": RESEARCH_TASK("r-20261203-01") });
  let now = 1_000_000;
  let reads = 0;
  const inbox = new TaskInbox({
    settings: () => ({ enabled: true, repo, branch: "kesher-inbox" }),
    file: join(root, "inbox.json"),
    git,
    run: async () => ({ code: 1, out: "not in tests" }),
    startAgent: () => Promise.reject(new Error("no")),
    notify: () => undefined,
    busy: async () => ({ free: true, reasons: [] }),
    now: () => now,
    agQuota: async () => (reads++, { at: now, models: [{ name: "Gemini 3 Pro", left: 0.9 }] }),
  });
  const settle = () => new Promise((r) => setTimeout(r, 30));
  try {
    await inbox.sync();
    await settle();
    assert.equal(reads, 1);
    now += 30_000;
    await inbox.sync();
    await settle();
    assert.equal(reads, 1, "a plain sync keeps the 5-minute gap");
    await inbox.sync({ fresh: true });
    await settle();
    assert.equal(reads, 2, "Refresh now reads it again");
    now += 5_000;
    await inbox.sync({ fresh: true });
    await settle();
    assert.equal(reads, 2, "taps within 20 s do not read again");
    await inbox.idle();
  } finally {
    await rmRetry(root);
  }
});

test("inbox tiers: remembered rules load, show in the state and can be taken back; an answer for no task remembers nothing", async () => {
  const { root, repo } = await setup({ "c-20261119-02": TASK("c-20261119-02") });
  writeFileSync(join(root, "inbox.json"), JSON.stringify({ tasks: [], today: { date: "", used: 0 }, stepRules: [{ key: "cmd:make build", tier: "always", at: 1 }, { key: "", tier: "always", at: 2 }, { key: "edit:docs/", tier: "blocked", at: 3 }] }));
  const { inbox } = await inboxFor(repo, root, {}, { prompts: 0 });
  try {
    assert.deepEqual((await inbox.stepRules()).map((r) => r.key), ["cmd:make build", "edit:docs/"], "a malformed rule is dropped");
    assert.deepEqual((await inbox.state(true)).stepRules?.map((r) => r.tier), ["always", "blocked"]);
    await assert.rejects(inbox.answer("none", "x", "allow-always"), "no such task: nothing is remembered");
    assert.equal((await inbox.stepRules()).length, 2);
    assert.equal(await inbox.removeStepRule("nope"), false);
    assert.equal(await inbox.removeStepRule("cmd:make build"), true);
    assert.deepEqual((await inbox.stepRules()).map((r) => r.key), ["edit:docs/"]);
    assert.equal(await inbox.removeStepRule("edit:docs/"), true);
    assert.equal((await inbox.state(true)).stepRules, undefined, "no rules: the field is absent");
  } finally {
    await rmRetry(root);
  }
});

test("a free GhostCLI lane may take only a clean waiting OpenCode Go / Gemini code task", () => {
  const base = { id: "t1", runBy: "opencode", executor: "ghostcli", status: "deferred-quota", kind: "code", risk: "medium", sensitivity: { level: "clean", reasons: [] } } as unknown as InboxTaskView;
  const none = new Set<string>();
  assert.equal(ghostcliMayPull(base, none), true);
  assert.equal(ghostcliMayPull({ ...base, onlyThis: true }, none), true);
  assert.equal(ghostcliMayPull({ ...base, executor: "opencode", onlyThis: true }, none), false);
  assert.equal(ghostcliMayPull({ ...base, runBy: "antigravity" }, none), false);
  assert.equal(ghostcliMayPull({ ...base, executor: "opencode", status: "waiting" }, none), false, "the user chose OpenCode Go");
  assert.equal(ghostcliMayPull({ ...base, executor: "gemini-code", runBy: "gemini-code", status: "waiting" }, none), false, "the user chose Gemini code");
  assert.equal(ghostcliMayPull({ ...base, executor: "opencode" }, none), true, "it waits out OpenCode's limit");
  assert.equal(ghostcliMayPull({ ...base, executor: "auto", status: "waiting" }, none), true);
  assert.equal(ghostcliMayPull({ ...base, status: "running" }, none), false);
  assert.equal(ghostcliMayPull({ ...base, kind: "research" }, none), false);
  assert.equal(ghostcliMayPull({ ...base, risk: "high" }, none), false);
  assert.equal(ghostcliMayPull({ ...base, sensitivity: { level: "sensitive", reasons: ["word: secrets"] } } as InboxTaskView, none), false);
  assert.equal(ghostcliMayPull(base, new Set(["t1"])), false);
  assert.equal(ghostcliMayPull({ ...base, model: "nvidia-nim/some-model" }, none), false, "the user picked its model");
  // 14.12: a task moved off GhostCLI (server cuts, a limit) is never pulled back by a free lane: no bouncing.
  assert.equal(ghostcliMayPull({ ...base, movedFrom: { from: "ghostcli", at: 1 } }, none), false);
  assert.equal(ghostcliMayPull({ ...base, movedFrom: { from: "gemini-code", at: 1, via: ["ghostcli"] } }, none), false);
  assert.equal(ghostcliMayPull({ ...base, movedFrom: { from: "gemini-code", at: 1 } }, none), true);
});

test("inbox run: generated files are rebuilt outside the task's paths, and a lint error in a changed file keeps it from done", async () => {
  const { root, repo } = await setup({ "c-20261119-07": TASK("c-20261119-07") });
  writeFileSync(join(repo, "package.json"), JSON.stringify({ scripts: { "inbox:generate": "node gen.mjs" } }));
  writeFileSync(join(repo, "pnpm-lock.yaml"), "");
  writeFileSync(join(repo, "eslint.config.js"), "export default [];\n");
  await sh(repo, "add", "-A");
  await sh(repo, "commit", "-q", "-m", "scripts");
  await sh(repo, "push", "-q", "origin", "main");
  const ran: string[] = [];
  const run: RunCmd = async (cwd, args) => {
    if (args[0] === "git") return git(cwd, args.slice(1));
    ran.push(args.join(" "));
    if (args.includes("inbox:generate")) {
      mkdirSync(join(cwd, "docs"), { recursive: true });
      writeFileSync(join(cwd, "docs", "REPO_MAP.md"), "map\n");
      return { code: 0, out: "" };
    }
    return args.includes("eslint") ? { code: 1, out: `${cwd}/apps/a.ts\n  1:1  error  unused\n` } : { code: 0, out: "" };
  };
  const { inbox } = await inboxFor(repo, root, { "apps/a.ts": "export const a = 2;\n" }, { prompts: 0 }, undefined, undefined, run);
  try {
    await inbox.sync();
    await inbox.run("c-20261119-07", { here: true });
    const t = await settle(inbox, "c-20261119-07");
    assert.ok(ran.includes("pnpm -s exec eslint --no-warn-ignored ./apps/a.ts"), ran.join("\n"));
    assert.equal(t.checks?.find((c) => c.name === "paths")?.ok, true);
    assert.equal(t.checks?.find((c) => c.name === "generated files")?.ok, true);
    assert.deepEqual(t.files?.map((f) => f.path).sort(), ["apps/a.ts", "docs/REPO_MAP.md"]);
    assert.notEqual(t.status, "done");
    assert.ok(t.chain?.length);
    assert.match(JSON.stringify([t.note, t.handoff?.note]), /lint: \.\/apps\/a\.ts/);
  } finally {
    await rmRetry(root);
  }
});

test("inbox run: a repo map the agent rewrote outside its paths does not hold the work back", async () => {
  const { root, repo } = await setup({ "c-20261119-07": TASK("c-20261119-07") });
  writeFileSync(join(repo, "package.json"), JSON.stringify({ scripts: { "inbox:generate": "node gen.mjs" } }));
  writeFileSync(join(repo, "pnpm-lock.yaml"), "");
  writeFileSync(join(repo, "eslint.config.js"), "export default [];\n");
  await sh(repo, "add", "-A");
  await sh(repo, "commit", "-q", "-m", "scripts");
  await sh(repo, "push", "-q", "origin", "main");
  const ran: string[] = [];
  const run: RunCmd = async (cwd, args) => {
    if (args[0] === "git") return git(cwd, args.slice(1));
    ran.push(args.join(" "));
    if (args.includes("inbox:generate")) {
      mkdirSync(join(cwd, "docs"), { recursive: true });
      writeFileSync(join(cwd, "docs", "REPO_MAP.md"), "map\n");
      return { code: 0, out: "" };
    }
    return args.includes("eslint") ? { code: 1, out: `${cwd}/apps/a.ts\n  1:1  error  unused\n` } : { code: 0, out: "" };
  };
  const { inbox } = await inboxFor(repo, root, { "apps/a.ts": "export const a = 2;\n", "docs/REPO_MAP.md": "rewritten by the agent\n" }, { prompts: 0 }, undefined, undefined, run);
  try {
    await inbox.sync();
    await inbox.run("c-20261119-07", { here: true });
    const t = await settle(inbox, "c-20261119-07");
    assert.equal(t.checks?.find((c) => c.name === "paths")?.ok, true);
    assert.equal(t.checks?.find((c) => c.name === "left out"), undefined);
    assert.ok(t.files?.some((f) => f.path === "apps/a.ts"));
  } finally {
    await rmRetry(root);
  }
});

test("an old worktreeCleanup=false no longer keeps the sweep off", async () => {
  const root = mkdtempSync(join(tmpdir(), "kesher-inbox-"));
  mkdirSync(join(root, ".git"));
  const calls: string[][] = [];
  const spy = async (_cwd: string, args: string[]) => (calls.push(args), { code: 0, out: "" });
  const settings = { repo: root, worktreeCleanup: false };
  const inbox = new TaskInbox({ settings: () => settings, file: join(root, "inbox.json"), git: spy, run: spy, startAgent: () => Promise.reject(new Error("no")), notify: () => undefined, busy: async () => ({ free: true, reasons: [] }) });
  await inbox.sweepWorktreesOnce();
  assert.ok(calls.length > 0, "the sweep asks git");
});

test("a damaged queue file is copied aside before anything writes over it", async () => {
  const root = mkdtempSync(join(tmpdir(), "inbox-damaged-"));
  try {
    const file = join(root, "inbox.json");
    writeFileSync(file, "{ half");
    const none = () => Promise.reject(new Error("no"));
    const inbox = new TaskInbox({ settings: () => ({ dailyCap: 2 }), file, git: none, run: none, startAgent: none, notify: () => undefined, busy: async () => ({ free: true, reasons: [] }), now: () => 1000, approvalMs: 1000 });
    await inbox.failures(7);
    const aside = readdirSync(root).filter((n) => n.startsWith("inbox.json.damaged-"));
    assert.equal(aside.length, 1);
    assert.equal(readFileSync(join(root, aside[0]!), "utf8"), "{ half");
  } finally {
    await rmRetry(root);
  }
});

test("inbox run: one harmless file outside the allowed paths is left out of the commit and named; the rest is pushed", async () => {
  const id = "c-20261230-02";
  const { root, origin, repo } = await setup({ [id]: TASK(id) });
  const { inbox } = await inboxFor(repo, root, { "apps/a.ts": "export const a = 4;\n", "notes/plan.md": "my plan\n" }, { prompts: 0 });
  try {
    await inbox.sync();
    await inbox.run(id, { here: true });
    const t = await settle(inbox, id);
    assert.equal(t.status, "partial", t.note);
    assert.equal(t.pushed, true, t.note);
    assert.ok(t.branch.endsWith("-partial"));
    assert.match(t.note ?? "", /Not committed \(outside the allowed paths\).*notes\/plan\.md/);
    assert.equal(await sh(origin, "diff", "--name-only", `main...${t.branch}`).then((s) => s.trim()), "apps/a.ts");
  } finally {
    await rmRetry(root);
  }
});

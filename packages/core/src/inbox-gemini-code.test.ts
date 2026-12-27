import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GEMINI_CODE_DEFAULTS, failoverBlock, safeForTrainingProvider, type ExecutorRoom, type FailoverTask } from "@kesher/shared";
import { TaskInbox, type RunCmd, type TaskInboxDeps } from "./inbox-runner.js";
import { rmRetry } from "./test-util.js";

/**
 * The `gemini-code` executor (the user's free Gemini key running S/M code tasks through the OpenCode Go runner path):
 * who may go there, the 429 back-off with the hand-over, and that the key never leaves the provider.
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

/** A task file: low risk and a path limit by default (what a free, training-prone service may take). */
const TASK = (id: string, executor: string, extra = "", goal = 'Add a "Clear all" button.') => `---
id: ${id}
title: Add a clear button ${id}
executor: ${executor}
risk: low
size: S
allowed_paths: [apps/**]
check: git status
max_files: 5
${extra}---

## Goal
${goal}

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

/** A fake coder with a ready Gemini connection holding a canary key; it records every run's options. */
const CANARY = "AIzaSyCANARYKEY0123456789abcdefghijkl";
function fakeCoder(o: { fail?: (model: string) => Error | undefined; geminiReady?: boolean } = {}) {
  const runs: Array<{ model: string; title: string; prompt: string; keys: string[]; thinking?: string }> = [];
  // The connection's key lives only in this closure (as in the provider registry); nothing the inbox sees carries it.
  const key = CANARY;
  const coder: NonNullable<TaskInboxDeps["coder"]> = {
    ready: () => true,
    models: async () => ["opencode-go/mimo-v2.6-flash", "opencode-go/mimo-v2.6-pro"],
    free: { gemini: { ready: () => o.geminiReady ?? !!key, models: async () => ["gemini/gemini-2.5-flash"] } },
    run: async (opts) => {
      runs.push({ model: opts.model, title: opts.title, prompt: opts.prompt, keys: Object.keys(opts), ...(opts.thinking ? { thinking: opts.thinking } : {}) });
      const err = o.fail?.(opts.model);
      if (err) throw err;
      opts.onStep(2);
      writeFileSync(join(opts.worktree, "apps", "a.ts"), `export const a = ${runs.length + 1};\n`);
      return { text: "Changed apps/a.ts. Checked with git status." };
    },
  };
  return { coder, runs };
}

function inboxFor(repo: string, root: string, coder: TaskInboxDeps["coder"], settings: Record<string, unknown> = {}) {
  const notes: string[] = [];
  const inbox = new TaskInbox({
    settings: () => ({ enabled: true, repo, branch: "kesher-inbox", dailyCap: 10, ...settings, failover: { askFirst: false, ...(settings.failover as object | undefined) },
      // Training services are off on a new install: these tests turn them on.
      opencode: { freeTrainingOk: true, ...(settings.opencode as object | undefined) } as object as never,
      geminiCode: { freeTrainingOk: true, ...(settings.geminiCode as object | undefined) } as object as never }),
    file: join(root, "inbox.json"),
    git,
    run: async (cwd, args) => (args[0] === "git" ? git(cwd, args.slice(1)) : { code: 1, out: "not in tests" }),
    startAgent: () => Promise.reject(new Error("Antigravity must not start here")),
    notify: (t, b) => void notes.push(`${t} ${b}`),
    busy: async () => ({ free: true, reasons: [] }),
    ...(coder ? { coder } : {}),
  });
  return { inbox, notes };
}

/** Every file under a folder, as one text (for "the key is nowhere"). */
function allText(dir: string): string {
  let out = "";
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === ".git") continue;
    const p = join(dir, e.name);
    out += e.isDirectory() ? allText(p) : `${p}\n${readFileSync(p, "utf8")}\n`;
  }
  return out;
}

const room = (extra: Partial<ExecutorRoom> = {}): ExecutorRoom => ({ open: true, training: true, maxSize: "M", ...extra });
const task = (extra: Partial<FailoverTask> = {}): FailoverTask => ({ kind: "code", size: "S", risk: "low", status: "waiting", executor: "auto", runBy: "antigravity", relayOk: true, trainOk: true, sensitive: false, ...extra });

test("gemini-code selection: S and M safe tasks only; never L, research, private or medium-risk ones", () => {
  assert.equal(failoverBlock(task(), "gemini-code", room()), undefined);
  assert.equal(failoverBlock(task({ size: "M" }), "gemini-code", room()), undefined);
  assert.match(failoverBlock(task({ size: "L" }), "gemini-code", room()) ?? "", /takes only/);
  assert.match(failoverBlock(task({ kind: "research" }), "gemini-code", room()) ?? "", /does not take research/);
  assert.match(failoverBlock(task({ trainOk: false }), "gemini-code", room()) ?? "", /may train/);
  assert.match(failoverBlock(task({ sensitive: true }), "gemini-code", room()) ?? "", /security/);
  const base = { kind: "code", risk: "low", allowedPaths: ["apps/**"], title: "Add a button", goal: "Add a clear button." };
  assert.equal(safeForTrainingProvider({ ...base, size: "M" }, ["S", "M"]).ok, true);
  assert.equal(safeForTrainingProvider({ ...base, size: "M" }).ok, false, "the default stays S only");
  assert.equal(safeForTrainingProvider({ ...base, size: "L" }, ["S", "M"]).ok, false);
  assert.equal(safeForTrainingProvider({ ...base, size: "S", risk: "medium" }, ["S", "M"]).ok, false);
  assert.equal(safeForTrainingProvider({ ...base, size: "S", goal: "Rotate the API token." }, ["S", "M"]).ok, false);
  assert.equal(GEMINI_CODE_DEFAULTS.enabled, true);
  assert.equal(GEMINI_CODE_DEFAULTS.dailyCap, 30);
  assert.match(GEMINI_CODE_DEFAULTS.model, /^gemini\/gemini-.*flash/);
});

test("gemini-code: a safe S task runs on the Gemini model on a gcode/* branch, counted on its own; an M task too; a private or L task never goes there", async () => {
  const { root, repo } = await setup({
    "c-20261201-01": TASK("c-20261201-01", "gemini-code"),
    "c-20261201-02": TASK("c-20261201-02", "gemini-code", "").replace("size: S", "size: M"),
    "c-20261201-03": TASK("c-20261201-03", "gemini-code", "", "Rotate the API token."),
    "c-20261201-04": TASK("c-20261201-04", "gemini-code").replace("size: S", "size: L"),
  });
  const { coder, runs } = fakeCoder();
  const { inbox } = inboxFor(repo, root, coder, { failover: { enabled: false } });
  try {
    await inbox.sync();
    await assert.rejects(inbox.reassign("c-20261201-03", "gemini-code"), /Not for Gemini code/);
    await assert.rejects(inbox.reassign("c-20261201-04", "gemini-code"), /Not for Gemini code/);
    await inbox.pumpGeminiCode();
    await inbox.idle();
    for (const id of ["c-20261201-01", "c-20261201-02"]) {
      const t = await inbox.task(id);
      assert.equal(t.status, "done", id);
      assert.equal(t.runBy, "gemini-code");
      assert.match(t.branch, /^gcode\//);
      assert.match(t.modelUsed ?? "", /gemini-2\.5-flash/);
    }
    // No setting saved: the cheap reasoning level.
    assert.ok(runs.length > 0 && runs.every((r) => r.thinking === "low"));
    // The private and the L task never reached the model.
    assert.ok(runs.every((r) => !/c-20261201-0[34]/.test(r.title)));
    assert.equal((await inbox.task("c-20261201-03")).status, "failed");
    assert.match((await inbox.task("c-20261201-03")).note ?? "", /Not sent to Gemini code/);
    // Too large for Gemini code: handed to Claude instead of waiting (r-20261203-71); no Claude Code here, so Claude's own agent.
    const big = await inbox.task("c-20261201-04");
    assert.deepEqual([big.runBy, big.executor, big.status, big.movedFrom?.from], ["opus", "opus", "waiting", "gemini-code"]);
    assert.match(big.note ?? "", /Moved to Claude's own agent: too large for Gemini code \(it takes S and M tasks only\)/);
    const st = await inbox.state(true);
    assert.equal(st.geminiCode?.used, 2);
    assert.equal(st.opencode?.used, 0);
  } finally {
    await rmRetry(root);
  }
});

test("gemini-code: a 429 blocks the model until its reset and hands the task to the next executor; the cap and 'off' keep tasks off it", async () => {
  const { root, repo } = await setup({ "c-20261201-11": TASK("c-20261201-11", "gemini-code"), "c-20261201-12": TASK("c-20261201-12", "gemini-code", "only_this: true\n") });
  const busy = Object.assign(new Error("429 Too Many Requests: quota exceeded"), { retryAfterMs: 3_600_000 });
  const { coder, runs } = fakeCoder({ fail: (m) => (m.startsWith("gemini/") ? busy : undefined) });
  const { inbox } = inboxFor(repo, root, coder, { opencode: { enabled: true, useFree: false, useRelay: false, dailyCap: 60 } });
  try {
    await inbox.sync();
    await inbox.pumpGeminiCode();
    await inbox.pumpOpencode();
    await inbox.idle();
    const st = await inbox.state(true);
    assert.ok((st.geminiCode?.until ?? 0) > Date.now(), "the model is blocked until the reset");
    // The first task went to OpenCode Go with quota left and ended there; Gemini was tried once for it, not again.
    const moved = await inbox.task("c-20261201-11");
    assert.deepEqual([moved.runBy, moved.movedFrom?.from, moved.status], ["opencode", "gemini-code", "done"]);
    assert.ok((moved.movedFrom?.back ?? 0) > Date.now());
    assert.equal(runs.filter((r) => r.model.startsWith("gemini/")).length, 1, "the blocked model is not tried again");
    // "Only this executor" waits for Gemini instead of moving.
    const pinned = await inbox.task("c-20261201-12");
    assert.deepEqual([pinned.runBy, pinned.status], ["gemini-code", "deferred-quota"]);
    assert.ok((pinned.retryAt ?? 0) > Date.now());
  } finally {
    await rmRetry(root);
  }
});

test("gemini-code: off or at its cap, a task waits with a note (nothing is sent); with no Gemini key it waits too", async () => {
  const { root, repo } = await setup({ "c-20261201-21": TASK("c-20261201-21", "gemini-code") });
  const { coder, runs } = fakeCoder({ geminiReady: false });
  const { inbox } = inboxFor(repo, root, coder, { failover: { enabled: false } });
  try {
    await inbox.sync();
    await inbox.pumpGeminiCode();
    await inbox.idle();
    assert.equal(runs.length, 0);
    assert.match((await inbox.task("c-20261201-21")).note ?? "", /Gemini connection/);
  } finally {
    await rmRetry(root);
  }
  const b = await setup({ "c-20261201-22": TASK("c-20261201-22", "gemini-code") });
  const off = fakeCoder();
  const second = inboxFor(b.repo, b.root, off.coder, { failover: { enabled: false }, geminiCode: { enabled: true, model: "gemini/gemini-2.5-flash", dailyCap: 0 } });
  try {
    await second.inbox.sync();
    await second.inbox.pumpGeminiCode();
    await second.inbox.idle();
    assert.equal(off.runs.length, 0);
    assert.match((await second.inbox.task("c-20261201-22")).note ?? "", /limit of 0 Gemini code tasks/);
  } finally {
    await rmRetry(b.root);
  }
});

test("gemini-code: the key is never in the run's options, the prompt, the task notes, the saved state or any file the inbox wrote", async () => {
  const { root, repo } = await setup({ "c-20261201-31": TASK("c-20261201-31", "gemini-code") });
  const { coder, runs } = fakeCoder();
  const { inbox, notes } = inboxFor(repo, root, coder, { failover: { enabled: false } });
  try {
    await inbox.sync();
    await inbox.pumpGeminiCode();
    await inbox.idle();
    assert.equal(runs.length, 1);
    const r = runs[0]!;
    assert.ok(!r.keys.some((k) => /key|token|secret|env|auth/i.test(k)), `run options: ${r.keys.join(",")}`);
    assert.ok(!r.prompt.includes(CANARY) && !r.title.includes(CANARY));
    const t = await inbox.task("c-20261201-31");
    assert.ok(!JSON.stringify(t).includes(CANARY));
    assert.ok(!notes.join("\n").includes(CANARY));
    assert.ok(!JSON.stringify(await inbox.state(true)).includes(CANARY));
    assert.ok(!allText(root).includes(CANARY), "no file under the test folder holds the key");
  } finally {
    await rmRetry(root);
  }
});

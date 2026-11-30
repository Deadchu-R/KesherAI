import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KNOWN_MODELS, RELAY_PIN, isFreeOpencodeModel, OPENCODE_DEFAULTS, opencodeFreeFirst, opencodeFreeModel, opencodeModelFor, opencodeModelOrder } from "@kesher/shared";
import { inboxSnapshot } from "./agent-activity.js";
import { UsageLog } from "./usage-log.js";
import { OPENCODE_LIMIT_MS, TaskInbox, type RunCmd, type TaskInboxDeps } from "./inbox-runner.js";
import { taskSize } from "./task-inbox.js";

/**
 * The `opencode` executor (OpenCode Go, the flat coding plan): routing while Antigravity is out, the model by size,
 * its daily cap, the 429 back-off and "no key, not used". A local bare repo and a fake coder stand in for GitHub and
 * the code chat.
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

/** How many times a test inbox tried to start Antigravity (it must stay 0 without the user's Run answer). */
let agyStarts = 0;

function inboxFor(repo: string, root: string, coder: TaskInboxDeps["coder"], settings: Record<string, unknown> = {}, now = () => Date.now(), extra: Partial<TaskInboxDeps> = {}) {
  const notes: string[] = [];
  const inbox = new TaskInbox({
    settings: () => ({ enabled: true, repo, branch: "kesher-inbox", dailyCap: 10, ...settings }), // read each time: a test may change `settings`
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
async function syncAndRun(inbox: TaskInbox): Promise<void> {
  await inbox.sync();
  await inbox.pumpOpencode();
  await inbox.idle();
}

test("opencode: the model by size (S cheap, M/L strong; a task's own OpenCode Go model wins)", () => {
  const s = { small: "opencode-go/mimo-v2.6-flash", strong: "opencode-go/mimo-v2.6-pro" };
  assert.equal(opencodeModelFor({ size: "S" }, s), "opencode-go/mimo-v2.6-flash");
  assert.equal(opencodeModelFor({ size: "M" }, s), "opencode-go/mimo-v2.6-pro");
  assert.equal(opencodeModelFor({ size: "L" }, s), "opencode-go/mimo-v2.6-pro");
  assert.equal(opencodeModelFor({ size: "S", model: "opencode-go/minimax-m3" }, s), "opencode-go/minimax-m3");
  // An Antigravity model name in the task does not leak into OpenCode Go.
  assert.equal(opencodeModelFor({ size: "S", model: "Claude Opus 4.6 (Thinking)" }, s), "opencode-go/mimo-v2.6-flash");
  assert.equal(opencodeModelFor({}, { small: "", strong: "" }), OPENCODE_DEFAULTS.strong);
  // No size in the file: guessed from the limits.
  assert.equal(taskSize({ maxFiles: 2, risk: "low" }), "S");
  assert.equal(taskSize({ maxFiles: 10, risk: "low" }), "M");
  assert.equal(taskSize({ maxFiles: 40, risk: "medium" }), "L");
});

test("opencode: an explicit task runs by itself on its size's model, on an ocgo/* branch, checked, pushed and shown", async () => {
  const { root, repo } = await setup({ "c-20261122-01": TASK("c-20261122-01", "opencode", "size: S\n"), "c-20261122-02": TASK("c-20261122-02", "opencode", "size: M\n") });
  const { coder, runs } = fakeCoder();
  const { inbox, notes } = inboxFor(repo, root, coder);
  try {
    await syncAndRun(inbox);
    const a = await inbox.task("c-20261122-01");
    const b = await inbox.task("c-20261122-02");
    assert.deepEqual(runs.map((r) => r.model), ["opencode-go/mimo-v2.6-flash", "opencode-go/mimo-v2.6-pro"]);
    assert.deepEqual([a.runBy, a.status, a.modelUsed, a.pushed, a.steps], ["opencode", "done", "OpenCode Go · mimo-v2.6-flash", true, 2]);
    assert.match(a.branch, /^ocgo\/c-20261122-01-/);
    assert.equal(b.modelUsed, "OpenCode Go · mimo-v2.6-pro");
    // The branch is on origin (never main), committed as KesherAI.
    assert.match(await sh(repo, "ls-remote", "origin", a.branch), /refs\/heads\/ocgo\//);
    assert.match(await sh(repo, "log", "-1", "--format=%an %B", `origin/${a.branch}`).catch(async () => (await sh(repo, "fetch", "-q", "origin", a.branch), sh(repo, "log", "-1", "--format=%B", "FETCH_HEAD"))), /run by OpenCode Go \(OpenCode Go · mimo-v2\.6-flash\)/);
    // Hebrew notes when it starts and ends.
    assert.ok(notes.some((n) => n.startsWith("◈ OpenCode Go התחיל משימה")), notes.join("\n"));
    assert.ok(notes.some((n) => n.startsWith("✓ OpenCode Go סיים משימה")), notes.join("\n"));
    // The hub's Agents page: the task inbox's run, with its model.
    const snap = inboxSnapshot(a, undefined, "asks");
    assert.deepEqual([snap?.source, snap?.model, snap?.state], ["inbox", "OpenCode Go · mimo-v2.6-flash", "done"]);
    const st = await inbox.state(true);
    assert.deepEqual([st.opencode?.ready, st.opencode?.used, st.opencode?.models.length], [true, 2, 2]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("opencode: auto routing gives S/M code tasks to OpenCode Go only while Antigravity is out (L stays)", async () => {
  const tasks = { "c-20261122-03": TASK("c-20261122-03", "auto"), "c-20261122-04": TASK("c-20261122-04", "auto", "size: L\n") };
  // Antigravity has room: an auto code task still goes to OpenCode Go, which runs by itself (Roee, 26.11).
  {
    const { root, repo } = await setup(tasks);
    const { coder } = fakeCoder();
    const { inbox } = inboxFor(repo, root, coder, { dailyCap: 10 });
    try {
      await syncAndRun(inbox);
      assert.equal((await inbox.task("c-20261122-03")).runBy, "opencode", "auto code runs by itself (26.11)");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  // Antigravity's daily cap is spent: the M task goes to OpenCode Go and runs; the L one stays for Antigravity/Claude.
  {
    const { root, repo } = await setup(tasks);
    const { coder, runs } = fakeCoder();
    const { inbox } = inboxFor(repo, root, coder, { dailyCap: 0 });
    try {
      await syncAndRun(inbox);
      const t = await inbox.task("c-20261122-03");
      assert.deepEqual([t.runBy, t.status], ["opencode", "done"]);
      assert.equal((await inbox.task("c-20261122-04")).runBy, "antigravity");
      assert.deepEqual(runs.map((r) => r.model), ["opencode-go/mimo-v2.6-pro"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  // Antigravity out but OpenCode Go turned off: nothing goes there.
  {
    const { root, repo } = await setup(tasks);
    const { coder, runs } = fakeCoder();
    const { inbox } = inboxFor(repo, root, coder, { dailyCap: 0, opencode: { enabled: false } });
    try {
      await syncAndRun(inbox);
      assert.equal((await inbox.task("c-20261122-03")).runBy, "antigravity");
      assert.equal(runs.length, 0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("opencode: no key, not used (auto stays with Antigravity; an explicit task waits with a note)", async () => {
  const { root, repo } = await setup({ "c-20261122-05": TASK("c-20261122-05", "auto"), "c-20261122-06": TASK("c-20261122-06", "opencode") });
  const { coder, runs } = fakeCoder({ ready: false });
  const { inbox } = inboxFor(repo, root, coder, { dailyCap: 0 });
  try {
    await syncAndRun(inbox);
    assert.equal((await inbox.task("c-20261122-05")).runBy, "antigravity");
    const t = await inbox.task("c-20261122-06");
    assert.deepEqual([t.runBy, t.status], ["opencode", "waiting"]);
    assert.match(t.note ?? "", /Waiting for the OpenCode Go connection/);
    assert.equal(runs.length, 0);
    assert.equal((await inbox.state(true)).opencode?.ready, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("opencode: its daily cap holds the rest of the line", async () => {
  const { root, repo } = await setup({ "c-20261122-07": TASK("c-20261122-07", "opencode"), "c-20261122-08": TASK("c-20261122-08", "opencode") });
  const { coder, runs } = fakeCoder();
  const { inbox } = inboxFor(repo, root, coder, { opencode: { dailyCap: 1 } });
  try {
    await syncAndRun(inbox);
    assert.equal(runs.length, 1);
    const second = await inbox.task("c-20261122-08");
    assert.equal(second.status, "waiting");
    assert.match(second.note ?? "", /Today's limit of 1 OpenCode Go tasks/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("opencode: a 429 marks it out until Retry-After (else 5 hours) and stops feeding it; it goes again after", async () => {
  const { root, repo } = await setup({ "c-20261122-09": TASK("c-20261122-09", "opencode"), "c-20261122-10": TASK("c-20261122-10", "opencode") });
  let now = 1_800_000_000_000;
  let fail: Error | undefined = Object.assign(new Error("POST https://opencode.ai/zen/go/v1/chat/completions → 429 Too Many Requests: usage limit reached"), { rateHeaders: { "retry-after": "600" } });
  const { coder, runs } = fakeCoder({ fail: () => fail });
  const { inbox, notes } = inboxFor(repo, root, coder, {}, () => now);
  try {
    await syncAndRun(inbox);
    // Each 429 blocks only its model; the task went on through all four (two tries a run) before the family was out.
    assert.equal(runs.length, 4);
    const t = await inbox.task("c-20261122-09");
    assert.equal(t.status, "deferred-quota");
    assert.match(t.note ?? "", /OpenCode Go limit reached until/);
    assert.ok(notes.some((n) => n.startsWith("⏸ OpenCode Go הגיע למגבלה")), notes.join("\n"));
    assert.equal((await inbox.state(true)).opencode?.until, now + 600_000);
    // The second task is not fed to it while the limit holds.
    assert.equal((await inbox.task("c-20261122-10")).status, "waiting");
    await inbox.pumpOpencode();
    assert.equal(runs.length, 4);
    // After the reset both go, in order.
    fail = undefined;
    now += 601_000;
    await inbox.pumpOpencode();
    assert.deepEqual([(await inbox.task("c-20261122-09")).status, (await inbox.task("c-20261122-10")).status], ["done", "done"]);
    // A 429 that does not say how long: 5 hours.
    await syncAndRun(inbox);
    const later = await inbox.add({ title: "One more", goal: "Do it.", executor: "opencode", check: "git status" });
    fail = new Error("429 rate limit");
    await inbox.pumpOpencode();
    assert.equal((await inbox.task(later.id)).status, "deferred-quota");
    assert.equal((await inbox.state(true)).opencode?.until, now + OPENCODE_LIMIT_MS);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("opencode: a 429 blocks only that model; the task goes once more on the next free one", async () => {
  const { root, repo } = await setup({ "c-20261122-11": TASK("c-20261122-11", "opencode"), "c-20261122-12": TASK("c-20261122-12", "opencode") });
  const now = 1_800_000_000_000;
  const { coder, runs } = fakeCoder({ fail: () => (runs.length === 1 ? Object.assign(new Error("429 usage limit reached"), { rateHeaders: { "retry-after": "900" } }) : undefined) });
  const { inbox } = inboxFor(repo, root, coder, {}, () => now);
  try {
    await syncAndRun(inbox);
    // The first task: strong (pro) answered 429, flash took it over and finished it.
    assert.deepEqual(runs.slice(0, 2).map((r) => r.model), ["opencode-go/mimo-v2.6-pro", "opencode-go/mimo-v2.6-flash"]);
    const t = await inbox.task("c-20261122-11");
    assert.equal(t.status, "done");
    assert.match(t.modelUsed ?? "", /mimo-v2\.6-flash/);
    // The family is not blocked: only pro is cooling (900 s); the next task starts on the next free model.
    const st = (await inbox.state(true)).opencode;
    assert.equal(st?.until, undefined);
    assert.deepEqual(st?.cooldowns, { "opencode-go/mimo-v2.6-pro": now + 900_000 });
    assert.equal(runs[2]?.model, "opencode-go/mimo-v2.6-flash");
    assert.equal((await inbox.task("c-20261122-12")).status, "done");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("opencode: the fallback order and the free-model pick (kimi only when configured)", () => {
  const def = opencodeModelOrder(OPENCODE_DEFAULTS);
  assert.deepEqual(def, ["opencode-go/mimo-v2.6-flash", "opencode-go/mimo-v2.6-pro", "opencode-go/deepseek-v4.1-flash", "opencode-go/glm-5.3"]);
  assert.ok(!def.some((m) => m.includes("kimi")));
  // Configured small/strong come first, kimi included when the user chose it.
  assert.deepEqual(opencodeModelOrder({ small: "opencode-go/kimi-k3", strong: "opencode-go/glm-5.3" }).slice(0, 3), ["opencode-go/kimi-k3", "opencode-go/glm-5.3", "opencode-go/mimo-v2.6-flash"]);
  const now = 1000;
  assert.equal(opencodeFreeModel(def, {}, now, "opencode-go/mimo-v2.6-pro"), "opencode-go/mimo-v2.6-pro");
  assert.equal(opencodeFreeModel(def, { "opencode-go/mimo-v2.6-pro": 2000 }, now, "opencode-go/mimo-v2.6-pro"), "opencode-go/mimo-v2.6-flash");
  // An expired cooldown is free again; a skipped model is never returned; all cooling: undefined.
  assert.equal(opencodeFreeModel(def, { "opencode-go/mimo-v2.6-pro": 999 }, now, "opencode-go/mimo-v2.6-pro"), "opencode-go/mimo-v2.6-pro");
  assert.equal(opencodeFreeModel(def, {}, now, undefined, ["opencode-go/mimo-v2.6-flash"]), "opencode-go/mimo-v2.6-pro");
  assert.equal(opencodeFreeModel(def, Object.fromEntries(def.map((m) => [m, 5000])), now), undefined);
});

test("opencode: the research loop fills the gap while Antigravity is out (M tasks; lead tasks stay)", async () => {
  const report = ["# Report", "", "## Tasks", "- **A1** — Add a sort button: Size M, who AGY.", "- **A2** — Rewrite the sync engine: Size L, who LEAD.", ""].join("\n");
  const { root, repo } = await setup({}, report);
  const { coder, runs } = fakeCoder();
  // Handoff off: this test is about the loop (a partial run would be handed on, see the handoff test).
  const { inbox } = inboxFor(repo, root, coder, { dailyCap: 0, handoff: false });
  try {
    await syncAndRun(inbox);
    const tasks = await inbox.list();
    const made = tasks.find((t) => t.title.includes("sort button"));
    // Its check (typecheck and lint) cannot run in the test, so the work is kept as partial: it ran all the same.
    assert.deepEqual([made?.runBy, made?.size, made?.status], ["opencode", "M", "partial"]);
    assert.ok(!tasks.some((t) => t.title.includes("sync engine")));
    assert.deepEqual(runs.map((r) => r.model), ["opencode-go/mimo-v2.6-pro"]);
    assert.equal(inbox.researchBacklog().lead.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("opencode: the plan's free models go first and do not count toward the daily cap", async () => {
  const { root, repo } = await setup({ "c-20261122-21": TASK("c-20261122-21", "opencode", "size: S\n"), "c-20261122-22": TASK("c-20261122-22", "opencode", "size: S\n") });
  const listed = ["opencode-go/beam-free", "opencode-go/mimo-v2.6-flash", "opencode-go/mimo-v2.6-pro"];
  const { coder, runs } = fakeCoder({ listed });
  const { inbox } = inboxFor(repo, root, coder, { opencode: { dailyCap: 1 } });
  try {
    await inbox.state(true); // asks the connection for its models, as the settings card does
    await syncAndRun(inbox);
    // Both ran on Beam Free, past a cap of 1: free runs cost nothing.
    assert.deepEqual(runs.map((r) => r.model), ["opencode-go/beam-free", "opencode-go/beam-free"]);
    assert.equal((await inbox.state(true)).opencode?.used, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("opencode: free models are only those the connection lists, and off with useFree false", () => {
  assert.deepEqual(opencodeFreeFirst({}, ["opencode-go/beam-free", "opencode-go/glm-5.3"]), ["opencode-go/beam-free"]);
  assert.deepEqual(opencodeFreeFirst({ useFree: false }, ["opencode-go/beam-free"]), []);
  assert.deepEqual(opencodeFreeFirst({}, []), []);
  // Contributor models share data: free, but only with the training setting and a safe task (see the free-services tests).
  assert.equal(isFreeOpencodeModel("opencode-go/iceman-contributor-free"), true);
  assert.equal(isFreeOpencodeModel("opencode-go/mimo-v2.6-flash"), false);
});

// ---- the work loop (work-loop.ts, a-20261122-05): the same harness, with a fake clock ----

test("work loop: with a free OpenCode Go model open, Antigravity's line takes 3 and the next S/M tasks go to OpenCode Go", async () => {
  const report = ["# Report", "", "## Tasks", ...[1, 2, 3, 4, 5].map((n) => `- **A${n}** — Add the ${["sort", "filter", "export", "import", "search"][n - 1]} button number ${n}: Size M, who AGY.`), ""].join("\n");
  const { root, repo } = await setup({}, report);
  const { coder, runs } = fakeCoder({ listed: ["opencode-go/beam-free", "opencode-go/mimo-v2.6-pro"] });
  const { inbox } = inboxFor(repo, root, coder);
  try {
    await inbox.state(true); // the connection's models, as the settings card asks
    await syncAndRun(inbox);
    const tasks = await inbox.list();
    // The test has no Antigravity (its start fails), so only the counts are checked: 3 made for its line.
    assert.equal(tasks.filter((t) => t.runBy === "antigravity").length, 3, "Antigravity's line is filled to 3");
    assert.equal(tasks.filter((t) => t.runBy === "opencode").length, 2, "the rest went to OpenCode Go's free model");
    assert.ok(runs.every((r) => r.model === "opencode-go/beam-free"));
    assert.equal((await inbox.state(true)).loop?.state, "running");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("work loop: an empty backlog offers the standing task (once a day, with the loop focus) and the 21:00 summary comes once", async () => {
  const day = (h: number, d = 23) => new Date(2026, 10, d, h, 5).getTime();
  let now = day(9);
  const { root, repo } = await setup({ "c-20261122-16": TASK("c-20261122-16", "antigravity", "kind: research\n") });
  const { inbox, notes } = inboxFor(repo, root, undefined, {}, () => now);
  try {
    await inbox.sync();
    await inbox.skip("c-20261122-16", "The template ran before."); // the template's own run is over
    await inbox.loopTick();
    const copy = (await inbox.list()).find((t) => t.standing && !t.standingOf);
    assert.ok(copy, "a standing copy was made");
    assert.match((await inbox.task(copy.id)).goal, /Loop focus[\s\S]*INDEX\.md[\s\S]*co-developer/);
    // Offered, not started: "Run this task in Antigravity?" on the PC and the phone; Run is the user's tap.
    assert.equal(copy.status, "waiting");
    assert.ok(copy.runAsk, "asked");
    assert.equal(inbox.queues().antigravity.length, 0);
    assert.equal(notes.filter((n) => n.startsWith("✦ Run this task in Antigravity?") && n.includes(copy.id)).length, 1);
    await inbox.loopTick();
    assert.equal((await inbox.list()).filter((t) => t.standing && !t.standingOf).length, 1, "not a second one");
    assert.equal(notes.filter((n) => n.startsWith("✦ Run this task in Antigravity?") && n.includes(copy.id)).length, 1, "asked once today");
    assert.ok(!notes.some((n) => n.includes("סיכום יומי")), "no summary before 21:00");
    now = day(21);
    await inbox.loopTick();
    await inbox.loopTick();
    assert.equal(notes.filter((n) => n.includes("סיכום יומי")).length, 1, "one summary at 21:00");
    assert.match(notes.find((n) => n.includes("סיכום יומי")) ?? "", /0 done, 0 failed/);
    assert.equal((await inbox.state(true)).loop?.state, "running");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("work loop: research tasks for Antigravity wait; one Run? ask at a time, never a start (sync, loop ticks, a free slot)", async () => {
  const report = ["# Report", "", "## Tasks", ...[1, 2, 3].map((n) => `- **A${n}** — Add the ${["sort", "filter", "export"][n - 1]} button number ${n}: Size M, who AGY.`), ""].join("\n");
  const { root, repo } = await setup({}, report);
  const { inbox, notes } = inboxFor(repo, root, undefined, {});
  agyStarts = 0;
  try {
    await inbox.sync();
    for (let i = 0; i < 3; i++) {
      await inbox.loopTick();
      await inbox.pump();
      await inbox.idle();
    }
    const agy = (await inbox.list()).filter((t) => t.runBy === "antigravity" && !t.standing);
    assert.equal(agy.length, 3);
    assert.equal(agyStarts, 0, "Antigravity was never started");
    assert.ok(agy.every((t) => t.status === "waiting"), "every one waits for the user's Run");
    assert.equal(inbox.queues().antigravity.length, 0, "the loop puts nothing in Antigravity's line");
    assert.equal(agy.filter((t) => t.runAsk).length, 1, "one ask at a time, the first in line");
    assert.equal(notes.filter((n) => n.startsWith("✦ Run this task in Antigravity?")).length, 1);
    // The ask is the user's way in: Run answers it, and then (and only then) Antigravity starts.
    const ask = inbox.openAsks()[0]!.ask;
    await inbox.answerRun(ask.requestId, "allow", "pc").catch(() => undefined);
    assert.equal(agyStarts, 1, "started only by the answer");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("opencode: a free model that changes nothing hands the task to a paid model, which counts", async () => {
  const { root, repo } = await setup({ "c-20261122-23": TASK("c-20261122-23", "opencode", "size: S\n") });
  const { coder, runs } = fakeCoder({ listed: ["opencode-go/beam-free", "opencode-go/mimo-v2.6-flash"], idle: (m) => m === "opencode-go/beam-free" });
  const { inbox } = inboxFor(repo, root, coder, { opencode: { dailyCap: 5 } });
  try {
    await inbox.state(true);
    await syncAndRun(inbox);
    assert.deepEqual(runs.map((r) => r.model), ["opencode-go/beam-free", "opencode-go/mimo-v2.6-flash"]);
    const t = await inbox.task("c-20261122-23");
    assert.equal(t.status, "done");
    assert.equal((await inbox.state(true)).opencode?.used, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const lowS = (id: string) => TASK(id, "opencode", "size: S\n").replace("risk: medium", "risk: low");

test("opencode: every free option failed and the paid cap is reached: the task waits (deferred-quota), it does not fail", async () => {
  const { root, repo } = await setup({ "c-20261123-31": TASK("c-20261123-31", "opencode", "size: S\n") });
  const { coder, runs } = fakeCoder({ listed: ["opencode-go/beam-free", "opencode-go/mimo-v2.6-flash"], idle: (m) => m === "opencode-go/beam-free" });
  const { inbox } = inboxFor(repo, root, coder, { opencode: { dailyCap: 0 } });
  try {
    await inbox.state(true);
    await syncAndRun(inbox);
    assert.deepEqual(runs.map((r) => r.model), ["opencode-go/beam-free"]);
    const t = await inbox.task("c-20261123-31");
    assert.equal(t.status, "deferred-quota");
    assert.match(t.note ?? "", /limit.*reached/); // the pump then holds it with its own note until a free model is open or tomorrow
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("free services: Z.ai, then OpenRouter (402 = out until tomorrow), then Mistral for a safe task; only free ids run; counted per service", async () => {
  const { root, repo } = await setup({ "c-20261123-32": lowS("c-20261123-32") });
  const { coder, runs } = fakeCoder({
    listed: ["opencode-go/mimo-v2.6-flash"],
    free: { zai: ["zai/glm-4.7-flash", "zai/glm-5-paid"], openrouter: ["openrouter/openrouter/free", "openrouter/openai/gpt-5", "openrouter/qwen/qwen3-coder:free"], mistral: ["mistral/devstral-small-latest"] },
    idle: (m) => m === "zai/glm-4.7-flash",
    fail: (m) => (m === "openrouter/openrouter/free" ? new Error("402 Payment Required: negative balance") : undefined),
  });
  const { inbox } = inboxFor(repo, root, coder, { opencode: { dailyCap: 5 } });
  try {
    await inbox.state(true);
    await syncAndRun(inbox);
    assert.deepEqual(runs.map((r) => r.model), ["zai/glm-4.7-flash", "openrouter/openrouter/free", "mistral/devstral-small-latest"]);
    assert.ok(runs.every((r) => !r.model.includes("gpt-5") && !r.model.includes("paid")));
    const t = await inbox.task("c-20261123-32");
    assert.equal(t.status, "done");
    assert.equal(t.modelUsed, "Mistral · devstral-small-latest");
    assert.equal(t.mayTrain, true);
    const st = await inbox.state(true);
    assert.equal(st.opencode?.used, 0); // free runs never count toward the paid cap
    const or = st.free?.find((f) => f.id === "openrouter");
    assert.equal(or?.limit, 50);
    assert.ok((or?.used ?? 0) >= 1 && or?.until && or.until > Date.now()); // the failed attempt counted; out until tomorrow
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("free services: a medium-risk task, an M task, or the setting off never reaches a service that may train", async () => {
  const cases: Array<[string, string, Record<string, unknown>]> = [
    ["c-20261123-33", TASK("c-20261123-33", "opencode", "size: S\n"), {}], // risk medium
    ["c-20261123-34", lowS("c-20261123-34"), { freeTrainingOk: false }],
    ["c-20261123-35", TASK("c-20261123-35", "opencode", "size: M\n").replace("risk: medium", "risk: low"), {}], // M: no free service at all
  ];
  for (const [id, text, oc] of cases) {
    const { root, repo } = await setup({ [id]: text });
    const { coder, runs } = fakeCoder({ listed: ["opencode-go/mimo-v2.6-flash", "opencode-go/mimo-v2.6-pro"], free: { mistral: ["mistral/devstral-small-latest"], "nvidia-nim": ["nvidia-nim/qwen/qwen3-coder"], gemini: ["gemini/gemini-2.5-flash"] } });
    const { inbox } = inboxFor(repo, root, coder, { opencode: { dailyCap: 5, ...oc } });
    try {
      await inbox.state(true);
      await syncAndRun(inbox);
      assert.ok(runs.length >= 1 && runs.every((r) => r.model.startsWith("opencode-go/")), `${id}: ${runs.map((r) => r.model).join()}`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("free services: a task about security stays off services that may train, but may use Z.ai", async () => {
  const text = lowS("c-20261123-36").replace("Add a clear button", "Fix the token check on the button");
  const { root, repo } = await setup({ "c-20261123-36": text });
  const { coder, runs } = fakeCoder({ listed: ["opencode-go/mimo-v2.6-flash"], free: { zai: ["zai/glm-4.7-flash"], mistral: ["mistral/devstral-small-latest"] }, idle: (m) => m === "zai/glm-4.7-flash" });
  const { inbox } = inboxFor(repo, root, coder, { opencode: { dailyCap: 5 } });
  try {
    await inbox.state(true);
    await syncAndRun(inbox);
    assert.deepEqual(runs.map((r) => r.model), ["zai/glm-4.7-flash", "opencode-go/mimo-v2.6-flash"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("privacy guard: a file the task read holds a secret, so the task leaves the service that may train for one that does not", async () => {
  const { root, repo } = await setup({ "c-20261123-37": lowS("c-20261123-37") });
  const { coder, runs } = fakeCoder({
    listed: ["opencode-go/mimo-v2.6-flash"],
    free: { gemini: ["gemini/gemini-2.5-flash"], mistral: ["mistral/devstral-small-latest"] },
    fail: (m) => (m.startsWith("gemini/") ? new Error("Privacy guard: skip. A file this run read holds 1 key or token; it is not sent to gemini.") : undefined),
  });
  const { inbox } = inboxFor(repo, root, coder, { opencode: { dailyCap: 5 } });
  try {
    await inbox.state(true);
    await syncAndRun(inbox);
    // Gemini's skip passes over Mistral (it may train too) to the plan's own model.
    assert.deepEqual(runs.map((r) => r.model), ["gemini/gemini-2.5-flash", "opencode-go/mimo-v2.6-flash"]);
    const t = await inbox.task("c-20261123-37");
    assert.equal(t.status, "done");
    assert.equal(t.mayTrain, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("opencode: queuing a waiting task moves it to the front", async () => {
  const { root, repo } = await setup({ "c-20261122-31": TASK("c-20261122-31", "opencode", "size: S\n"), "c-20261122-32": TASK("c-20261122-32", "opencode", "size: S\n") });
  const { coder, runs } = fakeCoder();
  const s: Record<string, unknown> = { paused: true };
  const { inbox } = inboxFor(repo, root, coder, s);
  try {
    await inbox.sync();
    await inbox.idle();
    await inbox.queueAdd("c-20261122-32", "pc");
    s.paused = false;
    await syncAndRun(inbox);
    assert.match(runs[0]?.title ?? "", /c-20261122-32/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/** A fake coder that edits a file, takes `steps` steps (as the guard sees them), then waits to be stopped if it is not finished. */
function guardedCoder(o: { steps: Array<{ tool: string; args: unknown }>; hang?: boolean; onRun?: (n: number) => void; onInject?: (text: string) => void; value?: number; skew?: { add: (ms: number) => void; stall?: boolean } }) {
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

test("run guard: the request budget ends a run with changes as partial (committed, pushed), and the next attempt continues from that branch", async () => {
  const { root, repo } = await setup({ "c-20261124-01": TASK("c-20261124-01", "opencode", "size: S\n") });
  const steps = Array.from({ length: 10 }, (_, i) => ({ tool: "edit", args: i }));
  const g = guardedCoder({ steps, hang: true });
  const usage = new UsageLog(join(root, "usage"));
  const { inbox } = inboxFor(repo, root, g.coder, { maxRequests: 5 }, undefined, { watchEveryMs: 5_000, usage });
  try {
    await syncAndRun(inbox);
    const a = await inbox.task("c-20261124-01");
    assert.equal(a.status, "partial");
    assert.match(a.note ?? "", /Stopped at the request budget \(5\)\./);
    assert.equal(a.pushed, true);
    assert.match(a.branch, /^ocgo\/c-20261124-01-.*-partial$/);
    // The usage log: start, the stop (a warning with the note) and the end (partial, with the request count).
    const logged = await usage.read({ task: "c-20261124-01" });
    assert.deepEqual(logged.map((e) => e.event).slice(0, 3), ["run-start", "stop", "run-end"]);
    assert.equal(logged[1]!.level, "warning");
    assert.match(logged[1]!.why!, /request budget \(5\)/);
    assert.deepEqual([logged[2]!.numbers!.requests! >= 5, logged[2]!.numbers!.ok, logged[2]!.size], [true, 0, "S"]);
    const partial = a.branch;
    const partialSha = a.headSha;
    assert.match(await sh(repo, "log", "-1", "--format=%s", partial), /^partial: Inbox c-20261124-01/);
    // Again (the user taps Run again): the new branch starts from the partial one, so its first commit's parent is the partial head.
    const g2 = guardedCoder({ steps: [{ tool: "edit", args: "x" }], value: 77 });
    (inbox as unknown as { d: TaskInboxDeps }).d.coder = g2.coder;
    await inbox.reassign("c-20261124-01", "opencode", { again: true });
    await inbox.pumpOpencode();
    await inbox.idle();
    const b = await inbox.task("c-20261124-01");
    assert.equal(b.status, "done");
    assert.match(b.note ?? "", /^$|Continuing/);
    assert.notEqual(b.branch, partial);
    assert.equal(await sh(repo, "rev-parse", `${b.branch}~1`), partialSha);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("run guard: the same step 4 times stops the run; without changes it fails with the reason", async () => {
  const { root, repo } = await setup({ "c-20261124-02": TASK("c-20261124-02", "opencode", "size: S\n") });
  const same = Array.from({ length: 6 }, () => ({ tool: "run", args: "pnpm test" }));
  const coder: NonNullable<TaskInboxDeps["coder"]> = {
    ready: () => true,
    models: async () => ["opencode-go/mimo-v2.6-flash", "opencode-go/mimo-v2.6-pro"],
    free: {},
    run: async ({ signal, onStep }) => {
      same.forEach((s, i) => onStep(i + 1, s)); // no file changed
      await new Promise<never>((_, rej) => signal.addEventListener("abort", () => rej(new Error("stopped")), { once: true }));
      return { text: "" };
    },
  };
  const { inbox } = inboxFor(repo, root, coder, {}, undefined, { watchEveryMs: 5_000 });
  try {
    await syncAndRun(inbox);
    const a = await inbox.task("c-20261124-02");
    assert.equal(a.status, "failed");
    assert.match(a.note ?? "", /Stopped: the same step repeated 4 times\./);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("run guard: a stall (fake clock) is rescued once by a second model, the hint is injected and logged; then the run finishes", async () => {
  const { root, repo } = await setup({ "c-20261124-03": TASK("c-20261124-03", "opencode", "size: S\n") });
  let skew = 0;
  const injected: string[] = [];
  const asked: Array<{ canTrain: boolean; prompt: string }> = [];
  // The coder stalls (the clock jumps 11 min after its first step) and waits for the hint, then ends.
  let hintSeen!: () => void;
  const hinted = new Promise<void>((r) => (hintSeen = r));
  const coder: NonNullable<TaskInboxDeps["coder"]> = {
    ready: () => true,
    models: async () => ["opencode-go/mimo-v2.6-flash", "opencode-go/mimo-v2.6-pro"],
    free: {},
    run: async ({ worktree, onStep, attach }) => {
      attach?.(async (text) => {
        injected.push(text);
        hintSeen();
      });
      writeFileSync(join(worktree, "apps", "a.ts"), "export const a = 99;\n");
      onStep(1, { tool: "read", args: "a" });
      skew += 11 * 60_000;
      await hinted;
      return { text: "Changed apps/a.ts." };
    },
  };
  const helpers: NonNullable<TaskInboxDeps["helpers"]> = {
    ask: async (o) => {
      asked.push({ canTrain: o.canTrain, prompt: o.prompt });
      return o.system.includes("review") ? { text: '{"verdict":"ok","reasons":[]}', model: "fake-local" } : { text: "Edit apps/a.ts first.\nThen run the check.", model: "fake-local" };
    },
    look: async () => undefined,
  };
  const { inbox } = inboxFor(repo, root, coder, {}, () => Date.now() + skew, { watchEveryMs: 5, helpers });
  try {
    await syncAndRun(inbox);
    const a = await inbox.task("c-20261124-03");
    assert.deepEqual(injected, ["Edit apps/a.ts first.\nThen run the check."]);
    assert.ok(a.watchLog?.some((l) => /^Rescued by fake-local: Edit apps\/a\.ts first\.$/.test(l.text)), JSON.stringify(a.watchLog));
    assert.equal(a.status, "done");
    assert.equal(a.review?.verdict, "ok");
    assert.equal(asked[0]!.canTrain, false); // a medium-risk task never goes to a service that may train
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("run guard: the reviewer's reject turns a finished task into partial with a note; a medium-risk task never lets a training service see the diff", async () => {
  const { root, repo } = await setup({ "c-20261124-04": TASK("c-20261124-04", "opencode", "size: S\n") });
  const seen: boolean[] = [];
  const helpers: NonNullable<TaskInboxDeps["helpers"]> = {
    ask: async (o) => (seen.push(o.canTrain), { text: '{"verdict":"reject","reasons":["does not add a button"]}', model: "fake" }),
    look: async () => undefined,
  };
  const { coder } = fakeCoder();
  const { inbox } = inboxFor(repo, root, coder, { handoff: false }, undefined, { helpers });
  try {
    await syncAndRun(inbox);
    const a = await inbox.task("c-20261124-04");
    assert.equal(a.status, "partial");
    assert.match(a.note ?? "", /Reviewer: does not add a button\./);
    assert.deepEqual([a.review?.verdict, a.review?.model], ["reject", "fake"]);
    assert.deepEqual(seen, [false]); // the task is medium risk: no training service
    assert.match(a.branch, /-partial$/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("handoff: a partial run is handed on with a note and continues from its branch; not to the same executor a third time", async () => {
  const { root, repo } = await setup({ "c-20261127-31": TASK("c-20261127-31", "opencode", "size: S\n") });
  const helpers: NonNullable<TaskInboxDeps["helpers"]> = { ask: async () => ({ text: '{"verdict":"reject","reasons":["half done"]}', model: "fake" }), look: async () => undefined };
  const { coder, runs } = fakeCoder();
  const { inbox } = inboxFor(repo, root, coder, {}, undefined, { helpers });
  try {
    await syncAndRun(inbox);
    for (let i = 0; i < 50 && runs.length < 2; i++) await new Promise((r) => setTimeout(r, 50));
    for (let i = 0; i < 50 && (await inbox.task("c-20261127-31")).status === "running"; i++) await new Promise((r) => setTimeout(r, 50));
    const a = await inbox.task("c-20261127-31");
    // Only OpenCode Go is set up here: it continues once, then (two stops in a row) the task stays partial.
    assert.equal(runs.length, 2);
    assert.doesNotMatch(runs[0]!.prompt, /<handoff>/);
    assert.match(runs[1]!.prompt, /^Continue this task\. [^\n]*ocgo\/c-20261127-31[^\n]*-partial/);
    assert.match(runs[1]!.prompt, /<handoff>\nHanded on from OpenCode Go[\s\S]*Done so far \(1 file, on ocgo\/[^)]*-partial\):\n- apps\/a\.ts/);
    assert.deepEqual([a.status, a.chain?.map((c) => `${c.by}:${c.status}`)], ["partial", ["opencode:partial", "opencode:partial"]]);
    assert.equal(a.handoff, undefined);
    assert.match(a.branch, /-partial$/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("run guard: the safety ceiling is never below 120 minutes (an old 15-minute setting no longer kills a run)", async () => {
  const { root, repo } = await setup({ "c-20261124-05": TASK("c-20261124-05", "opencode", "size: S\nmax_minutes: 15\n") });
  let skew = 0;
  const coder: NonNullable<TaskInboxDeps["coder"]> = {
    ready: () => true,
    models: async () => ["opencode-go/mimo-v2.6-flash", "opencode-go/mimo-v2.6-pro"],
    free: {},
    run: async ({ worktree, onStep }) => {
      for (let i = 1; i <= 5; i++) {
        writeFileSync(join(worktree, "apps", "a.ts"), `export const a = ${i + 50};\n`);
        onStep(i, { tool: "edit", args: i });
        skew += 8 * 60_000; // 40 minutes in all (the old limit was 15), with progress every 8
        await new Promise((r) => setTimeout(r, 40));
      }
      return { text: "ok" };
    },
  };
  const { inbox } = inboxFor(repo, root, coder, { maxMinutes: 15 }, () => Date.now() + skew, { watchEveryMs: 5 });
  try {
    await syncAndRun(inbox);
    assert.equal((await inbox.task("c-20261124-05")).status, "done");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("ghostcli: a task given to GhostCLI runs on it as its own executor (own counter, gcli/* branch), not on OpenCode Go's; a sensitive one never reaches it", async () => {
  const { root, repo } = await setup({ "c-20261126-41": TASK("c-20261126-41", "opencode"), "c-20261126-42": TASK("c-20261126-42", "opencode").replace("Add a clear button", "Rotate the API token") });
  const { coder, runs } = fakeCoder({ listed: ["opencode-go/mimo-v2.6-flash"], free: { ghostcli: ["ghostcli/claude-opus-5-5"] } });
  // The quota failover is off here: this test gives the task to GhostCLI by hand (the failover test is further down).
  // GhostCLI tells its task's start and end even with "run finished" off: its end note carries no switch kind (29.11).
  const told: Array<{ title: string; kind: unknown }> = [];
  const { inbox } = inboxFor(repo, root, coder, { opencode: { enabled: true, useRelay: false, dailyCap: 0 }, failover: { enabled: false } }, () => Date.now(), { notify: (title, _b, o) => void told.push({ title, kind: (o as { kind?: unknown } | undefined)?.kind }) });
  try {
    await inbox.sync();
    await inbox.reassign("c-20261126-41", "ghostcli");
    await assert.rejects(inbox.reassign("c-20261126-42", "ghostcli"), /Not for GhostCLI/);
    await inbox.pumpGhostcli();
    await inbox.pumpOpencode();
    await inbox.idle();
    const mine = runs.filter((r) => r.title.includes("c-20261126-41"));
    assert.deepEqual(mine.map((r) => r.model), ["ghostcli/claude-opus-5-5"]);
    assert.match(mine[0]!.title, /^👻 GhostCLI · /);
    assert.ok(runs.every((r) => !r.title.includes("c-20261126-42") || !r.model.startsWith("ghostcli/")));
    const t = await inbox.task("c-20261126-41");
    assert.equal(t.status, "done");
    assert.equal(t.runBy, "ghostcli");
    assert.match(t.branch, /^gcli\//);
    assert.match(t.modelUsed ?? "", /^GhostCLI · claude-opus-5-5$/);
    const st = await inbox.state(true);
    assert.equal(st.ghostcli?.used, 1, "counted on GhostCLI");
    assert.equal(st.opencode?.used, 0, "not on OpenCode Go");
    assert.ok(told.some((n) => /GhostCLI/.test(n.title) && /התחיל/.test(n.title)), "a start note");
    const end = told.find((n) => n.title.includes("c-20261126-41"));
    assert.ok(end, "an end note");
    assert.equal(end.kind, undefined, "not held back by the run-finished switch");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("model button: an OpenCode task takes a plan/free model; a GhostCLI model moves it to GhostCLI (only when safe); Antigravity's names are refused", async () => {
  const { root, repo } = await setup({ "c-20261127-51": TASK("c-20261127-51", "opencode"), "c-20261127-52": TASK("c-20261127-52", "opencode").replace("Add a clear button", "Rotate the API token") });
  const { coder } = fakeCoder({ free: { ghostcli: ["ghostcli/claude-opus-5-5"] } });
  const { inbox } = inboxFor(repo, root, coder, { opencode: { enabled: false }, ghostcli: { enabled: false } });
  try {
    await inbox.sync();
    assert.equal((await inbox.setModel("c-20261127-51", "opencode-go/mimo-v2.6-pro")).model, "opencode-go/mimo-v2.6-pro");
    await assert.rejects(inbox.setModel("c-20261127-51", KNOWN_MODELS.flash), /OpenCode Go does not offer that model/);
    await assert.rejects(inbox.setModel("c-20261127-52", RELAY_PIN), /Not for GhostCLI/);
    const moved = await inbox.setModel("c-20261127-51", "ghostcli/claude-sonnet-5");
    assert.equal(moved.runBy, "ghostcli");
    assert.equal(moved.model, "ghostcli/claude-sonnet-5");
    assert.equal((await inbox.setModel("c-20261127-51", RELAY_PIN)).model, undefined, "the old mark means GhostCLI's own order");
    await assert.rejects(inbox.setModel("c-20261127-51", "opencode-go/mimo-v2.6-pro"), /GhostCLI does not offer that model/);
    assert.equal((await inbox.setModel("c-20261127-51", "")).model, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("reassign: a model the new executor does not offer is cleared (Antigravity's name does not follow the task to OpenCode)", async () => {
  const { root, repo } = await setup({ "c-20261127-53": TASK("c-20261127-53", "antigravity") });
  const { coder } = fakeCoder();
  const { inbox } = inboxFor(repo, root, coder, { opencode: { enabled: false } });
  try {
    await inbox.sync();
    assert.equal((await inbox.setModel("c-20261127-53", KNOWN_MODELS.flash)).model, KNOWN_MODELS.flash);
    assert.equal((await inbox.reassign("c-20261127-53", "opencode")).model, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("opencode: the coder gets the task's allowed and forbidden paths (its write guard refuses others when they are made)", async () => {
  const { root, repo } = await setup({ "c-20261127-54": TASK("c-20261127-54", "opencode") });
  const { coder } = fakeCoder();
  const seen: unknown[] = [];
  const run = coder.run;
  coder.run = (o) => {
    seen.push(o.paths);
    return run(o);
  };
  const { inbox } = inboxFor(repo, root, coder);
  try {
    await syncAndRun(inbox);
    const t = await inbox.task("c-20261127-54");
    assert.deepEqual(seen[0], { allowed: t.allowedPaths, forbidden: t.forbiddenPaths });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("ghostcli: an old saved task (opencode + ghostcli/*) and an old task file are read as GhostCLI tasks", async () => {
  const { root, repo } = await setup({ "c-20261127-55": TASK("c-20261127-55", "opencode", "model: ghostcli/*\n") });
  const { coder } = fakeCoder({ free: { ghostcli: ["ghostcli/claude-opus-5-5"] } });
  const file = join(root, "inbox.json");
  writeFileSync(file, JSON.stringify({ tasks: [{ id: "c-20261127-56", title: "Old", executor: "opencode", runBy: "opencode", model: "ghostcli/*", status: "waiting", risk: "medium", from: "claude", base: "origin/main", allowedPaths: ["apps/**"], forbiddenPaths: [], check: "", maxMinutes: 30, maxFiles: 5, goal: "x", branch: "ocgo/c-20261127-56-old", resultWritten: false }], today: { date: "", used: 0 } }));
  const { inbox } = inboxFor(repo, root, coder, { ghostcli: { enabled: false } });
  try {
    const old = await inbox.task("c-20261127-56");
    assert.equal(old.runBy, "ghostcli");
    assert.equal(old.executor, "ghostcli");
    assert.equal(old.model, undefined);
    await inbox.sync();
    await inbox.idle();
    await inbox.pumpGhostcli();
    const t = await inbox.task("c-20261127-55");
    assert.equal(t.runBy, "ghostcli");
    assert.equal(t.model, undefined);
    assert.match((await inbox.task("c-20261127-56")).note ?? "", /GhostCLI is off/, "GhostCLI's own switch holds it, not OpenCode Go's");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("ghostcli: a 429 cools that GhostCLI model only and the next one goes on; OpenCode Go's cooldowns stay untouched", async () => {
  const { root, repo } = await setup({ "c-20261127-57": TASK("c-20261127-57", "ghostcli") });
  const busy = Object.assign(new Error("429 Too Many Requests"), { retryAfterMs: 60_000 });
  const { coder, runs } = fakeCoder({ free: { ghostcli: ["ghostcli/claude-opus-5-5", "ghostcli/claude-sonnet-5"] }, fail: (m) => (m === "ghostcli/claude-opus-5-5" ? busy : undefined) });
  const { inbox } = inboxFor(repo, root, coder);
  try {
    await inbox.sync();
    await inbox.pumpGhostcli();
    await inbox.idle();
    assert.deepEqual(runs.map((r) => r.model), ["ghostcli/claude-opus-5-5", "ghostcli/claude-sonnet-5"]);
    const st = await inbox.state(true);
    assert.ok(st.ghostcli?.cooldowns?.["ghostcli/claude-opus-5-5"]);
    assert.equal(st.opencode?.cooldowns, undefined);
    assert.equal((await inbox.task("c-20261127-57")).status, "done");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("quota failover: hand-picked GhostCLI tasks while every GhostCLI model cools down move at once to the provider with quota (no notice); 'only this executor' waits", async () => {
  const { root, repo } = await setup({ "c-20261128-01": TASK("c-20261128-01", "ghostcli"), "c-20261128-02": TASK("c-20261128-02", "ghostcli"), "c-20261128-03": TASK("c-20261128-03", "ghostcli", "only_this: true\n") });
  const busy = Object.assign(new Error("429 Too Many Requests"), { retryAfterMs: 3_600_000 });
  const { coder, runs } = fakeCoder({ listed: ["opencode-go/mimo-v2.6-pro"], free: { ghostcli: ["ghostcli/claude-opus-5-5"] }, fail: (m) => (m.startsWith("ghostcli/") ? busy : undefined) });
  const { inbox, notes } = inboxFor(repo, root, coder, { opencode: { enabled: true, useFree: false, useRelay: false, dailyCap: 60 }, ghostcli: { enabled: true, takeHeavy: false, dailyCap: 30, models: [] } });
  try {
    await inbox.sync();
    await inbox.pumpGhostcli();
    await inbox.pumpOpencode();
    await inbox.idle();
    for (const id of ["c-20261128-01", "c-20261128-02"]) {
      const t = await inbox.task(id);
      assert.deepEqual([t.runBy, t.executor, t.movedFrom?.from, t.status], ["opencode", "ghostcli", "ghostcli", "done"], id);
      // GhostCLI is expected back when its cooldown ends (the move note itself is cleared when the task ends).
      assert.ok((t.movedFrom?.back ?? 0) > Date.now(), id);
    }
    // It was moved the moment GhostCLI had nothing, not at the next 5-minute look: the second task never waited on it.
    const pinned = await inbox.task("c-20261128-03");
    assert.deepEqual([pinned.runBy, pinned.status, pinned.movedFrom], ["ghostcli", "deferred-quota", undefined]);
    assert.equal(notes.filter((n) => n.includes("moved to")).length, 0, "a move is not announced (Roee, 2026-11-30)");
    assert.ok(runs.every((r) => !r.title.includes("c-20261128-03") || r.model.startsWith("ghostcli/")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("ghostcli research: runs like Gemini's on GhostCLI's model (report kept, no branch work); a sensitive one is refused; auto research goes to GhostCLI while Gemini is not connected", async () => {
  const research = (id: string, executor: string, extra = "") => TASK(id, executor, `kind: research\n${extra}`);
  const { root, repo } = await setup({ "c-20261127-58": research("c-20261127-58", "ghostcli"), "c-20261127-59": research("c-20261127-59", "auto"), "c-20261127-60": research("c-20261127-60", "ghostcli").replace("Add a clear button", "Rotate the API token") });
  const { coder, runs } = fakeCoder({ free: { ghostcli: ["ghostcli/claude-opus-5-5"] } });
  const asked: string[] = [];
  const { inbox } = inboxFor(repo, root, coder, {}, () => Date.now(), {
    research: { ready: () => false, run: async () => "never", viaModel: async (q, model) => (asked.push(model), `# Report\n\n${q.slice(0, 20)}\n\n## Tasks\n- [S] Do a thing`) },
  });
  try {
    await inbox.sync();
    await inbox.pumpGhostcli();
    await inbox.idle();
    const t = await inbox.task("c-20261127-58");
    assert.equal(t.status, "done");
    assert.match(t.researchReport ?? "", /## Tasks/);
    assert.equal(runs.length, 0, "no code chat for research");
    const auto = await inbox.task("c-20261127-59");
    assert.equal(auto.runBy, "ghostcli");
    assert.deepEqual(asked, ["ghostcli/claude-opus-5-5", "ghostcli/claude-opus-5-5"]);
    assert.equal((await inbox.state(true)).ghostcli?.used, 2);
    assert.equal((await inbox.task("c-20261127-60")).status === "done", false, "a sensitive research task never reaches GhostCLI");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("quota failover: OpenCode Go at its cap moves a waiting task to GhostCLI (noted, logged, run there); a sensitive one stays; with 'move my tasks too' off the PC asks", async () => {
  const { root, repo } = await setup({ "c-20261127-51": TASK("c-20261127-51", "opencode"), "c-20261127-52": TASK("c-20261127-52", "opencode").replace("Add a clear button", "Rotate the API token") });
  const { coder, runs } = fakeCoder({ listed: ["opencode-go/mimo-v2.6-pro"], free: { ghostcli: ["ghostcli/claude-opus-5-5"] } });
  const settings: Record<string, unknown> = { opencode: { enabled: true, useFree: false, useRelay: false, dailyCap: 0 }, ghostcli: { enabled: true, takeHeavy: false, dailyCap: 30, models: [] } };
  const usage = new UsageLog(join(root, "usage"));
  const { inbox } = inboxFor(repo, root, coder, settings, () => Date.now(), { usage });
  try {
    await inbox.sync();
    await inbox.pumpGhostcli();
    await inbox.idle();
    const t = await inbox.task("c-20261127-51");
    assert.equal(t.runBy, "ghostcli");
    assert.equal(t.executor, "opencode", "the task's own choice is kept");
    assert.equal(t.movedFrom?.from, "opencode");
    assert.equal(t.status, "done");
    assert.deepEqual(runs.filter((r) => r.title.includes("c-20261127-51")).map((r) => r.model), ["ghostcli/claude-opus-5-5"]);
    const log = await inbox.usageLog({ task: "c-20261127-51" });
    assert.ok(log.entries.some((e) => e.event === "quota" && /moved from opencode to ghostcli/.test(e.why ?? "")), JSON.stringify(log.entries));
    // A security task never reaches the relay: it waits on OpenCode Go for its quota.
    const s = await inbox.task("c-20261127-52");
    assert.equal(s.runBy, "opencode");
    assert.equal(s.movedFrom, undefined);
    assert.deepEqual(await inbox.quotaMoves(), [], "the moved task ended, so nothing is listed as moved now");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  // "Move my tasks too" off: a hand-picked task is not moved; the PC asks once.
  const two = await setup({ "c-20261127-53": TASK("c-20261127-53", "opencode") });
  const c2 = fakeCoder({ listed: ["opencode-go/mimo-v2.6-pro"], free: { ghostcli: ["ghostcli/claude-opus-5-5"] } });
  const { inbox: i2, notes } = inboxFor(two.repo, two.root, c2.coder, { ...settings, failover: { moveManual: false } });
  try {
    await i2.sync();
    await i2.loopTick();
    const t = await i2.task("c-20261127-53");
    assert.equal(t.runBy, "opencode");
    assert.ok(t.quotaAskAt, "asked (the row shows it; the note is its executor's own wait line)");
    assert.equal(notes.filter((n) => n.startsWith("↪ OpenCode Go is out of quota")).length, 1, notes.join("\n"));
  } finally {
    rmSync(two.root, { recursive: true, force: true });
  }
});

test("CI fix (autonomy.ts): a done, pushed task goes back once to its executor with the log, continuing from its own work", async () => {
  const { root, repo } = await setup({ "c-20261130-01": TASK("c-20261130-01", "opencode", "size: S\n") });
  const g = guardedCoder({ steps: [{ tool: "edit", args: "x" }], value: 5 });
  const prompts: string[] = [];
  const { inbox } = inboxFor(repo, root, g.coder);
  try {
    await syncAndRun(inbox);
    const a = await inbox.task("c-20261130-01");
    assert.equal(a.status, "done");
    assert.equal(a.pushed, true);
    const firstSha = a.headSha;
    const t = await inbox.ciFix("c-20261130-01", "## CI\nerror TS2345 in a.ts");
    assert.equal(t.status, "waiting");
    assert.match(t.branch, /-partial$/);
    assert.match(t.handoff?.note ?? "", /CI failed on the pull request[\s\S]*TS2345/);
    assert.match(await sh(repo, "ls-remote", "origin", t.branch), new RegExp(firstSha!));
    // It continues from its own commit.
    const g2 = guardedCoder({ steps: [{ tool: "edit", args: "y" }], value: 6, onInject: (text) => void prompts.push(text) });
    (inbox as unknown as { d: TaskInboxDeps }).d.coder = g2.coder;
    await inbox.pumpOpencode();
    await inbox.idle();
    const b = await inbox.task("c-20261130-01");
    assert.equal(b.status, "done");
    assert.equal(await sh(repo, "rev-parse", `${b.branch}~1`), firstSha);
    // Only done, pushed tasks; and not Claude Code's.
    await assert.rejects(inbox.ciFix("nope", "x"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Windows CI: four full inbox setups with a run after each move pass the file's 5-minute limit there (35 s on Linux).
test("stale Run: an Antigravity task that waits over 12 h for the Run tap moves to an automatic executor with a history line and no notice; private, early, hand-locked and 'off' ones stay", { skip: process.platform === "win32" ? "slow on Windows CI; covered on Linux" : false }, async () => {
  const H = 3_600_000;
  const tasks = { "c-20261130-01": TASK("c-20261130-01", "antigravity"), "c-20261130-02": TASK("c-20261130-02", "antigravity").replace("risk: medium", "risk: high"), "c-20261130-03": TASK("c-20261130-03", "antigravity", "only_this: true\n") };
  const settings = { opencode: { enabled: true, useFree: false, useRelay: false, dailyCap: 60 } };
  const cases: Array<{ name: string; extra: Record<string, unknown>; hours: number; moved: string[] }> = [
    { name: "before the threshold", extra: {}, hours: 11, moved: [] },
    { name: "after the threshold", extra: {}, hours: 13, moved: ["c-20261130-01"] },
    { name: "off with 0", extra: { moveStaleHours: 0 }, hours: 40, moved: [] },
    { name: "own threshold of 2 h", extra: { moveStaleHours: 2 }, hours: 3, moved: ["c-20261130-01"] },
  ];
  for (const c of cases) {
    const { root, repo } = await setup(tasks);
    const { coder } = fakeCoder({ listed: ["opencode-go/mimo-v2.6-pro"] });
    let clock = Date.now();
    const { inbox, notes } = inboxFor(repo, root, coder, { ...settings, ...c.extra }, () => clock);
    try {
      await inbox.sync();
      clock += c.hours * H;
      await inbox.sync();
      await inbox.idle();
      for (const id of Object.keys(tasks)) {
        const t = await inbox.task(id);
        const moved = t.movedFrom?.reason === "stale-run";
        assert.equal(moved, c.moved.includes(id), `${c.name}: ${id}`);
        if (moved) {
          assert.equal(t.movedFrom?.from, "antigravity");
          assert.notEqual(t.runBy, "antigravity");
          assert.ok((t.movedFrom?.waitedHours ?? 0) > 0, "the page's history line (it outlives the run, unlike the watch log)");
        } else assert.equal(t.runBy, "antigravity", `${c.name}: ${id} stays`);
      }
      assert.equal(notes.filter((n) => /moved/i.test(n)).length, 0, `${c.name}: no notice for a move`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TaskInbox, PullBackoff, GHOSTCLI_PULL_MAX_WAIT_MS, cleanProviderError, isProviderTransientError, ghostcliBusyWait, ghostcliErrorClass, ghostcliLanes, isConcurrencyError, isTaskOwnError, RUST_CHECK, type RunCmd, type TaskInboxDeps } from "./inbox-runner.js";
import { rmRetry } from "./test-util.js";

/** GhostCLI's parallel lanes: the lane count, the one-at-a-time fallback after a "too many at once" answer, and no double start. */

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


/** A fake GhostCLI coder: counts the runs at once; `gate` holds each run until released; `fail` may throw. */
function lanesCoder(o: { fail?: (id: string, n: number) => Error | undefined; gate?: boolean } = {}) {
  const state = { active: 0, max: 0, starts: [] as string[], release: [] as Array<() => void> };
  const attempts = new Map<string, number>();
  const coder: NonNullable<TaskInboxDeps["coder"]> = {
    ready: () => true,
    models: async () => [],
    free: { ghostcli: { ready: () => true, models: async () => ["ghostcli/claude-opus-5-5"] } },
    run: async ({ worktree, title, onStep }) => {
      const id = /c-\d+-\d+/.exec(title)![0];
      const n = (attempts.get(id) ?? 0) + 1;
      attempts.set(id, n);
      state.starts.push(id);
      state.active++;
      state.max = Math.max(state.max, state.active);
      try {
        if (o.gate) await new Promise<void>((r) => state.release.push(r));
        const err = o.fail?.(id, n);
        if (err) throw err;
        onStep(2);
        writeFileSync(join(worktree, "apps", `${id}.ts`), `export const a = ${n};\n`);
        return { text: "Changed a file. Checked with git status." };
      } finally {
        state.active--;
      }
    },
  };
  return { coder, state };
}

function inboxFor(repo: string, root: string, coder: TaskInboxDeps["coder"], ghostcli: Record<string, unknown>, now?: () => number) {
  return new TaskInbox({
    settings: () => ({ enabled: true, repo, branch: "kesher-inbox", dailyCap: 10, opencode: { enabled: false }, failover: { enabled: false }, ghostcli: { goodHoursOnly: false, ...ghostcli } }),
    file: join(root, "inbox.json"),
    git,
    run: async (cwd, args) => (args[0] === "git" ? git(cwd, args.slice(1)) : { code: 1, out: "not in tests" }),
    startAgent: () => Promise.reject(new Error("Antigravity must not start")),
    notify: () => undefined,
    busy: async () => ({ free: true, reasons: [] }),
    ...(coder ? { coder } : {}),
    ...(now ? { now } : {}),
  } as TaskInboxDeps);
}

const IDS = ["c-20261202-01", "c-20261202-02", "c-20261202-03", "c-20261202-04"];
const tasks = () => Object.fromEntries(IDS.map((id) => [id, TASK(id, "ghostcli")]));

/** Waits until `ok()` holds (the lanes run on their own). */
async function until(ok: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 25));
  assert.ok(ok(), "timed out");
}

test("pure: lane count is the setting clamped to 1-12, 1 during the serial hour; concurrency errors are told from quota ones", () => {
  assert.equal(ghostcliLanes(undefined, 0, 10), 3);
  assert.equal(ghostcliLanes(5, 0, 10), 5, "the owner may raise it");
  assert.equal(ghostcliLanes(99, 0, 10), 12);
  assert.equal(ghostcliLanes(2, 0, 10), 2);
  assert.equal(ghostcliLanes(0, 0, 10), 1);
  assert.equal(ghostcliLanes(4, 100, 10), 1);
  assert.equal(ghostcliLanes(3, 10, 10), 3, "the hour is over");
  assert.ok(isConcurrencyError("429 concurrent request limit reached"));
  assert.ok(!isConcurrencyError("429 rate limit exceeded"), "bare 429 stays quota, not concurrency");
  assert.ok(isConcurrencyError("O upstream está com muitas solicitações simultâneas. Tente novamente em instantes."), "Portuguese simultaneous requests (13.12)");
  assert.ok(isConcurrencyError("muitas solicitações simultâneas"), "Portuguese short form");
  assert.ok(!isConcurrencyError("quota exceeded"), "quota is not concurrency");
  assert.equal(ghostcliErrorClass("Too many requests at once", false), "concurrency");
  assert.equal(ghostcliErrorClass("429 quota", false), "quota");
  assert.equal(ghostcliErrorClass("502 Bad Gateway", false), "provider-5xx");
  assert.equal(ghostcliErrorClass("read ECONNRESET", false), "server");
  assert.equal(ghostcliErrorClass("x", true), "stopped");
  assert.equal(ghostcliErrorClass("", false), "");
});

test("ghostcli parallel: at most N tasks run at once, each task starts once, all finish", async () => {
  const { root, repo } = await setup(tasks());
  const { coder, state } = lanesCoder({ gate: true });
  const inbox = inboxFor(repo, root, coder, { parallel: 2 });
  try {
    await inbox.sync();
    const pump = inbox.pumpGhostcli();
    await until(() => state.release.length === 2);
    assert.equal(state.active, 2, "two lanes, not more, not fewer");
    // A second pump while the lanes are busy must not start anything extra.
    void inbox.pumpGhostcli();
    // flake-scan-ok: absence, nothing to poll for
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(state.starts.length, 2);
    while (state.starts.length < 4 || state.release.length) {
      state.release.splice(0).forEach((r) => r());
      await new Promise((r) => setTimeout(r, 50));
    }
    await pump;
    await inbox.idle();
    assert.equal(state.max, 2);
    assert.deepEqual([...state.starts].sort(), IDS, "each task exactly once");
    for (const id of IDS) assert.equal((await inbox.task(id)).status, "done");
    assert.equal(inbox.ghostcliRuns().length, 4, "one log row per run");
    assert.ok(inbox.ghostcliRuns().every((r) => r.model && r.endedAt >= r.startedAt && r.lanes === 2));
  } finally {
    await rmRetry(root);
  }
});

test("ghostcli parallel: a too-many-at-once answer drops to one lane and the task goes again", async () => {
  const { root, repo } = await setup(tasks());
  const { coder, state } = lanesCoder({ fail: (id, n) => (id === IDS[0] && n === 1 ? new Error("429 concurrent request limit: too many requests at once") : undefined) });
  const inbox = inboxFor(repo, root, coder, { parallel: 3 });
  try {
    await inbox.sync();
    await inbox.pumpGhostcli();
    await inbox.idle();
    for (const id of IDS) assert.equal((await inbox.task(id)).status, "done", id);
    const rows = inbox.ghostcliRuns();
    const hit = rows.find((r) => r.errorClass === "concurrency");
    assert.ok(hit && hit.id === IDS[0] && hit.outcome === "retry", "the hit is logged with its class");
    assert.equal(rows.filter((r) => r.id === IDS[0]).length, 2, "the task ran again");
    assert.ok(state.starts.filter((i) => i === IDS[0]).length === 2);
    assert.ok(rows.filter((r) => r.startedAt > hit.endedAt).every((r) => r.lanes === 1), "later runs are one at a time");
  } finally {
    await rmRetry(root);
  }
});

test("ghostcli: refusals in a row rest the whole provider longer each time, and an answer starts the count again", async () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 40].map((n) => ghostcliBusyWait(n) / 60_000), [0, 5, 15, 30, 60, 120, 120]);
  const { root, repo } = await setup(Object.fromEntries(IDS.slice(0, 2).map((id) => [id, TASK(id, "ghostcli")])));
  let now = Date.now();
  let busy = true;
  const { coder, state } = lanesCoder({ fail: () => (busy ? new Error("O modelo está com muitas solicitações simultâneas. Tente novamente em instantes.") : undefined) });
  const inbox = inboxFor(repo, root, coder, { parallel: 1 }, () => now);
  const pass = async () => {
    await inbox.pumpGhostcli();
    await inbox.idle();
  };
  try {
    await inbox.sync();
    await pass();
    assert.equal(state.starts.length, 2, "the second refusal in a row stops the pass");
    await pass();
    assert.equal(state.starts.length, 2, "nothing starts while it rests");
    // A restart keeps the rest.
    const again = inboxFor(repo, root, coder, { parallel: 1 }, () => now);
    await again.sync();
    await again.pumpGhostcli();
    await again.idle();
    assert.equal(state.starts.length, 2, "a restart does not end the rest");
    for (const id of IDS.slice(0, 2)) assert.equal((await inbox.task(id)).status, "waiting", "a refusal is not the task's failure");
    now += 5 * 60_000 + 1;
    await pass();
    assert.equal(state.starts.length, 3, "one try after the first rest");
    now += 5 * 60_000 + 1;
    await pass();
    assert.equal(state.starts.length, 3, "the next rest is longer");
    now += 10 * 60_000 + 1;
    busy = false;
    await pass();
    for (const id of IDS.slice(0, 2)) assert.equal((await inbox.task(id)).status, "done", id);
  } finally {
    await rmRetry(root);
  }
});

test("provider 5xx and HTML error pages are transient and shown short", () => {
  const html = "POST https://ghostcli.cloud/v1/chat/completions → 502 Bad Gateway: <!DOCTYPE html><html><head><title>x</title><style>a{}</style></head><body><h1>502</h1></body></html>";
  assert.equal(isProviderTransientError(html), true);
  assert.equal(isProviderTransientError("<html><body>oops</body></html>"), true);
  assert.equal(isProviderTransientError("Error 524 timeout"), true);
  assert.equal(isProviderTransientError("POST https://ghostcli.cloud/v1/chat/completions → 529 <none>: {\"error\":{\"type\":\"server_error\",\"message\":\"Claude Sonnet 5.5 upstream rejected the request. Retry shortly.\",\"code\":\"upstream_error\"}}"), true);
  assert.equal(isProviderTransientError("The model provider did not complete the request. Try again in a few moments."), true, "11.12: GhostCLI cut the answer");
  assert.equal(isProviderTransientError("The model server closed the connection twice (fetch failed). The network or the model's service dropped; try again in a moment."), true, "30.12: a network drop keeps the work and retries");
  assert.equal(isProviderTransientError("The agent closed the connection."), false);
  assert.equal(isProviderTransientError("Tests failed: 3 of 9"), false);
  assert.equal(isProviderTransientError("invalid api key"), false);
  assert.equal(ghostcliErrorClass(html, false), "provider-5xx");
  assert.equal(cleanProviderError(html), "GhostCLI server unavailable (502)");
  assert.equal(cleanProviderError("<body><div>Bad <b>input</b></div><script>x()</script></body>"), "Bad input");
  assert.equal(cleanProviderError("plain ".repeat(100), 20).length, 20);
});

test("looking for another executor's task backs off while there is none, and starts over on a change", () => {
  const b = new PullBackoff();
  let now = 1000;
  const waits: number[] = [];
  for (let i = 0; i < 7; i++) {
    assert.equal(b.ready(now), true);
    b.empty(now);
    let wait = 0;
    while (!b.ready(now + wait)) wait += 15_000;
    waits.push(wait);
    now += wait;
  }
  assert.deepEqual(waits, [15_000, 30_000, 60_000, 120_000, GHOSTCLI_PULL_MAX_WAIT_MS, GHOSTCLI_PULL_MAX_WAIT_MS, GHOSTCLI_PULL_MAX_WAIT_MS]);
  b.empty(now);
  b.reset();
  assert.equal(b.ready(now), true);
});

test("ghostcli parallel: a task's own failure keeps the other lanes; an unknown provider error still drops to one", async () => {
  assert.deepEqual(["ghostcli/claude-opus-5-6 changed no files.", "The model used all its tokens thinking and wrote no answer.", "weird upstream text", "429 too many requests"].map(isTaskOwnError), [true, true, false, false]);
  for (const [text, lanes] of [["The model used all its tokens thinking and wrote no answer.", 3], ["weird upstream text", 1]] as const) {
    const { root, repo } = await setup(tasks());
    const { coder } = lanesCoder({ fail: (id, n) => (id === IDS[0] && n === 1 ? new Error(text) : undefined) });
    const inbox = inboxFor(repo, root, coder, { parallel: 3 });
    try {
      await inbox.sync();
      await inbox.pumpGhostcli();
      await inbox.idle();
      const rows = inbox.ghostcliRuns();
      const hit = rows.find((r) => r.id === IDS[0])!;
      const later = rows.filter((r) => r.startedAt > hit.endedAt);
      assert.ok(later.length && later.every((r) => r.lanes === lanes), `${text}: ${JSON.stringify(later.map((r) => r.lanes))}`);
    } finally {
      await rmRetry(root);
    }
  }
});

test("a task that changes kesherd is checked with cargo test, only when the owner allowed it", async () => {
  for (const allowed of [true, false]) {
    const id = IDS[0]!;
    const { root, repo } = await setup({ [id]: TASK(id, "ghostcli") });
    const { coder } = lanesCoder();
    const ran: string[] = [];
    const inbox = new TaskInbox({
      settings: () => ({ enabled: true, repo, branch: "kesher-inbox", opencode: { enabled: false }, failover: { enabled: false }, ghostcli: { goodHoursOnly: false }, commands: ["git status", ...(allowed ? ["cargo test"] : [])] }),
      file: join(root, "inbox.json"), git, startAgent: () => Promise.reject(new Error("no")), notify: () => undefined, busy: async () => ({ free: true, reasons: [] }),
      run: async (cwd, args) => {
        if (args[0] === "git") return git(cwd, args.slice(1));
        ran.push(args.join(" "));
        return { code: 0, out: "ok" };
      },
      coder: { ...coder!, run: async (r) => {
        mkdirSync(join(r.worktree, "apps", "kesherd"), { recursive: true });
        writeFileSync(join(r.worktree, "apps", "kesherd", "a.rs"), "fn a() {}\n");
        return { text: "Added a function." };
      } },
    });
    try {
      await inbox.sync();
      await inbox.pumpGhostcli();
      await inbox.idle();
      assert.equal(ran.includes(RUST_CHECK), allowed);
      assert.equal((await inbox.task(id)).status, "done");
    } finally {
      await rmRetry(root);
    }
  }
});

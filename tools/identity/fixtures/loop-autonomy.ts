/**
 * UA1.2 (docs/RUST_TASKS.md): a recording of what starts self-work, the autonomy loop and the watchdog, and of every
 * brake that holds them, as the TypeScript does it today. A scripted chat, a fake GitHub and git, a clock of the
 * recording's own and made-up projects only; no model, program or network.
 *
 * Writes `loop-autonomy.jsonl`; `packages/core/src/loop-autonomy.scenarios.test.ts` holds it to the TypeScript. One line
 * per part: `starts` (self-work's start and resume refusals), `runs` (its brakes while it works), `loop` (the autonomy
 * loop), `watchdog` (its looks; the pure step is in `self-work-watchdog.ts`), `routes` (`/api/autonomy…`,
 * `/api/self-work…` and the pause for a game).
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/loop-autonomy.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - Self-work: `createChat`, `send`, `state`, `stopTurn`, `git`, `check`, `notify`, `sleep`, `now`, `ownWorktree`,
 *   `lastError`, its run file, the project's `.git`, the plan file in the run's folder, the heavy gate for the install,
 *   and the wall clock (branch name, the run's time limit).
 * - Loop: its state file, the settings, the inbox (`list`, `repoFolder`, `ciFix`), GitHub, git, a cheap model,
 *   `releaseHold`, `notify`, this computer's user name, the clock and its local time zone (here UTC), a folder for the
 *   release copy.
 * - Watchdog: the count of waiting local tasks, the run, whether the inbox is busy, restart, hand-off, notify, clock.
 * - Routes: `isLocalRequest`, the home folder, free disk space, the drive guard, the model list, the config, the chats.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "../../../packages/core/node_modules/fastify/fastify.js";
import { AutonomyLoop, VERSION_FILES, type AutonomyGitHub } from "../../../packages/core/src/autonomy.js";
import type { Checks, PrInfo } from "../../../packages/core/src/github-pr.js";
import { autonomyRoutes } from "../../../packages/core/src/routes/autonomy.js";
import { selfWorkRoutes } from "../../../packages/core/src/routes/self-work.js";
import { SelfWorkWatchdog } from "../../../packages/core/src/self-work-watchdog.js";
import { GAME_PAUSE_NOTE, SelfWork, type SelfWorkDeps, type SelfWorkState } from "../../../packages/core/src/self-work.js";
import type { KesherServices } from "../../../packages/core/src/services.js";
import type { AutonomySettings, InboxTaskView } from "../../../packages/shared/src/index.js";
import { writeGolden } from "../golden.mjs";

process.env.TZ = "UTC";
type Obj = Record<string, unknown>;
const T0 = Date.UTC(2026, 11, 28, 12, 0, 0);
const MIN = 60_000;

/** The temporary folder; the recording names it "ROOT". */
let root = "";
let made = 0;
/** Names the temporary folder, the release copy and the branch stamps, with "/" in every path under them. */
const mask = (s: string): string => {
  const named = s
    .split(root).join("ROOT")
    .replace(/[^\s()]*kesher-release-\w+/g, "TMP/kesher-release-X")
    .replace(/(?<=[/\\-])\d{12,14}(?!\d)/g, "STAMP");
  return /ROOT|TMP\//.test(named) ? named.replaceAll("\\", "/") : named;
};
const masked = (v: unknown): unknown => (typeof v === "string" ? mask(v) : Array.isArray(v) ? v.map(masked) : typeof v === "object" && v !== null ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, masked(x)])) : v);
const refusal = async (fn: () => Promise<unknown>): Promise<Obj> => {
  try {
    await fn();
    return { refused: null };
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    return { refused: (e as Error).message, ...(typeof code === "number" ? { code } : {}) };
  }
};

interface Script {
  /** The chat's answer for turn `turn` (from 0) at poll `poll`. */
  state: (turn: number, poll: number) => { status: string; last: string; events?: number };
  /** Minutes of the clock one 2 s poll stands for. */
  minutesPerPoll?: number;
  checks?: number[];
  check?: string;
  changed?: boolean;
  own?: boolean;
  noStop?: boolean;
  lastError?: string;
  gitFails?: string;
}

async function selfWork(o: Script) {
  const base = join(root, `sw${++made}`);
  const repo = join(base, "example");
  await mkdir(join(repo, ".git"), { recursive: true });
  const log = { git: [] as string[], sent: [] as string[], notes: [] as string[], stopped: 0, checks: 0, longSleeps: 0 };
  const checks = [...(o.checks ?? [])];
  let turn = -1;
  let poll = 0;
  let clock = Date.now();
  const d: SelfWorkDeps = {
    createChat: async () => "chat-1",
    send: async (_id, text) => {
      // A message is kept as its start; the brief and the review are long.
      log.sent.push(text.split("\n")[0]!.slice(0, 90));
      turn++;
      poll = 0;
    },
    state: async () => o.state(turn, poll++),
    ...(o.noStop ? {} : { stopTurn: () => void log.stopped++ }),
    git: async (_r, args) => {
      if (o.gitFails && args.join(" ").startsWith(o.gitFails)) return { code: 128, out: "fatal: made-up" };
      if (["reset", "clean", "commit", "push", "merge", "worktree"].includes(args[0]!) || args[2] === "worktree") log.git.push(args.filter((a) => !a.startsWith("Goal:")).join(" "));
      if (args[0] === "rev-parse") return { code: 0, out: "abc\n" };
      if (args[0] === "status") return { code: 0, out: o.changed ? " M src/a.ts\n" : "" };
      return { code: 0, out: "" };
    },
    check: async () => ({ code: (log.checks++, checks.shift() ?? 0), out: "1 test failed" }),
    notify: async (title) => void log.notes.push(title),
    sleep: async (ms) => {
      if (ms > 2000) log.longSleeps++;
      clock += ms > 2000 ? ms : (o.minutesPerPoll ?? 0) * MIN || ms;
    },
    now: () => clock,
    ownWorktree: async () => o.own ?? true,
    ...(o.lastError ? { lastError: async () => o.lastError! } : {}),
  };
  const sw = new SelfWork(join(base, "self-work.json"), d);
  return { sw, repo, base, log, d };
}
const ran = (r: SelfWorkState | undefined) => (r ? { status: r.status, note: r.note ?? null, steps: r.steps, items: r.items.map((i) => i.text), skipped: (r.skipped ?? []).map((s) => s.why), failures: r.failures } : null);
const answer = (last: string) => () => ({ status: "idle", last });

async function starts(): Promise<Obj> {
  const cases: Obj[] = [];
  const add = async (why: string, o: Script, start: (repo: string) => Parameters<SelfWork["start"]>[0]) => {
    const p = await selfWork(o);
    cases.push({ why, ...(await refusal(() => p.sw.start(start(p.repo)))), git: p.log.git, notes: p.log.notes });
    await p.sw.stop();
    await p.sw.settled();
  };
  const idle: Script = { state: answer("ALL DONE: nothing to do") };
  await add("no goal", idle, (repo) => ({ repo, goal: "  " }));
  await add("an outside agent's model", idle, (repo) => ({ repo, goal: "x", modelId: "agent/antigravity" }));
  await add("an outside agent's model, asked through the worker", idle, (repo) => ({ repo, goal: "x", modelId: "main/agent/antigravity" }));
  await add("not a git project", idle, (repo) => ({ repo: join(repo, "none"), goal: "x" }));
  await add("git cannot read it", { ...idle, gitFails: "rev-parse --verify HEAD" }, (repo) => ({ repo, goal: "x" }));
  await add("no work folder", { ...idle, gitFails: "-c core.longpaths=true worktree add" }, (repo) => ({ repo, goal: "x" }));

  const p = await selfWork({ state: () => ({ status: "running", last: "" }), minutesPerPoll: 0 });
  cases.push({ why: "resume with no run", ...(await refusal(() => p.sw.resume())) });
  await p.sw.start({ repo: p.repo, goal: "x" });
  cases.push({ why: "a second start while one works", ...(await refusal(() => p.sw.start({ repo: p.repo, goal: "y" }))) });
  cases.push({ why: "resume while it works", ...(await refusal(() => p.sw.resume())) });
  await p.sw.stop();
  await p.sw.settled();
  cases.push({ why: "stopped by the user", run: ran(p.sw.current) });
  await rm(p.sw.current!.worktree, { recursive: true, force: true });
  cases.push({ why: "resume when its folder is gone", ...(await refusal(() => p.sw.resume())) });
  const done = await selfWork(idle);
  await done.sw.start({ repo: done.repo, goal: "x" });
  await done.sw.settled();
  cases.push({ why: "resume a finished goal", ...(await refusal(() => done.sw.resume())), run: ran(done.sw.current) });
  return { part: "starts", cases };
}

async function runs(): Promise<Obj> {
  const cases: Obj[] = [];
  const run = async (why: string, o: Script, after?: (sw: SelfWork) => Promise<void>) => {
    const p = await selfWork(o);
    await p.sw.start({ repo: p.repo, goal: "an example goal", ...(o.check ? { check: o.check } : {}) });
    await after?.(p.sw);
    await p.sw.settled();
    cases.push({ why, script: { ...o, state: undefined }, run: ran(p.sw.current), ...p.log });
  };
  const item = answer("PLAN:\n- src/a.ts: change\nITEM DONE: example item");
  await run("a check that always fails: each item is undone, then the run ends", { state: item, check: "example check", checks: Array(40).fill(1) });
  await run("the same without a folder of its own: nothing is undone", { state: item, check: "example check", checks: Array(9).fill(1), own: false });
  await run("blocked answers", { state: answer("BLOCKED: no access") });
  await run("no closing line and nothing changed", { state: answer("I looked around.") });
  await run("errors", { state: () => ({ status: "error", last: "boom" }) });
  await run("rate limits, with no other model", { state: () => ({ status: "error", last: "429 Too Many Requests" }) });
  await run("an approval that waits too long", { state: () => ({ status: "waiting", last: "" }), minutesPerPoll: 10 });
  await run("a turn that never moves is stopped", { state: (turn) => (turn === 0 ? { status: "running", last: "", events: 1 } : { status: "idle", last: "ALL DONE: ok" }), minutesPerPoll: 1 });
  await run("an item that moves for two hours is given up", { state: (turn, poll) => (turn === 0 ? { status: "running", last: "", events: poll } : { status: "idle", last: "ALL DONE: ok" }), minutesPerPoll: 5 });
  await run("the same when a turn cannot be stopped", { state: (_t, poll) => ({ status: "running", last: "", events: poll }), minutesPerPoll: 5, noStop: true });
  await run("past the time limit", { state: (_t, poll) => ({ status: "running", last: "", events: poll }), minutesPerPoll: 150 });
  await run("turns without end", { state: item });
  await run("paused for a game", { state: () => ({ status: "running", last: "" }) }, async (sw) => void (await sw.pauseForGame(["example.exe"])));
  return { part: "runs", cases };
}

function fakeGitHub(connected = true) {
  const prs = new Map<number, PrInfo>();
  const ci = new Map<string, Checks>();
  const calls: string[] = [];
  let next = 1;
  let mergeFails = false;
  const gh: AutonomyGitHub = {
    connected,
    prFor: async () => undefined,
    createPr: async (_s, o) => {
      const n = next++;
      const p: PrInfo = { number: n, url: `https://github.com/example/example/pull/${n}`, title: o.title, state: "open", draft: false, head: o.head, base: o.base, sha: "" };
      prs.set(n, p);
      calls.push(`create ${o.head} into ${o.base}`);
      return p;
    },
    pr: async (_s, n) => prs.get(n)!,
    checks: async (_s, sha) => ci.get(sha) ?? { state: "pending", runs: [] },
    failedLogs: async () => "error in src/a.ts (user dana@made-up.co.il)",
    merge: async (_s, n) => {
      if (mergeFails) throw new Error("made-up refusal");
      prs.get(n)!.state = "merged";
      calls.push(`merge ${n}`);
    },
    close: async (_s, n) => {
      prs.get(n)!.state = "closed";
      calls.push(`close ${n}`);
    },
  };
  return { gh, prs, ci, calls, failMerge: () => void (mergeFails = true) };
}
const green: Checks = { state: "success", runs: [{ id: 1, name: "CI", status: "completed", conclusion: "success", url: "" }] };
const red: Checks = { state: "failure", runs: [{ id: 9, name: "CI", status: "completed", conclusion: "failure", url: "" }] };

const SHA = "a".repeat(40);
const task = (more: Partial<InboxTaskView> = {}): InboxTaskView =>
  ({
    id: "a-1", title: "Fix the list", executor: "opencode", runBy: "opencode", risk: "low", size: "S", from: "drive", base: "origin/main",
    allowedPaths: ["apps/**"], forbiddenPaths: [], check: "example check", maxMinutes: 30, maxFiles: 3, goal: "Fix it",
    status: "done", branch: "ocgo/a-1-fix", pushed: true, headSha: SHA, files: [{ path: "apps/web/src/a.ts", added: 10, removed: 2 }], diff: "diff --git a/apps/web/src/a.ts",
    endedAt: T0 + 1, checks: [{ name: "paths", ok: true, note: "ok" }], ...more,
  }) as InboxTaskView;

interface LoopSetup {
  settings?: Partial<AutonomySettings>;
  tasks?: InboxTaskView[];
  review?: string | null;
  connected?: boolean;
  noFolder?: boolean;
  origin?: string;
  branch?: string;
  hold?: string;
  ciFixRefused?: boolean;
  /** A finished self-work run with commits, on this branch. */
  selfWork?: string;
}

async function loopOf(o: LoopSetup) {
  const dir = join(root, `loop${++made}`);
  await mkdir(dir, { recursive: true });
  const f = fakeGitHub(o.connected ?? true);
  const log = { git: [] as string[], notes: [] as string[], ciFixes: [] as Obj[] };
  let now = T0;
  const loop = new AutonomyLoop({
    file: join(dir, "autonomy.json"),
    settings: () => o.settings,
    inbox: {
      list: async () => o.tasks ?? [],
      repoFolder: () => (o.noFolder ? undefined : dir),
      ciFix: async (id, note) => {
        if (o.ciFixRefused) throw new Error("cannot");
        log.ciFixes.push({ id, note });
      },
    },
    paths: () => ({ allowedPaths: ["apps/**"], forbiddenPaths: [] }),
    ...(o.selfWork ? { selfWork: () => ({ id: "1", repo: dir, goal: "an example goal", branch: o.selfWork!, worktree: dir, check: "", convId: "chat-1", status: "done", startedAt: T0 + 1, until: T0 + 2, steps: 1, items: [{ at: T0 + 1, text: "example item", commit: "abc1234" }], failures: 0 }) as SelfWorkState } : {}),
    gh: f.gh,
    git: async (_cwd, args) => {
      if (["push", "commit", "add", "worktree"].includes(args[0]!)) log.git.push(args.join(" "));
      if (args[0] === "remote") return { code: 0, out: `${o.origin ?? "https://github.com/example/example.git"}\n` };
      // Another main branch: origin has no `main`, and its HEAD names this one.
      if (o.branch && args[0] === "symbolic-ref") return { code: 0, out: `origin/${o.branch}\n` };
      if (o.branch && args.at(-1) === "refs/remotes/origin/main") return { code: 1, out: "" };
      if (args[0] === "rev-parse") return { code: 0, out: "b".repeat(40) };
      if (args[0] === "diff") return { code: 0, out: args[1] === "--numstat" ? "3\t1\tapps/web/src/a.ts\n" : "diff --git a/apps/web/src/a.ts" };
      if (args[0] === "show" && args[1]?.includes("automerge")) return { code: 128, out: "" };
      if (args[0] === "show") return { code: 0, out: '{"version":"1.2.3"}' };
      if (args[0] === "worktree" && args[1] === "add") {
        for (const p of VERSION_FILES) {
          await mkdir(join(args[3]!, ...p.split("/").slice(0, -1)), { recursive: true });
          await writeFile(join(args[3]!, ...p.split("/")), '{\n  "version": "1.2.3"\n}\n');
        }
      }
      return { code: 0, out: "" };
    },
    ...(o.review === null ? {} : { ask: async (p) => (/Hebrew/.test(p.system) ? "Desktop-he: אין שינוי\nPhone-he: אין שינוי" : o.review ?? '{"verdict":"ok","reasons":[]}') }),
    ...(o.hold ? { releaseHold: () => o.hold } : {}),
    notify: (n) => void log.notes.push(n.title),
    me: { username: "Dana" },
    now: () => now,
  });
  const view = async () => {
    const v = await loop.view();
    return {
      blocked: v.blocked ?? null,
      prs: v.prs.map((p) => ({ n: p.number, task: p.taskId, stage: p.stage, ci: p.ci, fixes: p.fixes, why: p.why, review: p.review?.verdict ?? null })),
      merged: v.mergedSinceRelease,
      plan: v.plan ? { result: v.plan.result, version: v.plan.version, prs: v.plan.prs, note: v.plan.note ?? null } : null,
      lastRelease: v.lastRelease?.version ?? null,
      hold: v.releaseHold ?? null,
    };
  };
  return { loop, f, log, view, wait: (ms: number) => void (now += ms) };
}

async function loop(): Promise<Obj> {
  const cases: Obj[] = [];
  const run = async (why: string, o: LoopSetup, act: (p: Awaited<ReturnType<typeof loopOf>>) => Promise<Obj | void> = async (p) => p.loop.tick()) => {
    const p = await loopOf(o);
    const more = (await act(p)) ?? {};
    cases.push({ why, setup: o, ...more, view: await p.view(), github: p.f.calls, ...p.log });
  };
  const on = { autoMerge: true };
  /** A pass that opens, CI that ends so, and a second pass. */
  const through = (ci: Checks) => async (p: Awaited<ReturnType<typeof loopOf>>) => {
    await p.loop.tick();
    p.f.ci.set(SHA, ci);
    await p.loop.tick();
  };
  await run("no GitHub account", { connected: false, tasks: [task()] });
  await run("no project folder", { noFolder: true, tasks: [task()] });
  await run("origin is not GitHub", { origin: "https://example.com/x.git", tasks: [task()] });
  await run("pull requests off", { settings: { prs: false }, tasks: [task()] });
  await run("auto-merge off: it waits", { settings: { autoMerge: false }, tasks: [task()] }, through(green));
  await run("small, reviewed and green: it merges", { settings: on, tasks: [task()] }, through(green));
  await run("CI still runs", { settings: on, tasks: [task()] });
  await run("a bigger task", { settings: on, tasks: [task({ size: "M" })] }, through(green));
  await run("too many lines", { settings: { ...on, maxLines: 10 }, tasks: [task()] }, through(green));
  await run("outside the allowed paths", { settings: on, tasks: [task({ files: [{ path: "scripts/a.mjs", added: 1, removed: 0 }] })] }, through(green));
  await run("a failed check of its own", { settings: on, tasks: [task({ checks: [{ name: "paths", ok: false, note: "no" }] })] }, through(green));
  await run("a doubtful reviewer", { settings: on, tasks: [task()], review: '{"verdict":"doubtful","reasons":["unsure"]}' }, through(green));
  await run("no reviewer answers", { settings: on, tasks: [task()], review: null }, through(green));
  await run("another main branch", { settings: on, branch: "master", tasks: [task()] }, through(green));
  await run("CI fails: one fix run", { settings: on, tasks: [task()] }, through(red));
  await run("CI fails and the fix cannot be asked for", { settings: on, tasks: [task()], ciFixRefused: true }, through(red));
  const failed = [task()];
  await run("the fix run fails", { settings: on, tasks: failed }, async (p) => {
    await through(red)(p);
    failed[0] = task({ status: "failed" });
    await p.loop.tick();
  });
  await run("the merge is refused", { settings: on, tasks: [task()] }, async (p) => {
    p.f.failMerge();
    await through(green)(p);
  });
  const release = async (p: Awaited<ReturnType<typeof loopOf>>, ci: Checks) => {
    await through(green)(p);
    p.wait(13 * 60 * MIN);
    p.wait(11 * 60 * MIN);
    p.f.ci.set("b".repeat(40), ci);
    await p.loop.tick();
  };
  for (const [why, mode, ci, hold] of [["off", "off", green], ["dry run", "dry-run", green], ["on, CI red", "on", red], ["on, CI green", "on", green], ["held after a rollback", "on", green, "an update was rolled back"]] as const)
    await run(`release: ${why}`, { settings: { ...on, release: mode }, tasks: [task()], ...(hold ? { hold } : {}) }, (p) => release(p, ci));
  await run("a finished self-work run: pushed and opened", { settings: on, selfWork: "kesher-self/202612281200" });
  await run("a self-work run on a branch the loop may not push", { settings: on, selfWork: "main" });
  await run("no tap on a PR that is not in the list", {}, async (p) => ({ act: await refusal(() => p.loop.act(7, "merge")) }));
  await run("plan now with no GitHub account", { connected: false }, async (p) => ({ plan: await refusal(() => p.loop.planNow()), closeStale: await refusal(() => p.loop.closeStale()) }));
  return { part: "loop", cases };
}

async function watchdog(): Promise<Obj> {
  const cases: Obj[] = [];
  const run = async (why: string, o: { queued: number; status?: SelfWorkState["status"]; note?: string; busy?: boolean; restartFails?: boolean; moved?: number }, minutes: number[]) => {
    let now = T0;
    const calls: string[] = [];
    const dog = new SelfWorkWatchdog({
      now: () => now,
      localQueued: async () => o.queued,
      run: async () => (o.status ? { status: o.status, endedAt: T0, ...(o.note ? { note: o.note } : {}) } : undefined),
      busy: async () => !!o.busy,
      restart: async () => {
        calls.push("restart");
        if (o.restartFails) throw new Error("cannot");
      },
      handOff: async () => (calls.push("hand off"), o.moved ?? 1),
      notify: (title) => void calls.push(`notify ${title}`),
    });
    const looks: Obj[] = [];
    for (const at of minutes) {
      now = T0 + at * MIN;
      calls.length = 0;
      const action = await dog.tick();
      looks.push({ at, action: action.type, calls: [...calls] });
    }
    cases.push({ why, ...o, looks });
  };
  const times = [1, 11, 12, 30, 45, 90, 200, 400, 700];
  await run("nothing waits", { queued: 0, status: "failed" }, times);
  await run("the run works", { queued: 2, status: "running" }, times);
  await run("the inbox is busy", { queued: 2, status: "failed", busy: true }, times);
  await run("stopped by the user", { queued: 2, status: "stopped", note: "Stopped by you." }, times);
  await run("paused for a game", { queued: 2, status: "stopped", note: `${GAME_PAUSE_NOTE}: example` }, times);
  await run("a failed run", { queued: 2, status: "failed" }, times);
  await run("restarts that fail", { queued: 2, status: "failed", restartFails: true }, times);
  await run("nowhere to hand them", { queued: 2, status: "failed", moved: 0 }, times);
  return { part: "watchdog", cases };
}

interface Send {
  why: string;
  method: "GET" | "POST" | "PUT";
  url: string;
  body?: Obj;
  from?: "phone";
}
const send = async (app: ReturnType<typeof Fastify>, r: Send) => {
  const res = await app.inject({ method: r.method, url: r.url, remoteAddress: r.from === "phone" ? "192.168.7.20" : "127.0.0.1", ...(r.body ? { payload: r.body } : {}) });
  const reply = res.json() as Obj;
  return { ...r, status: res.statusCode, reply };
};

async function routes(): Promise<Obj> {
  const steps: Obj[] = [];
  // Autonomy: the settings and the taps.
  const config = { taskInbox: {} as { autonomy?: Obj } };
  let saved = 0;
  const app = Fastify();
  const { loop: idle } = await loopOf({ connected: false });
  await autonomyRoutes(app, { config, saveConfig: async () => void saved++ } as unknown as KesherServices, idle);
  const put = (why: string, body: Obj, from?: "phone"): Send => ({ why, method: "PUT", url: "/api/autonomy/settings", body, ...(from ? { from } : {}) });
  for (const r of [
    put("not a boolean", { prs: "yes" }),
    put("too many files", { maxFiles: 51 }),
    put("too few lines", { maxLines: 9 }),
    put("not a whole number", { releaseAfter: 1.5 }),
    put("an unknown release mode", { release: "now" }),
    put("the real release from a phone", { release: "on" }, "phone"),
    put("auto-merge from a phone", { autoMerge: true }, "phone"),
    { why: "a bad action", method: "POST", url: "/api/autonomy/prs/1/delete" },
    { why: "not a number", method: "POST", url: "/api/autonomy/prs/x/merge" },
    { why: "no such PR", method: "POST", url: "/api/autonomy/prs/1/merge" },
    { why: "plan now, blocked", method: "POST", url: "/api/autonomy/plan-now" },
    { why: "close stale, blocked", method: "POST", url: "/api/autonomy/stale/close" },
  ] satisfies Send[]) {
    const step = await send(app, r);
    // The accepted settings answer the whole view: kept as what was saved.
    steps.push(step.status === 200 ? { ...step, reply: config.taskInbox.autonomy } : step);
  }
  await app.close();

  // Self-work: who may start it, and on what.
  const home = join(root, "home");
  const repo = join(home, "example");
  await mkdir(join(repo, ".git"), { recursive: true });
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  const s = {
    paths: { root: join(root, "data") },
    config: { providers: [], activeModels: {}, selfWorkDir: home },
    registry: { listAllModels: async () => ({ models: [] }) },
    conversations: { open: async () => undefined, stop: () => undefined },
    notifier: { send: async () => undefined },
    driveGuard: { paused: false },
    saveConfig: async () => void saved++,
  } as unknown as KesherServices & { selfWork?: unknown; pauseRunsForGame?: (on: boolean, apps: string[]) => Promise<string[]> };
  const self = Fastify();
  await selfWorkRoutes(self, s);
  const start = (why: string, body: Obj, from?: "phone"): Send => ({ why, method: "POST", url: "/api/self-work/start", body, ...(from ? { from } : {}) });
  const step = async (r: Send, minGb = "0") => {
    process.env.KESHER_SELF_WORK_MIN_GB = minGb;
    const out = await send(self, r);
    if (typeof out.reply.error === "string") out.reply.error = out.reply.error.replace(/only [\d.]+ GB/, "only <n> GB");
    steps.push(out as unknown as Obj);
  };
  const body = { repo, goal: "an example goal" };
  await step(start("a new project from a phone", body, "phone"));
  await step(start("no folder", { goal: "x" }));
  await step(start("a relative folder", { repo: "example", goal: "x" }));
  await step(start("outside the home folder", { repo: join(root, "elsewhere"), goal: "x" }));
  (s.driveGuard as { paused: boolean }).paused = true;
  await step(start("the drive guard paused the agents", body), "0.000001");
  (s.driveGuard as { paused: boolean }).paused = false;
  await step(start("too little free space", body), "1000000000");
  await step(start("a model that is not text", { ...body, modelId: 5 }));
  await step(start("self-work not ready", body));
  await step({ why: "resume, not available", method: "POST", url: "/api/self-work/resume", body: {} });
  const real = await selfWork({ state: () => ({ status: "running", last: "" }) });
  s.selfWork = real.sw;
  await step(start("no goal", { repo }));
  await step({ why: "resume with no run", method: "POST", url: "/api/self-work/resume", body: {} });
  await step({ why: "a bad approval id", method: "POST", url: "/api/self-work/approve", body: { requestId: "x" } });
  await step({ why: "no request is waiting", method: "POST", url: "/api/self-work/approve", body: { requestId: "request-0001", decision: "allow" } });
  await step({ why: "the folder setting from a phone", method: "PUT", url: "/api/self-work/folder", body: { folder: home }, from: "phone" });
  await step({ why: "a folder that is not a full path", method: "PUT", url: "/api/self-work/folder", body: { folder: "example" } });
  await step({ why: "a notification from a phone", method: "POST", url: "/api/self-work/notify", body: {}, from: "phone" });
  await step({ why: "upgrade, not the worker", method: "POST", url: "/api/self-work/upgrade", body: {} });

  // A game: the running run is paused, and resumed when it closes.
  const game: Obj[] = [];
  const run: SelfWorkState = { id: "1", repo, goal: "an example goal", branch: "b", worktree: repo, check: "", convId: "chat-1", status: "running", startedAt: 0, until: 0, steps: 0, items: [], failures: 0 };
  const calls: string[] = [];
  s.selfWork = { current: run, pauseForGame: async () => (calls.push("pause"), (run.status = "stopped"), (run.note = `${GAME_PAUSE_NOTE}: example`), true), resume: async () => void calls.push("resume") };
  const pause = async (why: string, on: boolean) => {
    calls.length = 0;
    game.push({ why, on, held: await s.pauseRunsForGame!(on, ["example.exe"]), calls: [...calls] });
  };
  await pause("a game closes that paused nothing", false);
  await pause("a game starts", true);
  await pause("it starts again", true);
  await pause("it closes", false);
  await self.close();
  return { part: "routes", steps, saved, game };
}

async function main(): Promise<void> {
  root = await mkdtemp(join(tmpdir(), "loop-autonomy-"));
  const lines = [await starts(), await runs(), await loop(), await watchdog(), await routes()].map(masked);
  writeGolden("loop-autonomy", lines);
  await rm(root, { recursive: true, force: true });
}
await main();

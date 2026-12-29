import { UsageLog, type UsageEntry } from "./usage-log.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { agent } from "@agentclientprotocol/sdk";
import { AcpAgent } from "./acp.js";
import { parseClaudeLine, type ClaudeRunEnd } from "./claude-exec.js";
import { parseCodexLine, type CodexRunEnd } from "./codex-exec.js";
import { TaskInbox, type RunCmd, type TaskInboxDeps } from "./inbox-runner.js";
import { git, setup, sh } from "./inbox-test-kit.js";
import { rmRetry, waitFor } from "./test-util.js";

/**
 * The recorded scenarios of the task runner (WORK_PARTS "Task runner into kesherd", TR0). Each file in
 * `tools/identity/fixtures/inbox/` holds what goes in (task files, settings, what the fake agents and checks do, and the
 * user's actions) and `expect`: what the runner did (task states, git calls, asks, agent calls, notifications, the queue
 * file and the pushed branches). Here the runner must still do the recorded thing; kesherd's engine replays the same
 * files (TR10). The format is in docs/KESHERD.md, "The task engine". After an intended change of the runner:
 * `TASK_SCENARIOS_WRITE=1` rewrites `expect`. Made-up data only.
 */

// Hours, local days and dates in the record do not depend on the machine.
process.env.TZ = "UTC";
process.env.GIT_AUTHOR_DATE = process.env.GIT_COMMITTER_DATE = "2026-12-26T10:00:00Z";

const DIR = fileURLToPath(new URL("../../../tools/identity/fixtures/inbox/", import.meta.url));
/** The fake clock's start. */
const T0 = Date.UTC(2026, 11, 26, 10, 0, 0);
/** How long nothing may happen before a step counts as over. */
const QUIET_MS = 400;

/** One task file of the inbox branch. */
interface TaskSpec {
  id: string;
  executor: string;
  risk?: string;
  goal?: string;
  paths?: string;
  extra?: string;
}

/** What the fake `agy acp` does on one `session/prompt`, in this order. */
interface Turn {
  permissions?: Array<{ title: string; kind: string; input?: unknown }>;
  write?: Record<string, string>;
  say?: string;
  stop?: string;
  /** Does not answer until the session is cancelled. */
  hang?: boolean;
}

/** One run of a fake command-line agent: the JSON lines it prints, the files it writes, how it ends. */
interface CliRun {
  lines?: unknown[];
  write?: Record<string, string>;
  end?: Record<string, unknown>;
  hang?: boolean;
}

/** One action of the user (or of time). */
interface Step {
  do: string;
  id?: string;
  decision?: string;
  by?: string;
  here?: boolean;
  priority?: string;
  minutes?: number;
  note?: string;
  to?: string;
  /** `commitMain`: the files of a commit that reaches `main` (its title is `note`). */
  files?: Record<string, string>;
  settings?: Record<string, unknown>;
  input?: Record<string, unknown>;
  /** The step is over only when the task has this status (else: when nothing happens any more). */
  until?: { id: string; status: string };
}

interface Scenario {
  about: string;
  tasks: TaskSpec[];
  settings?: Record<string, unknown>;
  deps?: { agyByItself?: boolean; approvalMs?: number; board?: boolean; coder?: boolean; lead?: boolean; helpers?: boolean; proposals?: Array<{ id: string; screen: string; state: string }> };
  /** Files committed to `main` before the inbox starts. */
  main?: Record<string, string>;
  /** The models the fake coding connection lists (default: two plan models that count). */
  models?: string[];
  /** How long each coding run takes, so tasks made meanwhile are made before it ends. */
  coderMs?: number;
  /** No Codex run ends before this many have started: which work folder the last one gets must not depend on the machine. */
  codexTogether?: number;
  /** Models whose every run fails. */
  modelFails?: string[];
  /** The usage log before the inbox starts; with it, the recording keeps the log's suggestions. */
  usage?: UsageEntry[];
  /** Keeps every line the run wrote to the usage log (level, event, executor, task and words), not only suggestions. */
  usageLines?: boolean;
  /** The answers of the small model that reviews a diff, in order. */
  helpers?: Array<{ text: string; model: string }>;
  agy?: { models?: Array<{ modelId: string; name: string }>; turns: Turn[] };
  claude?: CliRun[];
  codex?: CliRun[];
  /** The answers of the check commands, in order; after the last, the last again. */
  checks?: Array<{ code: number; out: string }>;
  steps: Step[];
  expect?: unknown;
}

const taskFile = (t: TaskSpec) => `---
id: ${t.id}
title: Add a clear button ${t.id}
executor: ${t.executor}
risk: ${t.risk ?? "medium"}
allowed_paths: [${t.paths ?? "apps/**"}]
check: git status
max_files: 5
${t.extra ? `${t.extra}\n` : ""}---

## Goal
${t.goal ?? 'Add a "Clear all" button.'}

## Acceptance
The button empties the list.
`;

/** Replaces what differs between machines and runs (folders, commit ids, random ask ids) with names. */
function masker(root: string) {
  const asks = new Map<string, string>();
  const roots = [...new Set([root, root.replaceAll("\\", "/"), JSON.stringify(root).slice(1, -1)])].sort((a, b) => b.length - a.length);
  const text = (s: string): string => {
    let out = s;
    for (const r of roots) out = out.split(r).join("<root>");
    return out
      .replace(/<root>[^\s"'`]*/g, (p) => p.replace(/\\+/g, "/"))
      .replace(/\b[0-9a-f]{24}\b/g, (a) => asks.get(a) ?? (asks.set(a, `<ask${asks.size + 1}>`), asks.get(a)!))
      .replace(/\bpc-[0-9a-f]{8}\b/g, "pc-<host>")
      .replace(/\b(?=\d*[a-f])[0-9a-f]{7,64}\b/g, "<sha>");
  };
  const deep = (v: unknown): unknown => {
    if (typeof v === "string") return text(v);
    if (Array.isArray(v)) return v.map(deep);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined && typeof x !== "function").map(([k, x]) => [text(k), deep(x)]));
    return v;
  };
  return { text, deep };
}

/** The git commands that change something; the reads around them are each engine's own business. */
const WRITES = new Set(["add", "am", "apply", "branch", "checkout", "cherry-pick", "clean", "clone", "commit", "fetch", "merge", "mv", "pull", "push", "rebase", "reset", "rm", "stash", "switch", "update-ref", "worktree"]);
const TASK_ID = /\b[chr](?:-t)?-\d{8}-(?:next-|tokens-)?\d+\b/;

/**
 * Which list a git command belongs to, or undefined when it is not recorded. Flows that run beside each other (two
 * tasks, the inbox branch's commits) have their own lists, so the record does not depend on which one was faster.
 */
function gitList(where: string, args: string[]): string | undefined {
  let i = 0;
  while (args[i] === "-c") i += 2;
  const [verb = "", sub] = [args[i], args[i + 1]];
  // `worktree prune` only tidies; `worktree list`, `branch --list` and `branch --show-current` read. The worktree sweep
  // asks the last one whenever its turn comes, so it must not be part of a record.
  if (!WRITES.has(verb) || (verb === "worktree" && (sub === "prune" || sub === "list")) || (verb === "branch" && (args.includes("--list") || args.includes("--show-current")))) return undefined;
  const line = args.join(" ");
  const task = TASK_ID.exec(line)?.[0];
  if (task) return `task ${task}`;
  return line.includes("kesher-inbox") || where.endsWith("/inbox") ? "inbox branch" : where;
}

/** The record being made, and how busy the run is. */
class Recorder {
  readonly states: Record<string, string[]> = {};
  readonly git: Record<string, string[]> = {};
  readonly calls: Record<string, unknown[]> = {};
  at = 0;
  running = 0;
  /** Off once an inbox is "killed": nothing of it is recorded. */
  readonly alive = new Set<number>();
  generation = 0;

  touch(): void {
    this.at = performance.now();
  }

  /** Records one call in its list (one list per agent, work folder or task: see {@link gitList}). */
  call(gen: number, list: string, entry: unknown): void {
    this.touch();
    if (this.alive.has(gen)) (this.calls[list] ??= []).push(entry);
  }

  async busy<T>(f: () => Promise<T>): Promise<T> {
    this.running++;
    this.touch();
    try {
      return await f();
    } finally {
      this.running--;
      this.touch();
    }
  }
}

function writeAll(folder: string, files: Record<string, string> = {}) {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), body);
  }
}

const MODELS = [
  { modelId: "m-opus", name: "Claude Opus 5.5 (Thinking)" },
  { modelId: "m-flash", name: "Gemini 4 Flash" },
];

/** A fake `agy acp`; every call it gets is recorded. */
function fakeAgy(s: Scenario, rec: Recorder, gen: number, turn: () => Turn) {
  let cwd = "";
  const cancels: Array<() => void> = [];
  const models = s.agy?.models ?? MODELS;
  const choice = (current: string) => [{ type: "select" as const, id: "model", name: "Model", category: "model" as const, currentValue: current, options: models.map((m) => ({ value: m.modelId, name: m.name })) }];
  const got = (method: string, params: unknown) => rec.call(gen, "agy", { agy: method, params });
  return agent()
    .onRequest("initialize", ({ params }) => {
      got("initialize", params);
      return { protocolVersion: 1, agentInfo: { name: "fake-agy", version: "1" }, authMethods: [] };
    })
    .onRequest("session/new", ({ params }) => {
      got("session/new", params);
      cwd = params.cwd;
      return {
        sessionId: "s1",
        modes: { currentModeId: "default", availableModes: [{ id: "default", name: "Default" }, { id: "accept-edits", name: "Accept edits" }] },
        configOptions: choice(models[0]!.modelId),
      };
    })
    .onRequest("session/set_mode", ({ params }) => {
      got("session/set_mode", params);
      return {};
    })
    .onRequest("session/set_config_option", ({ params }) => {
      got("session/set_config_option", params);
      return { configOptions: choice(String(params.value)) };
    })
    .onNotification("session/cancel", ({ params }) => {
      got("session/cancel", params);
      cancels.splice(0).forEach((c) => c());
    })
    .onRequest("session/prompt", async ({ params, client }) => {
      got("session/prompt", params);
      const t = turn();
      const session = params.sessionId;
      for (const [i, p] of (t.permissions ?? []).entries()) {
        const toolCall = { toolCallId: `c${i + 1}`, title: p.title, kind: p.kind as "execute", ...(p.input !== undefined ? { rawInput: p.input } : {}) };
        await client.notify("session/update", { sessionId: session, update: { sessionUpdate: "tool_call", ...toolCall } });
        const r = await client.request("session/request_permission", { sessionId: session, toolCall, options: [{ optionId: "yes", name: "Allow", kind: "allow_once" }, { optionId: "no", name: "Reject", kind: "reject_once" }] });
        got("permission answer", (r as { outcome: unknown }).outcome);
      }
      writeAll(cwd, t.write);
      if (t.say) await client.notify("session/update", { sessionId: session, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: t.say } } });
      if (t.hang) {
        await new Promise<void>((r) => cancels.push(r));
        return { stopReason: "cancelled" as const };
      }
      return { stopReason: (t.stop ?? "end_turn") as "end_turn" };
    });
}

/** The next item of a script; after the last one, the last again. */
function script<T>(items: T[] | undefined, what: string): () => T {
  let i = 0;
  return () => {
    if (!items?.length) throw new Error(`The scenario has no ${what}.`);
    return items[Math.min(i++, items.length - 1)]!;
  };
}

async function play(s: Scenario) {
  const { root: made, repo: madeRepo } = await setup(Object.fromEntries(s.tasks.map((t) => [t.id, taskFile(t)])));
  const root = realpathSync.native(made);
  const repo = join(root, relative(made, madeRepo));
  const file = join(root, "inbox.json");
  if (s.main) {
    writeAll(repo, s.main);
    await sh(repo, "add", "-A");
    await sh(repo, "commit", "-q", "-m", "main files");
    await sh(repo, "push", "-q", "origin", "main");
  }
  const nextAnswer = script(s.helpers, "helper answer");
  const usageDir = join(root, "usage-log");
  for (const e of s.usage ?? []) writeAll(usageDir, { [`usage-${new Date(e.at).toISOString().slice(0, 10)}.jsonl`]: `${(s.usage ?? []).filter((x) => new Date(x.at).toDateString() === new Date(e.at).toDateString()).map((x) => JSON.stringify(x)).join("\n")}\n` });
  const mask = masker(root);
  const rec = new Recorder();
  let clock = T0;
  let settings: Record<string, unknown> = { enabled: true, repo, branch: "kesher-inbox", dailyCap: 10, commands: ["git status"], handoff: false, ...s.settings };
  const nextTurn = script(s.agy?.turns, "agy turn");
  const nextClaude = script(s.claude, "Claude run");
  const nextCodex = script(s.codex, "Codex run");
  let codexStarted = 0;
  const nextCheck = script(s.checks ?? [{ code: 0, out: "all good\n" }], "check");
  const board: Array<Record<string, unknown>> = [];

  /** The scripted part of a command-line agent's run; `hang` waits for Stop (or for ever after a restart). */
  const cli = async (run: CliRun, worktree: string, signal: AbortSignal) => {
    writeAll(worktree, run.write);
    if (run.hang) {
      rec.running--;
      await new Promise<void>((r) => signal.addEventListener("abort", () => r(), { once: true }));
      rec.running++;
    }
  };

  const build = (): TaskInbox => {
    const gen = ++rec.generation;
    rec.alive.add(gen);
    const record: RunCmd = (cwd, args) =>
      rec.busy(async () => {
        const where = mask.text(cwd);
        const list = gitList(where.replaceAll("\\", "/"), args);
        if (list && rec.alive.has(gen)) (rec.git[list] ??= []).push(mask.text(`${where}: ${args.join(" ")}`));
        return git(cwd, args);
      });
    const deps: TaskInboxDeps = {
      settings: () => settings,
      file,
      git: record,
      run: async (cwd, args) => {
        const r = nextCheck();
        rec.call(gen, `check ${mask.text(cwd)}`, { check: args.join(" "), code: r.code });
        return r;
      },
      startAgent: async (cwd, h) => {
        rec.call(gen, "agy", { agy: "start", in: cwd });
        return AcpAgent.connect(fakeAgy(s, rec, gen, nextTurn), h);
      },
      notify: (title, body, opts) => rec.call(gen, `notify ${TASK_ID.exec(`${opts?.path ?? ""} ${opts?.ref ?? ""} ${title} ${body}`)?.[0] ?? ""}`, { notify: title, body, ...(opts ?? {}) }),
      asksClosed: (ids) => rec.call(gen, "asksClosed", ids),
      busy: async () => ({ free: true, reasons: [] }),
      me: { username: "someone", home: join(root, "home", "someone") },
      now: () => clock,
      ...(s.usage || s.usageLines ? { usage: new UsageLog(usageDir, () => clock) } : {}),
      claimRetryMs: 10,
      // Result files are committed once, when the step is over: how many commits there are does not depend on speed.
      commitBatchMs: 3_600_000,
      commitBatchMaxMs: 3_600_000,
      watchEveryMs: 3_600_000,
      ...(s.deps?.agyByItself ? { agyByItself: true } : {}),
      ...(s.deps?.approvalMs ? { approvalMs: s.deps.approvalMs } : {}),
      ...(s.claude
        ? {
            claude: {
              check: async () => ({ installed: true, version: "2.5.0", loggedIn: true, account: "subscription" as const, plan: "max" }),
              quota: async () => undefined,
              run: ({ worktree, prompt, model, effort, maxTurns, commands, signal, onEvent }) =>
                rec.busy(async () => {
                  rec.call(gen, "claude", { claude: "run", in: worktree, model, effort, maxTurns, commands, prompt });
                  const run = nextClaude();
                  for (const line of run.lines ?? []) for (const e of parseClaudeLine(JSON.stringify(line))) onEvent(e);
                  await cli(run, worktree, signal);
                  return { code: 0, stderr: "", ...(run.end ?? {}) } as ClaudeRunEnd;
                }),
            },
          }
        : {}),
      ...(s.codex
        ? {
            codex: {
              check: async () => ({ installed: true, version: "0.73.0", loggedIn: true, account: "chatgpt" as const }),
              run: ({ worktree, prompt, model, effort, signal, onEvent }) =>
                rec.busy(async () => {
                  rec.call(gen, "codex", { codex: "run", in: worktree, model, effort, prompt });
                  const run = nextCodex();
                  const nth = codexStarted++;
                  if (s.codexTogether && !run.hang) {
                    await waitFor(() => codexStarted >= s.codexTogether!, 30_000);
                    // In the order they started, as recorded: a run ends only once the task before it is finished.
                    if (nth) await waitFor(() => tasksNow()[nth - 1]?.status !== "running", 30_000);
                  }
                  for (const line of run.lines ?? []) for (const e of parseCodexLine(JSON.stringify(line))) onEvent(e);
                  await cli(run, worktree, signal);
                  return { code: 0, ok: true, text: "", stderr: "", ...(run.end ?? {}) } as CodexRunEnd;
                }),
            },
          }
        : {}),
      ...(s.deps?.coder
        ? {
            coder: {
              ready: () => true,
              models: async () => s.models ?? ["opencode-go/mimo-v2.6-flash", "opencode-go/mimo-v2.6-pro"],
              free: {},
              run: ({ worktree, model, title, prompt, paths, run }) =>
                rec.busy(async () => {
                  rec.call(gen, "coder", { coder: "run", in: worktree, model, title, paths, run, prompt });
                  if (s.modelFails?.includes(model)) throw new Error("the model is overloaded");
                  if (s.coderMs) await new Promise((r) => setTimeout(r, s.coderMs));
                  writeAll(worktree, { "apps/a.ts": "export const a = 7;\n" });
                  return { text: "Changed apps/a.ts." };
                }),
            },
          }
        : {}),
      ...(s.deps?.helpers
        ? {
            helpers: {
              ask: async ({ system, prompt, canTrain }) => {
                rec.call(gen, "helpers", { helpers: "ask", system, prompt, canTrain });
                return nextAnswer();
              },
              look: async () => undefined,
            },
          }
        : {}),
      ...(s.deps?.lead ? { forClaude: (kind: string, text: string) => rec.call(gen, "forClaude", { kind, text }) } : {}),
      ...(s.deps?.board
        ? {
            board: {
              read: async () => ({ tasks: board }),
              change: async (by: string, ops: Array<Record<string, unknown>>) => {
                rec.call(gen, `board ${TASK_ID.exec(JSON.stringify(ops))?.[0] ?? by}`, { board: by, ops });
                const added = ops.filter((o) => o.op === "add").map((o) => ({ ...o, id: `b${board.length + 1}`, state: "open" }));
                board.push(...added);
                return { tasks: board, added };
              },
            } as unknown as NonNullable<TaskInboxDeps["board"]>,
          }
        : {}),
    };
    const inbox = new TaskInbox(deps);
    if (s.deps?.proposals) inbox.useDesignProposals(async () => s.deps!.proposals!);
    inbox.onChange(() => {
      rec.touch();
      if (!rec.alive.has(gen)) return;
      for (const t of (inbox as unknown as { saved: { tasks: Array<{ id: string; status: string; note?: string }> } }).saved.tasks) {
        const state = mask.text(t.note ? `${t.status}: ${t.note}` : t.status);
        const list = (rec.states[t.id] ??= []);
        if (list.at(-1) !== state) list.push(state);
      }
    });
    return inbox;
  };

  let inbox = build();
  const tasksNow = () => (inbox as unknown as { saved: { tasks: Array<Record<string, unknown>> } }).saved.tasks;
  const taskStates = () => Object.fromEntries(tasksNow().map((t) => [t.id, `${String(t.status)} ${String(t.runBy)}${t.runAsk ? " (asks to run)" : ""}${t.pending ? " (asks a step)" : ""}`]));
  // What the recording has for each step, waited for before "quiet": on a loaded machine a run can be silent longer
  // than QUIET_MS while still under way. A runner that does not get there goes on after the wait, and the comparison fails.
  const recorded = (s.expect as { steps?: Array<{ tasks: Record<string, string> }> } | undefined)?.steps;
  const settle = async (step: number, until?: Step["until"]) => {
    const want = process.env.TASK_SCENARIOS_WRITE ? undefined : recorded?.[step]?.tasks;
    if (want) await waitFor(() => isDeepStrictEqual(taskStates(), want), 30_000).catch(() => undefined);
    rec.touch();
    const quiet = () => waitFor(
      () => (until ? tasksNow().some((t) => t.id === until.id && t.status === until.status) : true) && rec.running === 0 && performance.now() - rec.at > QUIET_MS,
      60_000,
    );
    await quiet();
    await inbox.mirrorSettled();
    await inbox.flushCommits();
    await quiet();
  };

  const act = async (step: Step): Promise<unknown> => {
    const id = step.id!;
    const by = step.by ?? "phone";
    const pending = () => tasksNow().find((t) => t.id === id) as { runAsk?: { requestId: string }; pending?: { requestId: string } } | undefined;
    switch (step.do) {
      case "sync": return inbox.sync();
      case "add": return (await inbox.add(step.input as Parameters<TaskInbox["add"]>[0])).id;
      case "askRun": return void (await inbox.askRun(id));
      case "run": return void (await inbox.run(id, step.here ? { here: true } : { approvedBy: by }));
      case "answerRun": return (await inbox.answerRun(pending()?.runAsk?.requestId ?? "gone", step.decision as "allow", by))?.id ?? "no such ask";
      case "answer": return inbox.answer(id, pending()?.pending?.requestId ?? "gone", step.decision as "allow");
      case "stop": return inbox.stop(id);
      case "queueAdd": return void (await inbox.queueAdd(id, by));
      case "queueRemove": return void (await inbox.queueRemove(id));
      case "loop": return void (await inbox.loopTick());
      case "review": return inbox.review(id);
      case "reviewDecide": return void (await inbox.reviewDecide(id, step.decision as "approved", by, { note: step.note }));
      case "reassign": return void (await inbox.reassign(id, step.to as "local"));
      case "skip": return void (await inbox.skip(id, step.note));
      case "release": return void (await inbox.release(id));
      case "recheck": return inbox.recheckSensitivity();
      case "open": return inbox.executorOpen(id, step.to as "local");
      case "markBuilt": return void (await inbox.markBuilt(id, step.note));
      case "onlyThis": return void (await inbox.setOnlyThis(id, true));
      case "setPriority": return void (await inbox.setPriority(id, step.priority as "high"));
      case "advance": return void (clock += step.minutes! * 60_000);
      case "commitMain": {
        writeAll(repo, step.files);
        await sh(repo, "add", "-A");
        await sh(repo, "commit", "-q", "-m", step.note!);
        return void (await sh(repo, "push", "-q", "origin", "main"));
      }
      case "settings": return void (settings = { ...settings, ...step.settings });
      case "restart": {
        // A kill: the old inbox is abandoned where it stands (its agent never answers) and a new one reads the file.
        rec.alive.clear();
        inbox = build();
        return void (await inbox.list());
      }
      default: throw new Error(`Unknown step: ${step.do}`);
    }
  };

  try {
    const steps: unknown[] = [];
    for (const step of s.steps) {
      let result: unknown;
      try {
        result = await act(step);
      } catch (e) {
        const err = e as Error & { statusCode?: number; status?: number; code?: unknown };
        result = { error: err.message, code: err.statusCode ?? err.status ?? err.code };
      }
      await settle(steps.length, step.until);
      steps.push({
        do: step.do,
        ...(step.id ? { id: step.id } : {}),
        ...(result !== undefined ? { result } : {}),
        tasks: taskStates(),
        lines: inbox.queues(),
      });
    }
    const queue = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as unknown) : {};
    const origin = join(root, "origin.git");
    const branches: Record<string, unknown> = {};
    for (const b of (await sh(origin, "for-each-ref", "--format=%(refname:short)", "refs/heads")).split(/\r?\n/).sort()) {
      if (b === "main") continue;
      branches[b] = { files: (await sh(origin, "ls-tree", "-r", "--name-only", b)).split(/\r?\n/), commits: (await sh(origin, "log", "--format=%s", b)).split(/\r?\n/) };
    }
    // `stops` (the reason of every stop) is left out: kesherd's engine replays these recordings and does not keep it yet.
    const usage = s.usage ? { usage: await new UsageLog(usageDir).read({ level: "suggestion" }) } : {};
    const lines = s.usageLines ? { usageLines: (await new UsageLog(usageDir).read()).map(({ level, event, executor, task, why }) => ({ level, event, executor, task, why })) } : {};
    return JSON.parse(JSON.stringify(mask.deep({ steps, states: rec.states, git: rec.git, calls: rec.calls, queue, branches, ...usage, ...lines })), (k, v: unknown) => (k === "stops" ? undefined : v)) as unknown;
  } finally {
    rec.alive.clear();
    await inbox.stopAll().catch(() => undefined);
    await rmRetry(root);
  }
}

/** Two tasks run side by side, so only the order of one task's usage lines is fixed: group them by task, stably. */
function byTask(out: unknown): unknown {
  const lines = (out as { usageLines?: Array<{ task?: string }> }).usageLines;
  return lines ? { ...(out as object), usageLines: [...lines].sort((a, b) => (a.task ?? "").localeCompare(b.task ?? "")) } : out;
}

for (const name of readdirSync(DIR).filter((f) => f.endsWith(".json")).sort()) {
  test(`the runner does what scenario ${name} recorded`, async () => {
    const path = join(DIR, name);
    const s = JSON.parse(readFileSync(path, "utf8")) as Scenario;
    const got = await play(s);
    if (process.env.TASK_SCENARIOS_WRITE) writeFileSync(path, `${JSON.stringify({ ...s, expect: got }, null, 1)}\n`);
    else assert.deepEqual(byTask(got), byTask(s.expect));
  });
}

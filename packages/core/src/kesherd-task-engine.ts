/**
 * The task runner in kesherd, seen from the app (WORK_PARTS TR9; docs/KESHERD.md, "The app side"): a
 * {@link TaskEngine} over kesherd's `/api/task-engine` routes, and the server of the engine's host calls
 * (`POST /v1/task-engine`) with the app's own executor code. Nothing selects it yet (TR11).
 *
 * kesherd trusts `x-kesher-by`: it is set here only from a method's own verified argument, never from a request's
 * headers. Methods without such an argument are called by app code that has already checked its caller, and name this
 * computer (`pc`). The GitHub sign-in token and the model connections' keys go to a loopback kesherd with an engine only, are never written or logged.
 */
import { randomBytes } from "node:crypto";
import { codexSettingsOf, type ChatCodeView, type ClaudeState, type CodexState, type DispatchLogRow, type DispatchRanking, type DispatchStat, type FailureSummary, type InboxApprovalAsk, type InboxRunAsk, type InboxState, type InboxTaskView, type LeaseEvent, type LimitStatusRow, type OpenWorkItem, type StepRule, type TaskReview } from "@kesher/shared";
import type { HandedKey } from "./kesherd-keys.js";
import type { ChatCodeCheck, ChatCodeFields } from "./chat-code-view.js";
import { codexCheckBlock, type CodexRunEnd } from "./codex-exec.js";
import type { DispatchMeasure } from "./dispatch-ask.js";
import type { MessageAskInfo, TaskEngine } from "./inbox-engine.js";
import type { TaskInboxDeps } from "./inbox-runner.js";
import { isLoopbackUrl, pickKesherd, type KesherdLink, type KesherdTarget } from "./kesherd-probe.js";
import { workItemsCache } from "./one-list-inputs.js";
import type { UsageDay, UsageEntry, UsageQuery } from "./usage-log.js";
import type { CleanupResult, RecoverResult } from "./worktree-cleanup.js";

/** The executor code and the facts of this PC that the engine asks the app for (the same ones today's runner gets). */
export type KesherdEngineHost = Pick<TaskInboxDeps, "settings" | "notify" | "asksClosed" | "board" | "coder" | "research" | "batchProvider" | "helpers" | "dispatchModel" | "busy" | "gameActive" | "heavy" | "selfWorkDown" | "draining" | "lowSpace" | "progress" | "progressEnd" | "saveReport" | "forClaude" | "onStuckStop" | "chatCodeChanged" | "codex" | "me"> & {
  /** The local media and engine runs in progress (local-runs.ts). */
  localRuns?: () => unknown[];
};

/** What the adapter is built from. */
export interface KesherdEngineOptions {
  /** From kesherdTarget (kesherd started by hand). */
  target: KesherdTarget;
  /** The desktop app's own kesherd; used first when it runs. */
  link?: () => KesherdLink | undefined;
  /** The app's data folder. */
  dataDir: string;
  host: KesherdEngineHost;
  /** The interface language, the work folders' root and the time zone (minutes ahead of UTC), sent with the settings. */
  copy?: () => { lang?: string; worktreesRoot?: string; zone?: number };
  /** The GitHub sign-in token now, when there is one. */
  githubToken?: () => string | undefined;
  /** The model connections' keys now (kesherd-keys.ts); kesherd holds them in memory only. */
  providerKeys?: () => HandedKey[];
  /** fetch (a fake in tests). */
  fetch?: typeof fetch;
  /** The longest pause between two tries while kesherd cannot be reached (default 30 s). */
  retryMaxMs?: number;
}

type Obj = Record<string, unknown>;
type HostCall = { id: number; name: string; args: Obj };
type Done = { id: number; result?: unknown; error?: string };
type MessageAnswer = "allow" | "deny" | "timeout";

/** Host calls kesherd forgets once handed out, and those it keeps until the app says it has handled them. */
const NO_ACK = new Set(["progress", "progressEnd", "changed", "cancel"]);
const KEPT = new Set(["notify", "asksClosed", "messageAnswered", "saveReport", "forClaude", "onStuckStop", "chatCodeChanged"]);
/** Calls into the engine that may take minutes (git, a chat that opens, a report). */
const SLOW = new Set(["handToChat", "chatCodeSubmit", "savingsPass", "docFiles", "workList", "recoverForChat", "cleanForSpace", "sweepWorktreesOnce", "stopAll", "flushCommits", "spaceStatus"]);
const CALL_MS = 60_000;
/** The longest the goodbye may hold up the app's closing. */
const BYE_MS = 2000;
const SLOW_MS = 10 * 60_000;
/** The long poll's wait, in seconds (kesherd's most). */
const WAIT_S = 20;
/** kesherd takes at most 8 MiB an exchange. */
const MAX_ANSWER = 7 * 1024 * 1024;
const ASK_MS = 30 * 60_000;

const fail = (message: string, code: number): Error & { code: number } => Object.assign(new Error(message), { code });
const notYet = (what: string) => fail(`The kesherd task engine cannot do this yet: ${what}.`, 501);
const str = (v: unknown): string => {
  if (typeof v !== "string") throw new Error("The engine sent no text where one is needed.");
  return v;
};

/** One path part; `.` and `..` would name another route. */
function segment(id: string): string {
  if (!id || id === "." || id === "..") throw fail("No such task.", 404);
  return encodeURIComponent(id);
}

/** The {@link TaskEngine} of a runner that lives in kesherd. */
export class KesherdTaskEngine implements TaskEngine {
  private readonly listeners = new Set<() => void>();
  private readonly stopping = new AbortController();
  private looping: Promise<void> | undefined;
  private connected = false;
  /** Counts the hellos: a restarted kesherd numbers its calls from 1 again. */
  private hellos = 0;
  private sentCopy: string | undefined;
  private done: Done[] = [];
  private readonly running = new Map<number, AbortController>();
  private readonly messageAsks = new Map<string, (a: MessageAnswer | Error) => void>();
  private readonly openers = new Map<string, () => Promise<string>>();
  private proposals: (() => Promise<ReadonlyArray<{ id: string; screen: string; state: string }>>) | undefined;
  private readonly open = new Map<string, boolean>();
  private refreshing: Promise<void> | undefined;
  private stale = false;
  private seen: {
    running?: { id: string; title: string } | undefined;
    asks: ReturnType<TaskEngine["openAsks"]>;
    steps: ReturnType<TaskEngine["openSteps"]>;
    limits: LimitStatusRow[];
    models: string[];
    backlog: ReturnType<TaskEngine["researchBacklog"]>;
    agQuota?: { left: number; resetAt?: number } | undefined;
    cleanup?: InboxState["cleanup"];
  } = { asks: [], steps: [], limits: [], models: [], backlog: { byWho: {}, lead: [], made: 0 } };
  readonly workItems: { now: () => OpenWorkItem[]; fresh: () => Promise<OpenWorkItem[]> } = workItemsCache(() => this.workList());

  /** @param o - Where kesherd is, and what the app gives the engine. */
  constructor(private readonly o: KesherdEngineOptions) {}

  // ---- The wire ----

  /** One request to a loopback kesherd, with its token; a redirect is refused so no body is sent elsewhere. */
  private async send(method: string, path: string, body: unknown, by: string | undefined, ms: number, signal?: AbortSignal): Promise<{ status: number; value: unknown }> {
    const { target } = await pickKesherd(this.o.target, this.o.link?.());
    if (!target.token || !isLoopbackUrl(target.url)) throw fail("The task engine (kesherd) is not set up.", 503);
    let r: Response;
    let text: string;
    try {
      r = await (this.o.fetch ?? fetch)(`${target.url}${path}`, {
        method,
        redirect: "error",
        headers: { authorization: `Bearer ${target.token}`, "x-kesher-data": encodeURIComponent(this.o.dataDir), ...(by ? { "x-kesher-by": encodeURIComponent(by) } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.any([AbortSignal.timeout(ms), ...(signal ? [signal] : [])]),
      });
      text = await r.text();
    } catch {
      // The cause may name the request: only this is told.
      throw fail("The task engine (kesherd) is not reachable.", 503);
    }
    let value: unknown;
    try {
      value = text ? JSON.parse(text) : undefined;
    } catch {
      throw fail("The task engine sent an answer that cannot be read.", 502);
    }
    return { status: r.status, value };
  }

  /** An engine route's answer, or its refusal thrown with the status as `code`. */
  private async route<T>(method: string, path: string, body?: unknown, by?: string, ms = CALL_MS): Promise<T> {
    const r = await this.send(method, `/api/task-engine${path}`, body, by, ms);
    if (r.status === 200) return r.value as T;
    const error = (r.value as { error?: unknown } | undefined)?.error;
    throw fail(typeof error === "string" ? error : `The task engine refused (${r.status}).`, r.status);
  }

  /** A method without a route of its own (`POST /call/<name>`, `{"args": [...]}`); only this computer may. */
  private async call<T>(name: string, ...args: unknown[]): Promise<T> {
    const value = await this.route<T | null>("POST", `/call/${name}`, { args }, "pc", SLOW.has(name) ? SLOW_MS : CALL_MS);
    return (value ?? undefined) as T;
  }

  private async onTask<T = InboxTaskView>(method: string, id: string, rest: string, body?: unknown, by?: string): Promise<T> {
    return this.route<T>(method, `/tasks/${segment(id)}${rest}`, body, by);
  }

  // ---- The host channel ----

  private async exchange(body: Obj, ms: number): Promise<HostCall[]> {
    const r = await this.send("POST", "/v1/task-engine", body, undefined, ms, this.stopping.signal);
    const calls = (r.value as { calls?: unknown } | undefined)?.calls;
    if (r.status !== 200 || !Array.isArray(calls)) throw fail("No task engine there.", 503);
    return calls as HostCall[];
  }

  /** Connects, then takes and serves calls until {@link close}. The token is sent only after kesherd answered. */
  private async loop(): Promise<void> {
    let pause = 1000;
    while (!this.stopping.signal.aborted) {
      const done = this.done.splice(0);
      try {
        // What is already answered goes first: a hello would send its note again.
        const hello = !this.connected && !done.length;
        const github = this.connected ? { github: this.o.githubToken?.() ?? null } : {};
        const keys = this.connected && this.o.providerKeys ? { keys: this.o.providerKeys() } : {};
        if (hello) {
          // The new connection fails the questions of the last one: their late answers must not meet new ids.
          this.hellos++;
          this.running.forEach((r) => r.abort());
          this.running.clear();
        }
        const at = Date.now();
        const calls = await this.exchange({ ...(hello ? { hello: true } : {}), ...github, ...keys, ...(done.length ? { done } : {}), wait: this.connected ? WAIT_S : 0 }, (WAIT_S + 15) * 1000);
        calls.forEach((c) => void this.serve(c));
        if (hello) {
          this.connected = true;
          this.sentCopy = undefined;
          void this.refresh();
        }
        // Not awaited: the engine's answer may itself need a host call.
        else if (this.connected && !calls.length && Date.now() - at < 200) await this.sleep(200);
        if (this.connected) void this.pushSettings().catch(() => undefined);
        pause = 1000;
      } catch {
        this.done.unshift(...done);
        this.connected = false;
        await this.sleep(pause);
        pause = Math.min(pause * 2, this.o.retryMaxMs ?? 30_000);
      }
    }
  }

  private sleep(ms: number): Promise<void> {
    const signal = this.stopping.signal;
    return new Promise((resolve) => {
      if (signal.aborted) return resolve();
      const end = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", end);
        resolve();
      };
      const timer = setTimeout(end, Math.min(ms, this.o.retryMaxMs ?? ms));
      timer.unref();
      signal.addEventListener("abort", end);
    });
  }

  /** Sends an answer at once, not at the long poll's end. */
  private async flush(): Promise<void> {
    const done = this.done.splice(0);
    if (!done.length) return;
    try {
      (await this.exchange({ done, wait: 0 }, CALL_MS)).forEach((c) => void this.serve(c));
    } catch {
      this.done.unshift(...done);
    }
  }

  private async serve(c: HostCall): Promise<void> {
    const stop = new AbortController();
    this.running.set(c.id, stop);
    const hellos = this.hellos;
    let answer: Done;
    try {
      const result = await this.hostCall(c.name, c.args ?? {}, stop.signal);
      answer = { id: c.id, result: result ?? null };
      if (Buffer.byteLength(JSON.stringify(answer)) > MAX_ANSWER) answer = { id: c.id, error: "The answer is too large." };
    } catch (e) {
      // A kept note that failed is not acknowledged: the next app gets it again.
      if (KEPT.has(c.name)) return;
      answer = { id: c.id, error: e instanceof Error ? e.message.slice(0, 2000) : "failed" };
    } finally {
      if (this.running.get(c.id) === stop) this.running.delete(c.id);
    }
    if (NO_ACK.has(c.name) || hellos !== this.hellos) return;
    this.done.push(answer);
    await this.flush();
  }

  /** One host call (`tasks/app_link.rs`, `CALLS`; the arguments are listed in docs/KESHERD.md). */
  private async hostCall(name: string, a: Obj, signal: AbortSignal): Promise<unknown> {
    const h = this.o.host;
    const cannot = (): never => {
      throw new Error(`This KesherAI cannot do ${name}.`);
    };
    const need = <T>(x: T | undefined): T => (x === undefined ? cannot() : x);
    switch (name) {
      case "notify":
        return h.notify(str(a.title), str(a.body), a.opts as Parameters<KesherdEngineHost["notify"]>[2]);
      case "asksClosed":
        return h.asksClosed?.(a.ids as string[]);
      case "messageAnswered":
        return this.messageAsks.get(str(a.requestId))?.(a.answer === "allow" || a.answer === "timeout" ? a.answer : "deny");
      case "saveReport":
        return void (await h.saveReport?.(str(a.name), str(a.text)));
      case "forClaude":
        return h.forClaude?.(str(a.kind), str(a.text));
      case "onStuckStop":
        return h.onStuckStop?.(a.record as Parameters<NonNullable<KesherdEngineHost["onStuckStop"]>>[0]);
      case "chatCodeChanged":
        return h.chatCodeChanged?.();
      case "progress":
        return h.progress?.(a.note as Parameters<NonNullable<KesherdEngineHost["progress"]>>[0]);
      case "progressEnd":
        return h.progressEnd?.(str(a.ref));
      case "changed":
        await this.refresh();
        return this.listeners.forEach((cb) => cb());
      case "cancel":
        return this.running.get(Number(a.id))?.abort();
      case "board.read":
        return need(h.board).read();
      case "board.change": {
        const by = a.by === "claude" || a.by === "roee" || a.by === "kesher" ? a.by : cannot();
        return need(h.board).change(by, a.changes as Parameters<NonNullable<KesherdEngineHost["board"]>["change"]>[1], typeof a.rev === "number" ? a.rev : undefined);
      }
      case "chat.open": {
        const id = str(a.id);
        const open = need(this.openers.get(id));
        this.openers.delete(id);
        return { title: await open() };
      }
      case "coder.ready":
        return h.coder?.ready() ?? false;
      case "coder.models":
        return need(h.coder).models();
      case "coder.free": {
        const free = h.coder?.free ?? {};
        const f = need(Object.hasOwn(free, str(a.id)) ? free[str(a.id)] : undefined);
        if (a.do === "ready") return f.ready();
        if (a.do === "refused") return f.refused?.() ?? false;
        if (a.do === "models") return f.models();
        if (a.do === "usage") return f.usage?.();
        if (a.do === "probe") return need(f.probe)(str(a.model), signal);
        return cannot();
      }
      case "coder.run": {
        // The run guard's steps and hint are not carried (stage two); the model is checked by `run` itself.
        const o = a as unknown as Parameters<NonNullable<KesherdEngineHost["coder"]>["run"]>[0];
        return need(h.coder).run({ worktree: str(a.worktree), title: str(a.title), prompt: str(a.prompt), model: str(a.model), signal, onStep: () => undefined, ...(o.paths ? { paths: o.paths } : {}), ...(o.run ? { run: o.run } : {}), ...(o.thinking ? { thinking: o.thinking } : {}) });
      }
      case "research.ready":
        return h.research?.ready() ?? false;
      case "research.run":
        return need(h.research).run(str(a.question), signal);
      case "research.viaModel":
        return need(h.research?.viaModel)(str(a.question), str(a.model), signal);
      case "batch.create":
        return need(h.batchProvider?.(str(a.provider))).submit(a.items as Parameters<NonNullable<ReturnType<NonNullable<KesherdEngineHost["batchProvider"]>>>["submit"]>[0], signal);
      case "batch.poll":
        return need(h.batchProvider?.(str(a.provider))).poll(str(a.batchId), signal);
      case "batch.results":
        return (await need(h.batchProvider?.(str(a.provider))).poll(str(a.batchId), signal)).results ?? [];
      case "helpers.ask":
        return need(h.helpers).ask({ system: str(a.system), prompt: str(a.prompt), signal, canTrain: a.canTrain === true });
      case "helpers.look":
        return need(h.helpers).look({ system: str(a.system), prompt: str(a.prompt), signal });
      case "dispatchModel.ask": {
        const ask = need(await need(h.dispatchModel).ask(str(a.model), Number(a.threads)));
        return ask(str(a.system), str(a.user), a.schema as Record<string, unknown>, signal, { strict: a.strict === true });
      }
      case "dispatchModel.peakRssMb":
        return need(h.dispatchModel).peakRssMb();
      case "designProposals":
        return (await this.proposals?.()) ?? [];
      case "busy":
        return h.busy({ view: a.view === true });
      case "gameActive":
        return h.gameActive?.() ?? false;
      case "heavy":
        return h.heavy?.();
      case "localRuns":
        return h.localRuns?.() ?? [];
      case "selfWorkDown":
        return h.selfWorkDown?.() ?? false;
      case "draining":
        return h.draining?.() ?? false;
      case "lowSpace":
        return h.lowSpace?.() ?? false;
      default:
        return cannot();
    }
  }

  /** The settings copy, when it changed since the last one sent. */
  private async pushSettings(): Promise<void> {
    const copy = { settings: this.o.host.settings(), me: this.o.host.me ?? {}, ...this.o.copy?.() };
    const text = JSON.stringify(copy);
    if (text === this.sentCopy) return;
    this.sentCopy = text;
    await this.route("PUT", "/settings", copy, "pc").catch((e) => {
      this.sentCopy = undefined;
      throw e;
    });
  }

  /** Reads again what the synchronous methods answer from; one read at a time, with one more after a change. */
  private refresh(): Promise<void> {
    this.stale = true;
    this.refreshing ??= (async () => {
      while (this.stale) {
        this.stale = false;
        const read = <T>(name: string, set: (v: T | undefined) => void) => this.call<T | undefined>(name).then(set, () => undefined);
        await Promise.all([
          read<{ id: string; title: string }>("runningTask", (v) => (this.seen.running = v)),
          read<ReturnType<TaskEngine["openAsks"]>>("openAsks", (v) => (this.seen.asks = v ?? [])),
          read<ReturnType<TaskEngine["openSteps"]>>("openSteps", (v) => (this.seen.steps = v ?? [])),
          read<LimitStatusRow[]>("limitsView", (v) => (this.seen.limits = v ?? [])),
          read<string[]>("modelNames", (v) => (this.seen.models = v ?? [])),
          read<ReturnType<TaskEngine["researchBacklog"]>>("researchBacklog", (v) => v && (this.seen.backlog = v)),
          read<{ left: number; resetAt?: number }>("agQuotaSummary", (v) => (this.seen.agQuota = v)),
          read<InboxState["cleanup"]>("lastCleanup", (v) => (this.seen.cleanup = v)),
        ]);
      }
    })().finally(() => (this.refreshing = undefined));
    return this.refreshing;
  }

  // ---- TaskEngine: lifecycle ----

  /** @inheritdoc */
  start(): void {
    if (this.stopping.signal.aborted) return;
    this.looping ??= this.loop();
    if (this.connected) void this.pushSettings().catch(() => undefined);
  }

  /** Ends the host channel (the app closes) and takes back the token and the keys; kesherd's runs go on. */
  async close(): Promise<void> {
    this.stopping.abort();
    this.running.forEach((r) => r.abort());
    await this.looping;
    if (!this.connected) return;
    this.connected = false;
    // A kesherd that does not hear it drops them by itself once the exchanges stop.
    await this.send("POST", "/v1/task-engine", { bye: true, keys: null, github: null, wait: 0 }, undefined, BYE_MS).catch(() => undefined);
  }

  /** @inheritdoc */
  async stopAll(): Promise<void> {
    await this.pushSettings().catch(() => undefined);
    await this.call("stopAll");
  }
  /** @inheritdoc */
  async sync(opts?: { fresh?: boolean }): Promise<void> {
    await this.route("POST", "/sync", { fresh: opts?.fresh === true }, "pc", SLOW_MS);
  }
  /** @inheritdoc */
  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
  /** @inheritdoc */
  flushCommits(): Promise<void> {
    return this.call("flushCommits");
  }
  /** @inheritdoc */
  useDesignProposals(list: () => Promise<ReadonlyArray<{ id: string; screen: string; state: string }>>): void {
    this.proposals = list;
  }

  // ---- Reads ----

  /** @inheritdoc */
  state(here: boolean, tzOffsetMinutes?: number): Promise<InboxState> {
    return this.route("GET", tzOffsetMinutes === undefined ? "" : `?tz=${tzOffsetMinutes}`, undefined, here ? "pc" : undefined);
  }
  /** @inheritdoc */
  list(): Promise<InboxTaskView[]> {
    return this.call("list");
  }
  /** @inheritdoc */
  task(id: string): Promise<InboxTaskView> {
    return this.onTask("GET", id, "");
  }
  /** @inheritdoc */
  runningTask(): { id: string; title: string } | undefined {
    return this.seen.running;
  }
  /** @inheritdoc */
  repoFolder(): string | undefined {
    return this.o.host.settings().repo || undefined;
  }
  /** @inheritdoc */
  busyNow(): Promise<boolean> {
    return this.call("busyNow");
  }
  /** @inheritdoc */
  review(id: string, openPr?: number): Promise<TaskReview> {
    return this.onTask("GET", id, `/review${openPr === undefined ? "" : `?openPr=${openPr}`}`);
  }
  /** @inheritdoc */
  failures(days: number): Promise<FailureSummary> {
    return this.route("GET", `/failures?days=${days}`);
  }
  /** @inheritdoc */
  usageLog(q: UsageQuery): Promise<{ entries: UsageEntry[]; totals: UsageDay[] }> {
    return this.call("usageLog", q);
  }
  /** @inheritdoc */
  limitsView(): LimitStatusRow[] {
    return this.seen.limits.filter((r) => r.until > Date.now());
  }
  /** @inheritdoc */
  quotaMoves(): Promise<Array<{ from: InboxTaskView["runBy"]; to: InboxTaskView["runBy"] }>> {
    return this.call("quotaMoves");
  }
  /** @inheritdoc */
  modelNames(): string[] {
    return this.seen.models;
  }
  /** @inheritdoc */
  workList(): Promise<string | undefined> {
    return this.call("workList");
  }
  /** @inheritdoc */
  docFiles(names: readonly string[]): Promise<Record<string, string>> {
    return this.call("docFiles", names);
  }
  /** @inheritdoc */
  researchBacklog(): ReturnType<TaskEngine["researchBacklog"]> {
    return this.seen.backlog;
  }
  /** @inheritdoc */
  agQuotaSummary(): { left: number; resetAt?: number } | undefined {
    return this.seen.agQuota;
  }
  /** @inheritdoc */
  dispatchStats(): Promise<DispatchStat[]> {
    return this.call("dispatchStats");
  }
  /** @inheritdoc */
  dispatchPreview(id: string): Promise<DispatchRanking> {
    return this.call("dispatchPreview", id);
  }
  /** @inheritdoc */
  async dispatchMeasure(_model: string): Promise<DispatchMeasure> {
    throw notYet("measuring a dispatcher model");
  }
  /** @inheritdoc */
  dispatchLogRows(limit?: number): Promise<DispatchLogRow[]> {
    return this.call("dispatchLogRows", ...(limit === undefined ? [] : [limit]));
  }

  // ---- Changes ----

  /** The route carries the "+ Task" form only; a field that narrows or holds a task is refused, never dropped. */
  async add(input: Parameters<TaskEngine["add"]>[0]): Promise<InboxTaskView> {
    const more = (["extraPaths", "paths", "maxFiles", "size", "source", "category", "held", "quiet"] as const).filter((k) => input[k] !== undefined);
    if (more.length) throw notYet(`a new task with ${more.join(", ")}`);
    return this.route("POST", "/tasks", input, "pc");
  }
  /** @inheritdoc */
  addResearchTasks(...args: Parameters<TaskEngine["addResearchTasks"]>): Promise<InboxTaskView[]> {
    return this.call("addResearchTasks", ...args);
  }
  /** @inheritdoc */
  recordResearch(input: { title: string; summary: string; source?: string }): Promise<InboxTaskView> {
    return this.call("recordResearch", input);
  }
  /** @inheritdoc */
  dropResearch(sources: readonly string[]): Promise<number> {
    return this.call("dropResearch", sources);
  }
  /** @inheritdoc */
  fromHub(t: { taskId: string; title: string; spec: string }, boardId: string | undefined): Promise<void> {
    return this.call("fromHub", t, boardId ?? null);
  }
  /** @inheritdoc */
  fromDrive(t: { id: string; title: string; goal: string; executor: string }): Promise<boolean> {
    return this.call("fromDrive", t);
  }
  /** @inheritdoc */
  ciFix(id: string, note: string): Promise<InboxTaskView> {
    return this.call("ciFix", id, note);
  }
  /** @inheritdoc */
  restoreTask(t: InboxTaskView): Promise<void> {
    return this.call("restoreTask", t);
  }
  /** @inheritdoc */
  release(id: string): Promise<InboxTaskView> {
    return this.onTask("POST", id, "/release", undefined, "pc");
  }
  /** The route takes no note, so a replaced task does not name its replacement (TR10). */
  skip(id: string, _note?: string): Promise<InboxTaskView> {
    return this.onTask("POST", id, "/skip");
  }
  /** @inheritdoc */
  unskip(id: string): Promise<InboxTaskView> {
    return this.call("unskip", id);
  }
  /** @inheritdoc */
  markBuilt(id: string, note?: string): Promise<InboxTaskView> {
    return this.onTask("POST", id, "/built", note === undefined ? {} : { note });
  }
  /** @inheritdoc */
  async reviewDecide(id: string, decision: "approved" | "rejected" | "changes", by: string, o?: { note?: unknown; prNumber?: number }): Promise<InboxTaskView> {
    const word = { approved: "approve", rejected: "reject", changes: "changes" }[decision];
    await this.onTask("POST", id, `/review/${word}`, { ...(o?.note === undefined ? {} : { note: o.note }), ...(o?.prNumber === undefined ? {} : { prNumber: o.prNumber }) }, by);
    return this.task(id);
  }
  /** @inheritdoc */
  setPriority(id: string, priority: "high" | "normal" | "low"): Promise<InboxTaskView> {
    return this.call("setPriority", id, priority);
  }
  /** @inheritdoc */
  setCategory(id: string, category: string): Promise<InboxTaskView> {
    return this.onTask("PUT", id, "/category", { category });
  }
  /** @inheritdoc */
  setAllowedPaths(id: string, paths: unknown): Promise<InboxTaskView> {
    return this.onTask("PUT", id, "/paths", { paths }, "pc");
  }
  /** @inheritdoc */
  setOnlyThis(id: string, on: boolean): Promise<InboxTaskView> {
    return this.onTask("PUT", id, "/only-this", { on });
  }
  /** @inheritdoc */
  setModel(id: string, model: string): Promise<InboxTaskView> {
    return this.onTask("PUT", id, "/model", { model });
  }
  /** @inheritdoc */
  async recheckSensitivity(): Promise<{ changed: number; sensitive: number; clean: number }> {
    throw notYet("checking sensitivity again");
  }

  // ---- Runs ----

  /** Only `pc` is "this computer" to the route; `byItself` is the engine's own to decide. */
  run(id: string, how: { here: boolean } | { approvedBy: string; byItself?: boolean }): Promise<InboxTaskView> {
    return this.onTask("POST", id, "/run", undefined, "here" in how ? (how.here ? "pc" : undefined) : how.approvedBy);
  }
  /** @inheritdoc */
  async stop(id: string): Promise<boolean> {
    return (await this.onTask<{ stopped?: unknown }>("POST", id, "/stop")).stopped === true;
  }
  /** @inheritdoc */
  askRun(id: string): Promise<InboxTaskView> {
    return this.onTask("POST", id, "/ask");
  }
  /** @inheritdoc */
  async reassign(id: string, to: Parameters<TaskEngine["reassign"]>[1], o?: { again?: boolean }): Promise<InboxTaskView> {
    if (o?.again) throw notYet("running a finished task again with another executor");
    return this.onTask("POST", id, "/reassign", { to });
  }
  /** Two steps: the engine takes the task, asks for `chat.open`, and gets the chat's title back. */
  async handToChat(id: string, who: string, open: () => Promise<string>): Promise<string> {
    if (this.openers.has(id)) throw fail("A chat is already being opened for this task.", 409);
    this.openers.set(id, open);
    try {
      return await this.call("handToChat", id, who);
    } finally {
      this.openers.delete(id);
    }
  }
  /** The last answer known; the first ask about a task says no and reads it. */
  executorOpen(id: string, to: InboxTaskView["runBy"]): boolean {
    const key = `${id}\n${to}`;
    void this.call<boolean>("executorOpen", id, to).then((v) => this.open.set(key, v === true), () => this.open.delete(key));
    return this.open.get(key) ?? false;
  }
  /** @inheritdoc */
  queueAdd(id: string, by: string): Promise<InboxTaskView> {
    return this.onTask("POST", id, "/queue", undefined, by);
  }
  /** @inheritdoc */
  queueRemove(id: string): Promise<InboxTaskView> {
    return this.onTask("POST", id, "/unqueue");
  }
  /** @inheritdoc */
  localQueuedCount(): Promise<number> {
    return this.call("localQueuedCount");
  }
  /** @inheritdoc */
  releaseLocalQueue(why: string): Promise<number> {
    return this.call("releaseLocalQueue", why);
  }
  /** @inheritdoc */
  releaseStuckBusy(): Promise<string[]> {
    return this.call("releaseStuckBusy");
  }
  /** @inheritdoc */
  startOnClaude(id: string): Promise<void> {
    return this.call("startOnClaude", id);
  }
  /** @inheritdoc */
  claudeIdle(): Promise<boolean> {
    return this.call("claudeIdle");
  }
  /** @inheritdoc */
  claudeCheckNow(): Promise<ClaudeState | undefined> {
    return this.checked("/claude/check");
  }
  /** @inheritdoc */
  recordClaudeQuota(): Promise<void> {
    return this.call("recordClaudeQuota");
  }
  /** @inheritdoc */
  codexCheckNow(): Promise<CodexState | undefined> {
    return this.checked("/codex/check");
  }
  private async checked<T>(path: string): Promise<T | undefined> {
    return this.route<T>("POST", path).catch((e: { code?: number }) => {
      if (e.code === 404) return undefined;
      throw e;
    });
  }
  /** Quick answers stay in the app: its Codex, its settings, and the usage limit the engine remembers. */
  async codexQuick(used: number): Promise<{ ask: (o: { prompt: string; model: string; effort: "low" | "medium" | "high"; signal: AbortSignal }) => Promise<CodexRunEnd>; model: string; effort: "low" | "medium" | "high" } | { error: string }> {
    const codex = this.o.host.codex;
    const s = codexSettingsOf(this.o.host.settings().codex);
    if (!codex?.ask) return { error: "Codex is not available in this KesherAI." };
    if (!s.enabled) return { error: "Codex is off (Settings › Task inbox › Codex)." };
    if (used >= s.askCap) return { error: `Today's limit of ${s.askCap} Codex quick answers is reached (Settings › Task inbox › Codex).` };
    const signIn = codexCheckBlock(await codex.check());
    if (signIn) return { error: signIn };
    const limit = this.limitsView().find((r) => r.provider === "codex");
    if (limit) return { error: `Codex's usage limit was reached; it can answer again at ${new Date(limit.until).toISOString()}.` };
    return { ask: codex.ask, model: s.askModel || s.model, effort: s.askEffort };
  }
  /** @inheritdoc */
  // The engine starts its own runs.
  async pumpOpencode(): Promise<void> {}
  /** @inheritdoc */
  async pumpGhostcli(): Promise<void> {}
  /** @inheritdoc */
  async pumpCodex(): Promise<void> {}
  /** @inheritdoc */
  savingsPass(): Promise<string[]> {
    return this.call("savingsPass");
  }

  // ---- Asks ----

  /** @inheritdoc */
  openAsks(): ReturnType<TaskEngine["openAsks"]> {
    return this.seen.asks.filter((a) => a.ask.until > Date.now());
  }
  /** @inheritdoc */
  openSteps(): Array<{ id: string; title: string; pending: InboxApprovalAsk }> {
    return this.seen.steps.filter((s) => s.pending.until > Date.now());
  }
  /**
   * Two steps: the ask is returned at once under an id made here, the engine asks under that id and tells the answer
   * with `messageAnswered`. The answer rejects when the engine refuses to ask; no answer in time is "timeout".
   */
  askMessage(info: MessageAskInfo): { ask: InboxRunAsk; answer: Promise<"allow" | "deny" | "timeout">; cancel: () => void } {
    const now = Date.now();
    const ask: InboxRunAsk = { requestId: randomBytes(12).toString("hex"), at: now, until: now + ASK_MS, left: this.o.host.settings().dailyCap ?? 0 };
    let finish!: (a: MessageAnswer | Error) => void;
    const answer = new Promise<MessageAnswer>((resolve, reject) => {
      const timer = setTimeout(() => cancel("timeout"), ASK_MS);
      timer.unref();
      finish = (a) => {
        if (!this.messageAsks.delete(ask.requestId)) return;
        clearTimeout(timer);
        if (a instanceof Error) reject(a);
        else resolve(a);
      };
    });
    const cancel = (said: MessageAnswer) => {
      if (!this.messageAsks.has(ask.requestId)) return;
      finish(said);
      void this.call("cancelMessage", ask.requestId).catch(() => undefined);
    };
    this.messageAsks.set(ask.requestId, finish);
    void this.call<{ requestId?: string; left?: number } | undefined>("askMessage", info, ask.requestId).then(
      (made) => {
        if (made?.requestId !== ask.requestId) return finish(fail("The task engine did not ask.", 502));
        if (typeof made.left === "number") ask.left = made.left;
      },
      (e: Error) => finish(e),
    );
    return { ask, answer, cancel: () => cancel("deny") };
  }
  /** Only for an ask made by {@link askMessage}: any other id is a Run ask, left to {@link answerRun}. */
  async answerMessage(requestId: string, decision: "allow" | "deny", by: string): Promise<boolean> {
    if (!this.messageAsks.has(requestId) || !by) return false;
    return (await this.runAnswer(requestId, decision, by)) !== undefined;
  }
  /** @inheritdoc */
  async answerRun(requestId: string, decision: "allow" | "deny" | "skip" | "clear", by: string): Promise<InboxTaskView | undefined> {
    if (!by) return undefined;
    const t = await this.runAnswer(requestId, decision, by);
    return t && "id" in t ? t : undefined;
  }
  private async runAnswer(requestId: string, decision: string, by: string): Promise<InboxTaskView | { ok: true } | undefined> {
    return this.route<InboxTaskView | { ok: true }>("POST", "/run-answer", { requestId, decision }, by).catch((e: { code?: number }) => {
      if (e.code === 410) return undefined;
      throw e;
    });
  }
  /** @inheritdoc */
  async answer(id: string, requestId: string, decision: "allow" | "deny" | "allow-always" | "deny-always"): Promise<boolean> {
    return this.onTask("POST", id, "/answer", { requestId, decision }, "pc").then(() => true, (e: { code?: number }) => {
      if (e.code === 410) return false;
      throw e;
    });
  }
  /** @inheritdoc */
  async editStep(id: string, requestId: string, raw: unknown): Promise<{ ok: true } | { ok: false; code: number; error: string }> {
    return this.onTask("POST", id, "/answer", { requestId, decision: "edit", edited: raw }, "pc").then(
      () => ({ ok: true as const }),
      (e: Error & { code?: number }) => ({ ok: false as const, code: e.code ?? 400, error: e.message }),
    );
  }
  /** @inheritdoc */
  async stepRules(): Promise<StepRule[]> {
    return (await this.route<{ rules: StepRule[] }>("GET", "/step-rules")).rules;
  }
  /** @inheritdoc */
  async removeStepRule(key: string): Promise<boolean> {
    return this.route("DELETE", `/step-rules?key=${encodeURIComponent(key)}`, undefined, "pc").then(() => true, (e: { code?: number }) => {
      if (e.code === 404) return false;
      throw e;
    });
  }

  // ---- Chat code ----

  /** @inheritdoc */
  chatCodeQueue(o: Parameters<TaskEngine["chatCodeQueue"]>[0]): ReturnType<TaskEngine["chatCodeQueue"]> {
    // The leak scan is a function: the engine scans with its own.
    return this.call("chatCodeQueue", { done: o.done });
  }
  /** @inheritdoc */
  chatCodeLeases(events: readonly LeaseEvent[]): Promise<void> {
    return this.call("chatCodeLeases", events);
  }
  /** @inheritdoc */
  chatCodeSubmit(c: Parameters<TaskEngine["chatCodeSubmit"]>[0]): Promise<void> {
    return this.call("chatCodeSubmit", c);
  }
  /** @inheritdoc */
  chatCodeView(): Promise<ChatCodeView> {
    return this.call("chatCodeView");
  }
  /** @inheritdoc */
  chatCodeCheck(f: ChatCodeFields): Promise<ChatCodeCheck> {
    return this.call("chatCodeCheck", f);
  }
  /** @inheritdoc */
  chatCodeAdd(f: ChatCodeFields): Promise<InboxTaskView> {
    return this.call("chatCodeAdd", f);
  }
  /** @inheritdoc */
  chatCodeRelease(id: string): Promise<void> {
    return this.call("chatCodeRelease", id);
  }
  /** @inheritdoc */
  chatCodeReoffer(id: string): Promise<void> {
    return this.call("chatCodeReoffer", id);
  }

  // ---- Work folders ----

  /** @inheritdoc */
  cleanForSpace(force?: boolean): Promise<void> {
    return this.call("cleanForSpace", force === true);
  }
  /** @inheritdoc */
  spaceStatus(): ReturnType<TaskEngine["spaceStatus"]> {
    return this.call("spaceStatus");
  }
  /** @inheritdoc */
  sweepWorktreesOnce(): Promise<string[]> {
    return this.call("sweepWorktreesOnce");
  }
  /** The route answers folder names only: `path` is the name. */
  async cleanupForChat(dryRun: boolean): Promise<CleanupResult> {
    const r = await this.route<{ dryRun: boolean; kept: number; removed: Array<{ name: string; reason: CleanupResult["removed"][number]["reason"]; branch?: string }> }>("POST", "/worktree-cleanup", { remove: !dryRun }, "pc", SLOW_MS);
    return { at: Date.now(), dryRun: r.dryRun, kept: r.kept, removed: r.removed.map((i) => ({ path: i.name, reason: i.reason, ...(i.branch ? { branch: i.branch } : {}) })) };
  }
  /** @inheritdoc */
  lastCleanup(): InboxState["cleanup"] {
    return this.seen.cleanup;
  }
  /** @inheritdoc */
  recoverForChat(branch: string): Promise<RecoverResult> {
    return this.call("recoverForChat", branch);
  }
}

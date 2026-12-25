/**
 * The PC's side of the Claude connector's line (shared/hub-connector.ts; Roee, 27.11): answers the hub's sealed
 * questions while "Claude connector may read and run" is on (Settings › Kesher Cloud, off by default).
 *
 * This is the real gate, not the hub: every query is refused while the opt-in is off; only the ops in
 * {@link CONNECTOR_OPS} exist (read tasks / one task / quotas / agents, add a task, and Run / queue / take out of the
 * queue / Stop / "Who does it"); at most {@link CONNECTOR_LIMITS.perMinute} a minute; each is noted in the app's log
 * (op, task id and the outcome; never a title, goal or result). Board edits, agent names and settings are not reachable
 * from here. Approval cards of chats (`approvals`, `approve`; 27.11) are the one addition: listed while the opt-in is
 * on, answered only when the user also let connected apps answer cards (Settings › Use KesherAI from other apps, the same
 * switch as the MCP server's `kesher_approve`), and never a dangerous command or screen control. Every text field is scrubbed (home folder, user name, keys, e-mails) before it is sealed.
 */
import { numberedTitle, promptOnlyRows, researchNumbers, type PromptInfo } from "./research-prompt-rows.js";
import { homedir, userInfo } from "node:os";
import { ROUGH_WORK, ROUGH_MARK, rollupText, deadlineText, planForDeadline, type OpenWorkItem, type InboxEta,
  CONNECTOR_FILTER_STATES,
  CONNECTOR_LANE_OPS,
  CONNECTOR_LIMITS,
  mapConnectorText,
  redactLeaks,
  batchClaimAck,
  batchDoneAck,
  GEMINI_CONNECTOR_OPS,
  type BatchClaimArgs,
  type BatchGetArgs,
  type BatchClaimResult,
  type BatchDoneResult,
  type AssignResult,
  type AssignTo,
  type ConnectorAgent,
  type ConnectorApproval,
  type ConnectorAnswer,
  type ConnectorJob,
  type ConnectorJobAction,
  type ConnectorKind,
  type ConnectorQuery,
  type ConnectorTaskDetail,
  type ConnectorTaskRow,
  type ConnectorUpdate,
  type ConnectorUpdateAction,
  type HubAgent,
  type HubCommandAction,
  type HubInboxState, type HubInboxTask,
  type InboxTaskView,
  type ProviderQuota,
} from "@kesher/shared";
import { etaOf, type EtaInput } from "./task-eta.js";
import { planDataOf, rollupOf, type PlanClaude } from "./one-list-inputs.js";
import { minutesText, agentAttentionOf, findOverlaps, EXPOSURE_LIMITS, exposureJobData, type ExposureJobView, type ConnectorReview } from "@kesher/shared";
import { HELPER_ASKS, INBOX_APPROVALS } from "./agent-activity.js";
import { hubInboxTask, type PendingApproval } from "./hub-client.js";
import { geminiNote, planCodeTask, type CodeLimits } from "./connector-code.js";
import type { GeminiBatchBuilt, GeminiBatchList } from "./gemini-batch.js";

/** What the connector's answers read and do (the same functions the hub page's commands use). */
export interface ConnectorDeps {
  /** A life sign of the lead session: called for every allowed question except quick answers and the Gemini ops (lead-session.ts). */
  leadSeen?: () => void;
  /** A task's review (task-review.ts): `kesher_task` shows its changed files read only. */
  review?: (taskId: string) => Promise<import("@kesher/shared").TaskReview>;
  /** The Gemini reader's prompts: listed with the tasks, each with its research number. */
  promptRows?: () => Promise<PromptInfo[]>;
  /** The task inbox's tasks (oldest first). */
  inboxTasks?: () => Promise<InboxTaskView[]>;
  /** The night self-check's short summary (night-self-check.ts). */
  nightReport?: () => Promise<string>;
  /** What is left of each provider (provider-quotas.ts). */
  quotas?: () => Promise<ProviderQuota[]>;
  /** The agents this PC has. */
  agents?: () => HubAgent[];
  /** Run / queue / take out / cancel-or-stop, as from the phone (hub-commands.ts). */
  inboxCommand?: (action: HubCommandAction, taskId: string, from: { id: string; kind: string }, on?: boolean, note?: string) => Promise<{ ok: boolean; text: string }>;
  /** "Who does it" (task-assign.ts). */
  assign?: (taskId: string, to: AssignTo, confirm: boolean) => Promise<AssignResult>;
  /** Sets a task's own model (the `model` action; empty: the executor's setting). */
  setModel?: (taskId: string, model: string) => Promise<unknown>;
  /** "+ Task": a new inbox task (inbox-runner.ts `add`). */
  addTask?: (t: { title: string; goal: string; executor: string; kind?: string; risk?: string; check?: string; paths?: string[]; maxFiles?: number; priority?: string }) => Promise<InboxTaskView>;
  /** The task inbox settings' paths: what `kesher_add_code` checks its paths against (connector-code.ts). */
  codeLimits?: () => CodeLimits;
  /** Puts a topic into the research queue (normal or deep), as the Research tab's "New research" does; answers the prompt's number and title. */
  addResearch?: (r: { topic: string; ref?: string; deep: boolean }) => Promise<{ id: number; title: string; deep: boolean; existing?: boolean }>;
  /** Every research prompt's number, inbox link and mode: tells a research task from a Deep Research in `kesher_tasks`. */
  researchModes?: () => Promise<Array<{ id: number; ref?: string; deep: boolean }>>;
  /** The work list's open items, for the time left by whole category. */
  workItems?: () => Promise<OpenWorkItem[]>;
  /** The measured Claude quota and stop percents, for a deadline plan. */
  planClaude?: () => Promise<PlanClaude>;
  /** Moves a waiting research between Research and Deep Research (the card's button: gemini-reader.ts `setDeep`); `ref` is a prompt number or an inbox task id. */
  moveResearch?: (ref: string, deep: boolean) => Promise<{ id: number; title: string; deep: boolean }>;
  /** Cancels a research prompt that was not sent yet (the card's "Cancel research"). */
  cancelResearch?: (id: number) => Promise<void>;
  /** The Designs tab's bulk copy for Gemini (gemini-batch.ts): the list, and the batch a selection would copy (never the text itself). */
  geminiBatch?: {
    list(): Promise<GeminiBatchList>;
    build(sel: { scope?: "all" | "waiting" | "category"; category?: string; kinds?: readonly ("design" | "research" | "deep" | "code")[]; ids?: readonly string[] }): Promise<GeminiBatchBuilt>;
    /** Gemini's handshake (gemini-batch-claim.ts): claim copied items, then say they were delivered. */
    claim?(a: BatchClaimArgs): Promise<BatchClaimResult>;
    finish?(a: Pick<BatchClaimArgs, "ids" | "copy" | "by">): Promise<BatchDoneResult>;
    /** One part of a copy Gemini fetches (`kesher_batch_get`, the hub link; gemini-batch-remote.ts). */
    get?(a: BatchGetArgs): Promise<{ doc: string; part: number; parts: number } | { error: string }>;
  };
  /** The approval cards waiting on this PC and how to answer one (hub-client.ts `approvals`). */
  approvals?: {
    pending(): PendingApproval[];
    answer(conversationId: string, requestId: string, decision: "allow" | "deny", from: { id: string; kind: string }, forMinutes?: number): Promise<boolean>;
    /** Allow once with the card's editable field changed; the PC's policy checks the edited step again. */
    edit?(conversationId: string, requestId: string, edited: string): Promise<{ ok: boolean; text: string }>;
  };
  /** The PC's ComfyUI jobs and what Claude may do with one (comfy-jobs.ts); undefined from `list` when ComfyUI is not up. */
  modelJobs?: {
    list(): Promise<ConnectorJob[] | undefined>;
    act(id: string, action: ConnectorJobAction): Promise<{ ok: boolean; text: string }>;
  };
  /** Whether the user let connected apps answer approval cards (`mcpServer.allowApprovals`). */
  allowApprovals?: () => boolean;
  /** KesherAI's tools for other apps (tool-exposure.ts): find, call by name, follow or stop a job. Its own gates (area switches, the owner's yes) apply. */
  tools?: {
    directory(f: { area?: string; query?: string; name?: string }): unknown;
    call(name: string, args: Record<string, unknown>, o: { waitMs: number }): Promise<{ ok: true; job: ExposureJobView } | { ok: false; error: string }>;
    job(id: string): ExposureJobView | undefined;
    cancel(id: string): ExposureJobView | undefined;
  };
  /**
   * The PC's update (connector-updates.ts): read the version and whether a newer one is out, and do what the Updates
   * page's buttons do. `act` refuses `now` without `confirm`.
   */
  updates?: {
    view(): Promise<ConnectorUpdate>;
    act(action: ConnectorUpdateAction, confirm: boolean): Promise<{ ok: boolean; text: string; update?: ConnectorUpdate }>;
  };
  /**
   * `kesher_quick_large`: the one-off "large local model in the daytime" (quick-ask.ts): read it, turn it on until a
   * clock time or for some hours (12 at most; it ends by itself), or end it now. Answers in words with the end time.
   */
  quickLarge?: (action: "status" | "on" | "off", end?: { until?: string; hours?: number }) => Promise<{ ok: boolean; text: string }>;
  /** `kesher_usage_stop` (usage-stop.ts): read or change Claude Code's usage stop; a raise waits for the owner's card. */
  usageStop?: (change: { fiveHourMax?: number; weekMax?: number }) => Promise<{ ok: boolean; text: string }>;
  /**
   * `kesher_ask` (quick-ask.ts): one short answer from a chat model, with no task, branch or file. Its answer comes
   * back as it is: the text, the model and the time, or an error (`timeout` after 90 s).
   */
  ask?: (q: { prompt: string; system?: string; maxTokens: number; prefer: string; model?: string }) => Promise<{ ok: true; text: string; model: string; ms: number } | { ok: false; error: string; ms: number }>;
  /** One line to the app's log. */
  log?: (line: string) => void;
}

/** The connector's actions as the hub page's commands. */
const ACTION_COMMAND: Record<"run" | "queue" | "unqueue" | "stop" | "done", HubCommandAction> = { run: "inbox-run", queue: "inbox-queue", unqueue: "inbox-unqueue", stop: "inbox-cancel", done: "inbox-built" };

/** How many last good answers the fast lane keeps. */
const LANE_MEMORY_MAX = 64;

/** How long an equal write (add, run, queue …) is remembered so a repeated call is not done again. */
const WRITE_MEMORY_MS = 10 * 60_000;

/** Who pressed it, as the inbox records it (`hub:connector`). */
const FROM = { id: "connector", kind: "connector" };

/** The inbox's executor for an agent kind the PC reports (to put a running task on its agent). */
/** Chats' own cards are the connector's; Antigravity's "Run?" asks and helper cards have their own paths (a paired phone). */
const OTHER_ASKS = new Set([HELPER_ASKS, INBOX_APPROVALS, "task-inbox"]);

/** Tools whose approval is the user's alone, whoever asks (as in the MCP server's `kesher_approve`). */
const USER_ONLY_TOOLS = /^computer_use_app$/;

/** The guard's words for a command that always needs the user's own approval (hub-approvals.ts `isDangerousReason`). */
const DANGER = /always needs your approval/i;

const AGENT_OF: Record<string, string> = { antigravity: "antigravity", local: "local-model" };

/**
 * Answers the Claude connector's questions on this PC.
 */
export class ConnectorDesk {
  private calls: number[] = [];
  /** `ask`'s own minute count (CONNECTOR_LIMITS.askPerMinute): a game asks often, and must not use up the other tools' count. */
  private asks: number[] = [];
  private readonly scrub: (s: string) => string;
  /** The fast lane's memory: each read's last good answer, and the reads running now (shared by equal calls). */
  private readonly lastGood = new Map<string, { at: number; value: Omit<ConnectorAnswer, "queryId" | "at"> }>();
  private readonly running = new Map<string, Promise<Omit<ConnectorAnswer, "queryId" | "at">>>();
  /** Recent writes by what they do, so a repeated call is not done twice (see {@link write}). */
  private readonly writes = new Map<string, { at: number; taskId?: string; work: Promise<Omit<ConnectorAnswer, "queryId" | "at">> }>();

  /**
   * @param deps - What it reads and does.
   * @param now - The clock (a fake in tests).
   * @param leak - The home folder and user name to hide (default: this computer's).
   * @param lane - The fast lane's waits in ms (CONNECTOR_LIMITS.lane*; short ones in tests).
   */
  constructor(
    private readonly deps: ConnectorDeps,
    private readonly now: () => number = Date.now,
    leak: { home?: string; username?: string } = safeLeakContext(),
    private readonly lane: { softMs: number; hardMs: number; staleMs: number } = { softMs: CONNECTOR_LIMITS.laneSoftMs, hardMs: CONNECTOR_LIMITS.laneHardMs, staleMs: CONNECTOR_LIMITS.laneStaleMs },
  ) {
    this.scrub = (s) => redactLeaks(s, leak).text;
  }

  /**
   * One question: checked against the opt-in and the rate limit, noted in the log, answered (scrubbed, fitted).
   *
   * @param q - The query (already checked by parseConnectorQuery when the envelope was opened).
   * @param optedIn - The PC's `connector` opt-in now.
   * @returns The answer to seal to the hub.
   */
  async answer(q: ConnectorQuery, optedIn: boolean): Promise<ConnectorAnswer> {
    const at = this.now();
    const what = `${q.op}${q.action ? `:${q.action}` : ""}${q.updateAction ? `:${q.updateAction}` : ""}${q.decision ? `:${q.decision}` : ""}${q.taskId ? ` ${q.taskId}` : ""}`;
    const done = (a: Omit<ConnectorAnswer, "queryId" | "at">): ConnectorAnswer => {
      this.deps.log?.(`Claude connector: ${what} -> ${a.ok ? "ok" : "refused"}`);
      // Cut to size only when sealed (hub-client.ts): KesherAI's own /mcp gets the whole answer.
      return mapConnectorText({ queryId: q.queryId, at, ...a }, this.scrub);
    };
    // Gemini's claim / done only mark copied items (the Gemini connector is its own setup), so the Claude opt-in does not gate them.
    // Turned off: forget the fast lane's remembered answers, so none comes back (stale) when it is turned on again.
    if (!optedIn) this.lastGood.clear();
    if (!optedIn && !GEMINI_CONNECTOR_OPS.includes(q.op)) return done({ ok: false, text: "This PC does not let the Claude connector in (on the PC: Settings › Kesher Cloud › Claude connector may read and run)." });
    const ask = q.op === "ask";
    const counted = ask ? this.asks.filter((t) => at - t < 60_000) : this.calls.filter((t) => at - t < 60_000);
    if (ask) this.asks = counted;
    else this.calls = counted;
    if (counted.length >= (ask ? CONNECTOR_LIMITS.askPerMinute : CONNECTOR_LIMITS.perMinute)) return done({ ok: false, text: "Too many requests in a minute; try again shortly." });
    counted.push(at);
    // A lead that works through the cloud connector is as alive as one on the local /mcp (14→15.12: it was not counted,
    // so an update did not wait for it and nothing brought it back). Quick answers come from outside programs.
    if (optedIn && !ask && !GEMINI_CONNECTOR_OPS.includes(q.op)) this.deps.leadSeen?.();
    try {
      // A quick answer takes up to 90 s by design: not the fast lane (it would answer "busy" after 5 s).
      return done(ask ? await this.run(q, at) : await this.inLane(q, at));
    } catch (e) {
      return done({ ok: false, text: ((e as Error).message || "It did not work.").slice(0, 300) });
    }
  }

  /**
   * A refused answer without reading or doing anything (a stale query: see connectorQueryStale), noted in the log.
   *
   * @param q - The query.
   * @param why - Why, in one short line.
   * @returns The answer to seal to the hub.
   */
  refuse(q: ConnectorQuery, why: string): ConnectorAnswer {
    this.deps.log?.(`Claude connector: ${q.op}${q.action ? `:${q.action}` : ""}${q.decision ? `:${q.decision}` : ""}${q.taskId ? ` ${q.taskId}` : ""} -> refused (stale)`);
    return { queryId: q.queryId, ok: false, text: why, at: this.now() };
  }

  /**
   * The fast lane: the op, but never a silent wait. A read (CONNECTOR_LANE_OPS) is shared by equal calls running at once
   * and, when it is still running after `softMs`, answered from its last good answer (younger than `staleMs`; the read
   * goes on and refreshes it). Any op still running after `hardMs` is answered "busy: ..." (the work is not cancelled).
   * This keeps the answer small and on time when the PC's server is loaded; it cannot help while the event loop itself
   * is blocked (that shows in `/api/loop-lag` and the faults list).
   */
  private async inLane(q: ConnectorQuery, at: number): Promise<Omit<ConnectorAnswer, "queryId" | "at">> {
    if (q.op === "add" || q.op === "action") return this.write(q, at);
    const read = CONNECTOR_LANE_OPS.includes(q.op);
    const key = read ? JSON.stringify([q.op, q.taskId ?? "", q.filter ?? "", q.executor ?? "", q.taskKind ?? "", q.categories ?? "", q.deadline ?? "", q.page ?? 1]) : "";
    let work = read ? this.running.get(key) : undefined;
    if (!work) {
      work = this.run(q, at);
      if (read) {
        this.running.set(key, work);
        const mine = work;
        void mine.then((v) => {
          if (!v.ok) return;
          // Bounded: the oldest answer goes first (a key is made of the caller's filters, so it must not grow without end).
          if (this.lastGood.size >= LANE_MEMORY_MAX) this.lastGood.delete(this.lastGood.keys().next().value as string);
          this.lastGood.delete(key);
          this.lastGood.set(key, { at: Date.now(), value: v });
        }, () => undefined).finally(() => {
          if (this.running.get(key) === mine) this.running.delete(key);
        });
      }
    }
    const stale = read ? this.lastGood.get(key) : undefined;
    const usable = stale && Date.now() - stale.at < this.lane.staleMs ? stale : undefined;
    const soft = usable ? this.lane.softMs : this.lane.hardMs;
    const slow = Symbol("slow");
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<typeof slow>((r) => {
      timer = setTimeout(() => r(slow), Math.min(soft, this.lane.hardMs));
      timer.unref?.();
    });
    try {
      const got = await Promise.race([work, late]);
      if (got !== slow) return got;
      if (usable) {
        this.deps.log?.(`Claude connector: ${q.op} -> answered from ${Math.round((Date.now() - usable.at) / 1000)} s ago (a fresh read was slow)`);
        return usable.value;
      }
      // The work goes on (and a failure of it is not an unhandled rejection).
      work.catch(() => undefined);
      return { ok: false, text: `busy: ${q.op} is still running on this PC (${Math.round(this.lane.hardMs / 1000)} s so far; it is not cancelled). Try again in a moment${read ? "" : ", and check before repeating it: it may still finish"}.` };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * A write (`add`, `action`) answers within `softMs` and is done once (18.12: run, queue and add timed out, some went
   * through unconfirmed, and a repeat could do them twice). An equal write within WRITE_MEMORY_MS (every field the same but
   * the call's id and time) is not done again: it gets the first one's answer, or waits for it while it
   * still runs. A write still running after `softMs` is answered "Received" and goes on (it is not cancelled).
   */
  private async write(q: ConnectorQuery, at: number): Promise<Omit<ConnectorAnswer, "queryId" | "at">> {
    // Every field of the call but its id and time: a call that differs in anything (risk, paths, check …) is a new one.
    const { queryId: _id, at: _at, ...what } = q;
    const key = JSON.stringify(what);
    const t = Date.now();
    for (const [k, w] of this.writes) if (t - w.at > WRITE_MEMORY_MS) this.writes.delete(k);
    const seen = this.writes.get(key);
    const work = seen?.work ?? this.run(q, at);
    if (!seen) {
      // Another action on the same task (run, then stop, then run): the earlier ones are forgotten, so the new one is done.
      if (q.taskId) for (const [k, w] of this.writes) if (w.taskId === q.taskId) this.writes.delete(k);
      if (this.writes.size >= LANE_MEMORY_MAX) this.writes.delete(this.writes.keys().next().value as string);
      this.writes.set(key, { at: t, work, ...(q.taskId ? { taskId: q.taskId } : {}) });
      // A write that failed may be tried again.
      void work.then((v) => (v.ok ? undefined : this.writes.delete(key)), () => this.writes.delete(key));
    }
    const slow = Symbol("slow");
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<typeof slow>((r) => {
      timer = setTimeout(() => r(slow), this.lane.softMs);
      timer.unref?.();
    });
    try {
      const got = await Promise.race([work, late]);
      const what = `${q.op}${q.action ? ` ${q.action}` : ""}${q.taskId ? ` ${q.taskId}` : ""}`;
      if (got === slow) {
        work.catch(() => undefined);
        return { ok: true, text: `Received: ${what} is being done on this PC${seen ? " (the same call was made a moment ago; it is not done twice)" : ""}. kesher_tasks shows it when it is done; repeating this call does not do it again.` };
      }
      if (seen && got.ok) this.deps.log?.(`Claude connector: ${what} -> the same call ${Math.round((t - seen.at) / 1000)} s ago, not done again`);
      return seen && got.ok ? { ...got, text: `${got.text ?? "Done."} (The same call was made ${Math.round((t - seen.at) / 1000)} s ago; it was not done again.)` } : got;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** The op itself. */
  private async run(q: ConnectorQuery, at: number): Promise<Omit<ConnectorAnswer, "queryId" | "at">> {
    switch (q.op) {
      case "tasks": {
        const reports = await this.reports(at);
        const states = q.filter && q.filter !== "all" ? CONNECTOR_FILTER_STATES[q.filter] : undefined;
        const modes = (await this.deps.researchModes?.().catch(() => undefined)) ?? [];
        const overlaps = findOverlaps(reports.map(({ t }) => t));
        const eta = etaOf(etaInputs(reports, modes), at);
        const items = await this.deps.workItems?.().catch(() => []) ?? [];
        const rollup = rollupOf(items, reports.map(({ t }) => t), eta, at);
        const planData = q.deadline ? planDataOf(items, reports.map(({ t }) => t), eta, await this.deps.planClaude?.().catch(() => ({})) ?? {}) : undefined;
        const asked = q.categories ?? [];
        const by = planData ? deadlineText(planData, q.deadline!, asked, at) : "";
        const planned = planData ? planForDeadline(planData, q.deadline!, asked, at) : undefined;
        const deadlinePlan = planData ? { ...(planned ? { at: planned.deadline } : {}), categories: asked, summary: planned?.summary ?? [], assumptions: planned?.assumptions ?? [] } : undefined;
        const taskRows = reports.filter(({ r }) => (!states || states.includes(r.state)) && (!q.executor || r.executor === q.executor)).map(({ r, t }) => ({ ...rowOf(r, kindOf(t, modes), attentionOf(t, overlaps), eta.tasks.get(r.taskId)), updatedAt: updatedOf(t) })).filter((row) => !q.taskKind || row.kind === q.taskKind);
        const research = (await this.researchRows(reports)).filter((row) => (!states || states.includes(row.state as HubInboxState)) && (!q.executor || q.executor === row.executor) && (!q.taskKind || row.kind === q.taskKind));
        // Done researches first and open ones last, so the open ones are on page 1 (the newest).
        const rows = [...research.filter((r) => r.state === "done"), ...taskRows, ...research.filter((r) => r.state !== "done")];
        // Newest last, a page at a time (18.12: the list stopped at about 30 with no way to see the rest).
        const per = CONNECTOR_LIMITS.tasks;
        const pages = Math.max(1, Math.ceil(rows.length / per));
        const page = Math.min(q.page ?? 1, pages);
        const end = rows.length - (page - 1) * per;
        const more = page < pages ? ` Older ones: page ${page + 1}.` : "";
        // Any filtered list is a set: it is ready when its last open task is.
        const last = Math.max(0, ...rows.map((row) => row.etaAt ?? 0));
        const open = rows.filter((row) => row.etaAt).length;
        const set = open ? ` These ${open} open task(s): ${minutesText(Math.max(1, Math.round((last - at) / 60_000)))} until the last one is done.` : "";
        const covered = rollup.categories.some((c) => c.coversRough);
        const rough = ROUGH_WORK.filter((w) => !covered || w.category !== "16").map((w) => ` Not yet split into tasks, ${ROUGH_MARK.en} (${w.date}): category ${w.label}, ${w.name.en}: ~${w.hours} agent-hours; ${w.basis.en}.`).join("");
        const cats = rollup.categories.length ? rollupText(rollup, q.categories) : "";
        return { ok: true, tasks: rows.slice(Math.max(0, end - per), end), categoryEta: rollup.categories, ...(deadlinePlan ? { deadlinePlan } : {}), text: `${rows.length} task(s) match; page ${page} of ${pages}.${more}${by}${set}${cats}${rough}` };
      }
      case "task": {
        const research = (await this.researchRows(await this.reports(at))).find((r) => r.taskId === q.taskId);
        if (research) return { ok: true, task: { ...research, stepLog: [] } };
        const found = (await this.reports(at)).find(({ r }) => r.taskId === q.taskId);
        if (!found) return { ok: false, text: "This PC has no task with that id (kesher_tasks lists them)." };
        const modes = (await this.deps.researchModes?.().catch(() => undefined)) ?? [];
        const all = etaInputs(await this.reports(at), modes);
        const detail = detailOf(found.r, found.t, kindOf(found.t, modes), etaOf(all, at).tasks.get(found.r.taskId));
        const review = await this.reviewOf(found.t.id);
        return { ok: true, task: review ? { ...detail, review } : detail };
      }
      case "ask": {
        if (!this.deps.ask) return { ok: false, text: "This PC does not answer quick questions yet (update KesherAI)." };
        const r = await this.deps.ask({ prompt: q.prompt ?? "", ...(q.system ? { system: q.system } : {}), maxTokens: q.maxTokens ?? 400, prefer: q.prefer ?? "auto", ...(q.model ? { model: q.model } : {}) });
        return r.ok ? { ok: true, ask: { text: r.text.slice(0, 3000), model: r.model, ms: r.ms } } : { ok: true, ask: { error: r.error, ms: r.ms } };
      }
      case "night":
        if (!this.deps.nightReport) return { ok: false, text: "This PC has no night self-check (update KesherAI)." };
        return { ok: true, text: await this.deps.nightReport() };
      case "quotas":
        if (!this.deps.quotas) return { ok: false, text: "This PC does not report quotas." };
        return { ok: true, quotas: await this.deps.quotas() };
      case "agents":
        return { ok: true, agents: await this.agents(at) };
      case "add": {
        if (!this.deps.addTask) return { ok: false, text: "This PC has no task inbox." };
        if (q.kind === "code") {
          // kesher_add_code: paths and Gemini code chat eligibility are checked before anything is queued.
          if (!this.deps.codeLimits) return { ok: false, text: "This PC has no task inbox settings to check the paths against." };
          const plan = planCodeTask(q, this.deps.codeLimits());
          if (!plan.ok) return { ok: false, text: plan.text };
          const t = await this.deps.addTask({ ...plan.input, ...(q.urgent ? { priority: "high" } : {}) });
          const r = hubInboxTask(asReported(t), at);
          return { ok: true, text: `Added to the task inbox as ${t.id}. ${geminiNote(plan.gemini, plan.input.executor)}`, ...(r ? { task: detailOf(r, t) } : {}) };
        }
        let t: Awaited<ReturnType<NonNullable<typeof this.deps.addTask>>>;
        try {
          t = await this.deps.addTask({ title: q.title ?? "", goal: q.goal ?? q.title ?? "", executor: q.executor ?? "auto", ...(q.kind ? { kind: q.kind } : {}), ...(q.urgent ? { priority: "high" } : {}) });
        } catch (e) {
          // The design duplicate guard's refusal (a proposal for the screen waits for review) is said as it is.
          if ((e as { code?: number }).code === 409) return { ok: false, text: (e as Error).message.slice(0, 280) };
          throw e;
        }
        const r = hubInboxTask(asReported(t), at);
        // A design task for a screen that already has an open one: no new task, the change went into that one's goal.
        const text = t.existing ? `A design task for this screen is already open: ${t.id}. The change was added to its goal; no new task was made.` : `Added to the task inbox as ${t.id}.`;
        return { ok: true, text, ...(r ? { task: detailOf(r, t) } : {}) };
      }
      case "research": {
        if (!this.deps.addResearch) return { ok: false, text: "This PC has no research queue." };
        const r = await this.deps.addResearch({ topic: q.title ?? "", ...(q.goal ? { ref: q.goal } : {}), deep: q.deep === true });
        // The same topic queued a moment ago (a call that timed out may have gone through): the same number, no copy.
        if (r.existing) return { ok: true, text: `Already queued as research #${r.id} in ${r.deep ? "Deep Research" : "Research"}: ${r.title}. The same topic was queued less than 30 minutes ago, so no duplicate was made.` };
        return { ok: true, text: `Queued as research #${r.id} in ${r.deep ? "Deep Research" : "Research"}: ${r.title}. It waits for Gemini (the user sends it from Tasks › Research, or a standing chat picks it up).` };
      }
      case "research-move": {
        if (!this.deps.moveResearch) return { ok: false, text: "This PC has no research queue." };
        try {
          const r = await this.deps.moveResearch(q.taskId ?? "", q.deep === true);
          return { ok: true, text: `KesherAI#${r.id} is now in ${r.deep ? "Deep Research" : "Research"} (same number): ${r.title}.` };
        } catch (e) {
          // "Already sent", "no such prompt", "not a research": the reader's own words.
          return { ok: false, text: (e as Error).message.slice(0, 280) };
        }
      }
      case "cancel": {
        const id = q.taskId ?? "";
        const found = (await this.reports(at)).find(({ r }) => r.taskId === id);
        if (found) {
          // The same checks as the hub page's Stop: a running task is stopped only on an explicit confirm; an ended one has nothing to cancel.
          if (found.r.state === "running" && q.confirm !== true) return { ok: false, text: "That task is running now. Call kesher_cancel again with confirm: true to stop it." };
          if (found.r.state === "done" || found.r.state === "partial" || found.r.state === "failed") return { ok: false, text: "That task already ended; there is nothing to cancel." };
          if (!this.deps.inboxCommand) return { ok: false, text: "This PC has no task inbox." };
          return this.deps.inboxCommand("inbox-cancel", id, FROM);
        }
        // A research prompt's number: only one that was not sent to Gemini yet.
        if (/^\d{1,9}$/.test(id) && this.deps.cancelResearch) {
          try {
            await this.deps.cancelResearch(Number(id));
            return { ok: true, text: `Research KesherAI#${id} was cancelled; it will not be sent.` };
          } catch (e) {
            return { ok: false, text: (e as Error).message.slice(0, 280) };
          }
        }
        return { ok: false, text: "This PC has no task or waiting research with that id (kesher_tasks lists them)." };
      }
      case "batch-items": {
        if (!this.deps.geminiBatch) return { ok: false, text: "This PC has no Gemini batch." };
        const all = (await this.deps.geminiBatch.list()).rows;
        const byKind = q.kinds?.length ? all.filter((r) => q.kinds!.includes(r.kind)) : all;
        const rows = q.ids?.length ? all.filter((r) => q.ids!.includes(r.key)) : q.scope === "waiting" ? byKind.filter((r) => r.state === "waiting") : q.scope === "category" ? byKind.filter((r) => r.category === (q.category ?? "")) : byKind;
        // A row: its id, the kind as "executor", "waiting" / "sent", and the key (`<kind>:<id>`, what `ids` takes) with the title; never the brief's text.
        return { ok: true, tasks: rows.slice(0, CONNECTOR_LIMITS.tasks).map((r) => ({ taskId: r.id, title: `${r.key}  ${r.title}${r.category ? ` [${r.category}]` : ""}${r.held ? " (held: private text)" : ""}`, state: r.claim === "claimed" ? "claimed" : r.claim === "unconfirmed" && r.state === "sent" ? "sent-unconfirmed" : r.state, executor: r.kind })) };
      }
      case "batch-plan": {
        if (!this.deps.geminiBatch) return { ok: false, text: "This PC has no Gemini batch." };
        try {
          const b = await this.deps.geminiBatch.build({ ...(q.scope ? { scope: q.scope } : {}), ...(q.category ? { category: q.category } : {}), ...(q.kinds ? { kinds: q.kinds } : {}), ...(q.ids ? { ids: q.ids } : {}) });
          const kinds = Object.entries(b.kinds).map(([k, n]) => `${n} ${k}`).join(", ");
          // The slots as the card shows them: copied items hold theirs until their answer arrives.
          const l = await this.deps.geminiBatch.list().catch(() => undefined);
          const slots = l ? ` ${l.used} of ${l.limits.maxInFlight} slots at Gemini in use, up to ${l.limits.perCopy} per copy.` : "";
          const over = b.copies.filter((c) => c.over).length;
          const budget = ` Budget ${b.maxChars} characters per copy${b.gem ? ", rules in the owner's Gem (not repeated)" : ", rules included (no Gem set up)"}${over ? `; ${over} copy(ies) hold one task bigger than the budget (sent whole; the owner can use Copy as file)` : ""}.`;
          // The prompt itself is too big for this line and never leaves the PC here: the user copies it in Tasks.
          return { ok: true, text: `${b.matched} item(s) (${kinds}) fit ${b.copies.length} copy(ies) of up to ${Math.round(Math.max(...b.copies.map((c) => c.chars)) / 1000)}k characters${b.held.length ? `; ${b.held.length} held back (private text)` : ""}.${slots}${budget} The user copies them in KesherAI › Tasks › Copy many for Gemini.` };
        } catch (e) {
          return { ok: false, text: (e as Error).message.slice(0, 280) };
        }
      }
      case "batch-claim": {
        if (!this.deps.geminiBatch?.claim) return { ok: false, text: "This PC has no Gemini batch (an older KesherAI)." };
        return { ok: true, text: batchClaimAck(await this.deps.geminiBatch.claim({ ids: q.ids ?? [], ...(q.copy ? { copy: q.copy } : {}), ...(q.by ? { by: q.by } : {}), ...(q.plan ? { plan: q.plan } : {}) })) };
      }
      case "batch-get": {
        if (!this.deps.geminiBatch?.get) return { ok: false, text: "This PC cannot serve batch copies (an older KesherAI)." };
        const r = await this.deps.geminiBatch.get({ ...(q.copy ? { copy: q.copy } : {}), ...(q.link ? { link: q.link } : {}), part: q.part ?? 1 });
        if ("error" in r) return { ok: false, text: r.error };
        return { ok: true, doc: r.doc, part: r.part, parts: r.parts, text: r.part < r.parts ? `Part ${r.part} of ${r.parts}: call again with part ${r.part + 1}.` : `Part ${r.part} of ${r.parts} (the last).` };
      }
      case "batch-done": {
        if (!this.deps.geminiBatch?.finish) return { ok: false, text: "This PC has no Gemini batch (an older KesherAI)." };
        return { ok: true, text: batchDoneAck(await this.deps.geminiBatch.finish({ ids: q.ids ?? [], ...(q.copy ? { copy: q.copy } : {}), ...(q.by ? { by: q.by } : {}) })) };
      }
      case "jobs": {
        if (!this.deps.modelJobs) return { ok: false, text: "This PC does not report model jobs." };
        const jobs = await this.deps.modelJobs.list();
        return jobs ? { ok: true, jobs } : { ok: false, text: "ComfyUI is not running on this PC, so there are no model jobs to show." };
      }
      case "job-action": {
        if (!this.deps.modelJobs || !q.jobId || !q.jobAction) return { ok: false, text: "This PC does not report model jobs." };
        const r = await this.deps.modelJobs.act(q.jobId, q.jobAction);
        return { ok: r.ok, text: r.text };
      }
      case "tool-list": {
        if (!this.deps.tools) return { ok: false, text: "This PC does not open its tools to other apps (an older KesherAI)." };
        return { ok: true, text: JSON.stringify(this.deps.tools.directory({ ...(q.area ? { area: q.area } : {}), ...(q.word ? { query: q.word } : {}), ...(q.tool ? { name: q.tool } : {}) })) };
      }
      case "tool-call": {
        if (!this.deps.tools || !q.tool) return { ok: false, text: "This PC does not open its tools to other apps (an older KesherAI)." };
        // The hub's line waits a few seconds: a longer tool answers with its job id, followed with kesher_job.
        const r = await this.deps.tools.call(q.tool, q.toolArgs ?? {}, { waitMs: EXPOSURE_LIMITS.hubWaitMs });
        return r.ok ? { ok: true, text: JSON.stringify(exposureJobData(r.job)) } : { ok: false, text: r.error };
      }
      case "tool-job": {
        if (!this.deps.tools || !q.jobId) return { ok: false, text: "This PC does not open its tools to other apps (an older KesherAI)." };
        const j = q.toolAction === "cancel" ? this.deps.tools.cancel(q.jobId) : this.deps.tools.job(q.jobId);
        return j ? { ok: true, text: JSON.stringify(exposureJobData(j)) } : { ok: false, text: "No such job (it may be older than an hour, or the PC restarted)." };
      }
      case "quick-large": {
        if (!this.deps.quickLarge) return { ok: false, text: "This PC has no quick-answer model switch (an older KesherAI: update it)." };
        const r = await this.deps.quickLarge(q.largeAction ?? "status", { ...(q.largeUntil ? { until: q.largeUntil } : {}), ...(q.largeHours ? { hours: q.largeHours } : {}) });
        return { ok: r.ok, text: r.text };
      }
      case "usage-stop": {
        if (!this.deps.usageStop) return { ok: false, text: "This PC cannot change the usage stop from here (an older KesherAI: update it)." };
        return this.deps.usageStop({ ...(q.fiveHourMax !== undefined ? { fiveHourMax: q.fiveHourMax } : {}), ...(q.weekMax !== undefined ? { weekMax: q.weekMax } : {}) });
      }
      case "update":
        if (!this.deps.updates) return { ok: false, text: "This PC cannot report its updates here (an older KesherAI: update it once from its Updates page)." };
        return { ok: true, update: await this.deps.updates.view() };
      case "update-act": {
        if (!this.deps.updates || !q.updateAction) return { ok: false, text: "This PC cannot update from here (an older KesherAI: update it once from its Updates page)." };
        const r = await this.deps.updates.act(q.updateAction, q.confirm === true);
        return { ok: r.ok, text: r.text, ...(r.update ? { update: r.update } : {}) };
      }
      case "approvals": {
        if (!this.deps.approvals) return { ok: false, text: "This PC has no approvals to show." };
        return { ok: true, approvals: this.waiting().map(toConnectorApproval), canAnswer: this.canAnswer() };
      }
      case "approve": {
        const found = this.waiting().find((a) => a.conversationId === q.conversationId && a.requestId === q.requestId);
        if (!this.deps.approvals || !found) return { ok: false, text: "That card is no longer waiting." };
        if (q.decision === "allow" || q.decision === "edit") {
          if (!this.canAnswer()) return { ok: false, text: "The user has not let connected apps answer KesherAI's approval cards (KesherAI › Settings › Use KesherAI from other apps). Ask them to approve it in KesherAI." };
          if (lockedToUser(found)) return { ok: false, text: "This one needs the user's own approval in KesherAI (a dangerous command, screen control, or a step on a sensitive site)." };
        }
        if (q.decision === "edit") {
          if (!this.deps.approvals.edit || !found.editField) return { ok: false, text: "This card cannot be edited: allow or deny it." };
          return await this.deps.approvals.edit(found.conversationId, found.requestId, q.edited ?? "");
        }
        const minutes = q.decision === "allow" && found.forWhile !== false ? q.forMinutes : undefined;
        const done = await this.deps.approvals.answer(found.conversationId, found.requestId, q.decision === "allow" ? "allow" : "deny", FROM, minutes);
        if (!done) return { ok: false, text: "That card is no longer waiting." };
        return { ok: true, text: q.decision === "deny" ? "Denied." : minutes ? `Allowed, and ${found.tool} stays allowed in that chat for ${minutes} minutes.` : q.forMinutes ? "Allowed once (a longer allowance does not apply to this one)." : "Allowed once." };
      }
      case "action": {
        const id = q.taskId ?? "";
        if (q.action === "assign") {
          if (!this.deps.assign || !q.to) return { ok: false, text: "This PC cannot give tasks to others yet." };
          const r = await this.deps.assign(id, q.to, q.confirm === true);
          return { ok: r.ok, text: r.ask ? `${r.text} (call again with confirm: true to go on)` : r.text };
        }
        if (q.action === "model") {
          if (!this.deps.setModel) return { ok: false, text: "This PC cannot set a task's model yet." };
          return this.deps.setModel(id, q.model ?? "").then(() => ({ ok: true, text: q.model ? `The task runs on ${q.model}.` : "The task uses the executor's setting again." }), (e: unknown) => ({ ok: false, text: ((e as Error).message || "Could not set the model.").slice(0, 300) }));
        }
        if (!this.deps.inboxCommand || !q.action) return { ok: false, text: "This PC has no task inbox." };
        return this.deps.inboxCommand(ACTION_COMMAND[q.action], id, FROM, false, q.action === "done" ? q.note : undefined);
      }
    }
  }

  /** Whether the user let connected apps answer approval cards. */
  private canAnswer(): boolean {
    return this.deps.allowApprovals?.() === true;
  }

  /** The chats' own approval cards waiting now (oldest first), not Antigravity's asks or helpers' cards. */
  private waiting(): PendingApproval[] {
    return (this.deps.approvals?.pending() ?? []).filter((a) => a.kind !== "run" && !OTHER_ASKS.has(a.conversationId)).slice(0, CONNECTOR_LIMITS.approvals);
  }

  /** The inbox's tasks as the hub lists them, with their queue places (oldest first). */
  private async researchRows(reports: ReadonlyArray<{ t: InboxTaskView }>): Promise<ConnectorTaskRow[]> {
    const prompts = (await this.deps.promptRows?.().catch(() => undefined)) ?? [];
    return promptOnlyRows(prompts, new Set(reports.map(({ t }) => t.id))).map((r) => ({ taskId: r.id, title: r.title.slice(0, CONNECTOR_LIMITS.titleChars), state: r.state, executor: "gemini", kind: r.deep ? "deep-research" : "research", updatedAt: r.doneAt ?? r.at }));
  }

  /** The tasks as they are reported, each research task with its number. */
  private async reports(at: number): Promise<Array<{ r: HubInboxTask; t: InboxTaskView }>> {
    const numbers = researchNumbers((await this.deps.promptRows?.().catch(() => undefined)) ?? []);
    const tasks = ((await this.deps.inboxTasks?.()) ?? []).map((t) => (numbers.has(t.id) ? { ...t, title: numberedTitle(t.title || t.id, numbers.get(t.id)) } : t));
    return reportedOf(tasks, at);
  }

  /**
   * A task's changed files for `kesher_task` (read only): counts, paths and the start of the diff, cut. Only a task with
   * work to review has one; a failure (no branch at hand) leaves the task without it.
   */
  private async reviewOf(taskId: string): Promise<ConnectorReview | undefined> {
    if (!this.deps.review) return undefined;
    const r = await this.deps.review(taskId).catch(() => undefined);
    if (!r || !r.files.length) return undefined;
    const diff = r.files.filter((f) => f.patch).map((f) => `${f.path}\n${f.patch}`).join("\n\n").slice(0, 6000);
    return {
      totalFiles: r.totalFiles,
      added: r.added,
      removed: r.removed,
      files: r.files.slice(0, 40).map((f) => ({ path: f.path, status: f.status, added: f.added, removed: f.removed, binary: f.binary })),
      ...(diff ? { diff } : {}),
      ...(r.decision ? { decision: r.decision.decision } : {}),
    };
  }

  /** The PC's agents, each with the running task it works on and that task's last step. */
  private async agents(at: number): Promise<ConnectorAgent[]> {
    const out: ConnectorAgent[] = (this.deps.agents?.() ?? []).map((a) => ({ kind: a.kind, state: a.state, ...(a.label ? { label: a.label } : {}) }));
    for (const { r } of await this.reports(at)) {
      if (r.state !== "running") continue;
      const task = { taskId: r.taskId, title: r.title.slice(0, CONNECTOR_LIMITS.titleChars), ...(r.steps ? { steps: r.steps } : {}), ...(r.estSteps ? { estSteps: r.estSteps } : {}), ...(r.now ? { now: r.now } : {}) };
      const own = out.find((a) => a.kind === (AGENT_OF[r.executor] ?? r.executor) && !a.task);
      if (own) own.task = task;
      else out.push({ kind: r.executor.replace(/[^a-z0-9-]/g, "").slice(0, 40) || "agent", state: "busy", ...(r.model ? { label: r.model } : {}), task });
    }
    return out.slice(0, CONNECTOR_LIMITS.agents);
  }
}

/** A task from the hub is listed too here (the hub page leaves those out because it sent them; the connector did not). */
function asReported(t: InboxTaskView): InboxTaskView {
  return t.from === "hub" ? { ...t, from: "claude" } : t;
}

/** Each inbox task with its report to the hub; a waiting one gets its place in the line. */
function reportedOf(tasks: readonly InboxTaskView[], at: number): Array<{ r: HubInboxTask; t: InboxTaskView }> {
  let place = 0;
  return tasks.flatMap((t) => {
    const base = hubInboxTask(asReported(t), at);
    if (!base) return [];
    const waits = base.state === "waiting" || base.state === "waiting-run";
    // The place in the line by category order (the PC's `order.rank`, Roee 18.12), not the list's order.
    const r = waits ? hubInboxTask(asReported(t), at, { queuePos: t.order?.rank ?? ++place }) ?? base : base;
    return [{ r, t }];
  });
}

/** What the estimate reads of the reported tasks. */
function etaInputs(reports: ReadonlyArray<{ r: HubInboxTask; t: InboxTaskView }>, modes: ReadonlyArray<{ ref?: string; deep: boolean }>): EtaInput[] {
  return reports.map(({ r, t }) => ({ id: r.taskId, t, kind: kindOf(t, modes), ...(r.queuePos ? { queuePos: r.queuePos } : {}), ...(r.estSteps ? { estSteps: r.estSteps } : {}) }));
}

/**
 * The computer's task list estimates: the same numbers the connector and the phone page show.
 *
 * @param tasks - The inbox's whole tasks.
 * @param at - Now (ms).
 * @param modes - The research prompts (inbox link, mode).
 * @param items - The work list's open items (none until it was read).
 */
export function inboxEta(tasks: readonly InboxTaskView[], at: number, modes: ReadonlyArray<{ ref?: string; deep: boolean }> = [], items: readonly OpenWorkItem[] = [], claude: PlanClaude = {}): InboxEta {
  const eta = etaOf(etaInputs(reportedOf(tasks, at), modes), at);
  const rollup = rollupOf(items, tasks, eta, at);
  return { tasks: Object.fromEntries([...eta.tasks].map(([id, e]) => [id, { estMinutes: e.estMinutes, etaAt: e.etaAt }])), categories: eta.categories, ...(rollup.categories.length ? { rollup, plan: planDataOf(items, tasks, eta, claude) } : {}) };
}

/** Whether only the user may allow this card (a dangerous command, screen control). */
function lockedToUser(a: Pick<PendingApproval, "tool" | "reason" | "userOnly">): boolean {
  return a.userOnly === true || DANGER.test(a.reason) || USER_ONLY_TOOLS.test(a.tool);
}

/** An approval card as the connector lists it (cut short; the PC's own card keeps the whole text). */
function toConnectorApproval(a: PendingApproval): ConnectorApproval {
  return {
    conversationId: a.conversationId,
    requestId: a.requestId,
    title: a.title.slice(0, CONNECTOR_LIMITS.titleChars),
    tool: a.tool.slice(0, 60),
    preview: a.preview.slice(0, CONNECTOR_LIMITS.previewChars),
    reason: a.reason.slice(0, CONNECTOR_LIMITS.reasonChars),
    ...(a.who ? { who: a.who.slice(0, 80) } : {}),
    ...(a.forWhile !== false ? { forWhile: true } : {}),
    ...(lockedToUser(a) ? { locked: true } : a.editField ? { editField: a.editField } : {}),
    ...(a.at ? { at: a.at } : {}),
  };
}

/**
 * What an inbox task is, for `kesher_tasks`: a research (Deep Research when its prompt was moved or made deep), a design
 * task (the Designs tab's title), a code task, or a plain task.
 *
 * @param t - The inbox task.
 * @param modes - The research prompts (number, inbox link, mode).
 */
export function kindOf(t: Pick<InboxTaskView, "id" | "kind" | "title">, modes: ReadonlyArray<{ ref?: string; deep: boolean }>): ConnectorKind {
  if (t.kind === "research") return modes.some((m) => m.deep && m.ref === `inbox:${t.id}`) ? "deep-research" : "research";
  if (t.kind === "design" || /^עיצוב:/.test(t.title)) return "design";
  if (t.kind === "code") return "code";
  return "task";
}

/** The one status of a task and the active tasks whose files overlap its own (agent-board.ts), for its list row. */
function attentionOf(t: InboxTaskView, overlaps: ReturnType<typeof findOverlaps>): Pick<ConnectorTaskRow, "attention" | "attentionReason" | "overlaps"> {
  const a = agentAttentionOf(t);
  const with_ = overlaps.filter((o) => o.a === t.id || o.b === t.id).map((o) => (o.a === t.id ? o.b : o.a)).slice(0, 5);
  return { attention: a.state, ...(a.reason ? { attentionReason: a.reason } : {}), ...(with_.length ? { overlaps: with_ } : {}) };
}

/** When a task last changed (ms): its stamp, or for one saved before the stamp the newest of its own times. */
function updatedOf(t: InboxTaskView): number {
  return t.updatedAt ?? Math.max(t.addedAt ?? 0, t.startedAt ?? 0, t.endedAt ?? 0, t.stepLog?.length ? t.stepLog[t.stepLog.length - 1]!.at : 0);
}

/** A list row: short fields only. */
function rowOf(r: HubInboxTask, kind?: ConnectorKind, extra: Pick<ConnectorTaskRow, "attention" | "attentionReason" | "overlaps"> = {}, est?: { estMinutes: number; etaAt: number }): ConnectorTaskRow {
  return { ...extra, ...(est && r.state !== "done" && r.state !== "failed" && r.state !== "partial" ? { estMinutes: est.estMinutes, etaAt: est.etaAt } : {}), taskId: r.taskId, title: r.title.slice(0, CONNECTOR_LIMITS.titleChars), state: r.state, executor: r.executor, ...(kind ? { kind } : {}), ...(r.queuePos ? { queuePos: r.queuePos } : {}), ...(r.steps ? { steps: r.steps } : {}), ...(r.estSteps ? { estSteps: r.estSteps } : {}), ...(r.model ? { model: r.model } : {}) };
}

/** One task in full: the row, branch, result, cause, times and the newest steps. */
function detailOf(r: HubInboxTask, t: InboxTaskView, kind?: ConnectorKind, est?: { estMinutes: number; etaAt: number }): ConnectorTaskDetail {
  return {
    ...rowOf(r, kind, {}, est),
    updatedAt: updatedOf(t),
    title: r.title,
    ...(r.branch ? { branch: r.branch } : {}),
    ...(r.result ? { result: r.result } : {}),
    ...(r.cause ? { cause: r.cause } : {}),
    ...(r.startedAt ? { startedAt: r.startedAt } : {}),
    ...(r.endedAt ? { endedAt: r.endedAt } : {}),
    ...(t.tokenUse ? { tokens: t.tokenUse.input + t.tokenUse.cacheRead + t.tokenUse.cacheWrite + t.tokenUse.output } : {}),
    ...(t.order?.reason ? { lineReason: t.order.reason.en.slice(0, 200) } : {}),
    stepLog: (t.stepLog ?? []).slice(-CONNECTOR_LIMITS.steps),
  };
}

/** This computer's home folder and user name, for the scrub (empty when the system will not tell). */
function safeLeakContext(): { home?: string; username?: string } {
  try {
    return { home: homedir(), username: userInfo().username };
  } catch {
    return {};
  }
}

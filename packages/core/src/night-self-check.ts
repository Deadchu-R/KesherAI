/**
 * Night self-check (task 0a, Roee 20.12; part of the night watchdog r-20261214-07): between 23:00 and 08:00, every 20
 * minutes, KesherAI looks after its own inbox without a model and without Claude tokens. It starts the top waiting task
 * on an idle Claude Code (WORK_LIST category 0a first), moves tasks stuck on Claude's own agent to Claude Code, moves
 * tasks that wait on a provider out of quota (or on Run) to an open provider (a security or private-data task only
 * to Claude Code), runs a task that failed on a test approval
 * once more, restores tasks that vanished from the inbox and frees agents stuck as busy. Everything it does goes into a
 * short night summary that the connector returns (`kesher_night_report`), so the twice-nightly Duet check reads one
 * small answer. It can be turned off in Settings › Task inbox (`taskInbox.nightSelfCheck`, on by default).
 */
import { readFile } from "node:fs/promises";
import { categoryOf, categoryRank, oneListReport, type InboxTaskView } from "@kesher/shared";
import { oneListItemsOf, oneListTasksOf } from "./one-list-inputs.js";
import { inNightWindow } from "./night-lead-watchdog.js";
import { writeFileSafe } from "./replace-file.js";

/** What one check did (the kinds of the summary's lines). */
export type NightActionKind = "started" | "moved" | "rerun" | "restored" | "released" | "failed" | "needs-roee";

/** One recorded action. */
export interface NightAction {
  /** When (ms). */
  at: number;
  kind: NightActionKind;
  /** The task, when the action is about one. */
  taskId?: string;
  /** A short line (English; the connector's reader is an AI). */
  text: string;
}

/** The executors a task may be moved to. */
export type NightTarget = "claude" | "opencode" | "gemini-code" | "gemini" | "codex" | "ghostcli" | "local";

/** What the self-check needs from the inbox runner and the rest of KesherAI. */
export interface NightSelfCheckDeps {
  /** The actions file (absent: memory only, as in tests). */
  file?: string;
  /** Another process runs the check and writes the file, so a report reads it again (kesherd-work.ts). */
  elsewhere?: () => boolean;
  /** The clock (ms). */
  now?: () => number;
  /** The owner's switch (absent: on). */
  enabled?: () => boolean;
  /** The inbox's tasks. */
  tasks: () => Promise<InboxTaskView[]>;
  /** The text of docs/WORK_LIST.md, for the "Not in WORK_LIST" lines (absent or unreadable: those lines are left out). */
  workList?: () => Promise<string | undefined>;
  /** Whether Claude Code is on and has nothing of its own waiting or running (every guard open). */
  claudeIdle: () => Promise<boolean>;
  /** Moves the task to Claude Code, where it starts as Claude's next. Rejects when it could not. */
  startOnClaude: (id: string, why: string) => Promise<void>;
  /** Moves the task to another executor. Rejects when it could not. */
  moveTo: (id: string, to: NightTarget, why: string) => Promise<void>;
  /** Whether the executor can take work now (on, under its cap, not out of quota). */
  providerOpen: (id: string, to: NightTarget) => boolean | Promise<boolean>;
  /** Puts a task that failed on a test approval back in the queue. */
  rerun: (id: string) => Promise<void>;
  /** Puts a task that vanished from the inbox back (undefined: this host cannot, it is reported instead). */
  restore?: (task: InboxTaskView) => Promise<void>;
  /** Frees agents and runs stuck as busy; returns what it freed (a short line per item). */
  releaseBusy?: () => Promise<string[]>;
  /** Whether the task is about security or holds private data (moved to Claude Code only). */
  sensitive?: (t: InboxTaskView) => boolean;
  /** Whether the task is a research task (only those may go to the free Gemini). */
  research?: (t: InboxTaskView) => boolean;
}

/** The self-check runs every 20 minutes. */
const INTERVAL_MS = 20 * 60_000;
/** A task waits this long on Claude's own agent before it counts as stuck. */
const STUCK_AFTER_MS = 40 * 60_000;
/** At most this many moves per check (a night of churn helps nobody). */
const MAX_MOVES = 5;
/** The summary covers this long back. */
const REPORT_MS = 12 * 60 * 60_000;
/** Statuses that count as "waiting for a start". */
const WAITING = new Set(["waiting", "deferred-quota"]);
/** Statuses of tasks still open (the out-of-order section ignores finished ones). */
const OPEN = new Set(["waiting", "queued", "running", "needs-approval", "deferred-quota", "waiting-batch"]);
/** How a failed run's note says that a test approval was missing. */
const APPROVAL_FAIL = /approv|permission|not allowed|denied/i;
/** Where a blocked task may go, in order (Claude Code first, when it is idle). */
const ORDER: NightTarget[] = ["claude", "opencode", "gemini-code", "codex", "gemini", "local", "ghostcli"];

/** The night self-check: timer, actions and one check. */
export class NightSelfCheck {
  private actions: NightAction[] = [];
  private timer?: ReturnType<typeof setInterval>;
  private saving?: Promise<void>;
  private loaded = false;
  /** The ids that were open at the last check (a task missing now was lost) with what is needed to restore them. */
  private seen = new Map<string, InboxTaskView>();
  /** Tasks already re-run once (a second failure is left for Roee). */
  private reran = new Set<string>();
  /** Tasks already reported as lost or stuck (so the summary does not repeat them every 20 minutes). */
  private told = new Set<string>();

  /** Creates the self-check from its deps. */
  constructor(private readonly d: NightSelfCheckDeps) {}

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  /** Reads the actions file once. */
  async load(): Promise<this> {
    if (!this.d.file || (this.loaded && !this.d.elsewhere?.())) return this;
    const raw = JSON.parse(await readFile(this.d.file, "utf8").catch(() => "{}")) as { actions?: unknown; reran?: unknown };
    if (Array.isArray(raw.actions)) this.actions = raw.actions.filter((a): a is NightAction => !!a && typeof (a as NightAction).at === "number").slice(-200);
    if (Array.isArray(raw.reran)) this.reran = new Set(raw.reran.filter((x): x is string => typeof x === "string").slice(-200));
    this.loaded = true;
    return this;
  }

  private save(): void {
    const file = this.d.file;
    if (!file) return;
    const body = JSON.stringify({ actions: this.actions, reran: [...this.reran] });
    this.saving = (this.saving ?? Promise.resolve()).then(() => writeFileSafe(file, body).catch(() => undefined));
  }

  /** Starts the periodic check (the timer never keeps the process alive). */
  start(): void {
    this.stop();
    this.timer = setInterval(() => void this.tick().catch(() => undefined), INTERVAL_MS);
    this.timer.unref?.();
  }

  /** Stops the periodic check. */
  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private note(kind: NightActionKind, text: string, taskId?: string): NightAction {
    const a: NightAction = { at: this.now(), kind, text: text.slice(0, 240), ...(taskId ? { taskId } : {}) };
    this.actions.push(a);
    if (this.actions.length > 200) this.actions = this.actions.slice(-200);
    return a;
  }

  /** The first open provider for this task, by the rules (security or private data only to Claude Code; free Gemini for research only). */
  private async target(t: InboxTaskView, claudeFree: boolean): Promise<NightTarget | undefined> {
    const sensitive = this.d.sensitive?.(t) === true;
    const research = this.d.research ? this.d.research(t) : (t as { kind?: string }).kind === "research";
    const may = async (to: NightTarget): Promise<boolean> => {
      if (to === t.runBy) return false;
      if (to === "claude") return claudeFree;
      if (sensitive) return false;
      if (to === "gemini" && !research) return false;
      // The local models run 23:00–08:00 only.
      if (to === "local" && !inNightWindow(new Date(this.now()))) return false;
      return this.d.providerOpen(t.id, to);
    };
    let open: NightTarget | undefined;
    for (const to of ORDER) {
      if (await may(to)) {
        open = to;
        break;
      }
    }
    // Nothing else can run it: queue it behind Claude Code's own line (it is not out of quota), never leave it on a provider that is off.
    return open ?? (t.runBy !== "claude" && (await this.d.providerOpen(t.id, "claude")) ? "claude" : undefined);
  }

  /**
   * One check: runs only inside the night window and when the owner left it on.
   *
   * @returns The actions of this check (empty when nothing was needed or it did not run).
   */
  async tick(): Promise<NightAction[]> {
    const now = this.now();
    if (!inNightWindow(new Date(now)) || this.d.enabled?.() === false) return [];
    await this.load();
    const before = this.actions.length;
    const run = async (kind: NightActionKind, id: string | undefined, text: string, f: () => Promise<void>): Promise<boolean> => {
      try {
        await f();
        this.note(kind, text, id);
        return true;
      } catch (e) {
        this.note("failed", `${text}: ${String((e as Error).message ?? e).slice(0, 120)}`, id);
        return false;
      }
    };
    let tasks: InboxTaskView[];
    try {
      tasks = await this.d.tasks();
    } catch (e) {
      this.note("failed", `could not read the inbox: ${String((e as Error).message ?? e).slice(0, 120)}`);
      this.save();
      return this.actions.slice(before);
    }
    // 1. Tasks that vanished from the inbox since the last check.
    const ids = new Set(tasks.map((t) => t.id));
    for (const [id, was] of this.seen) {
      if (ids.has(id)) continue;
      this.seen.delete(id);
      if (this.d.restore) await run("restored", id, `${id} (${was.title}) disappeared from the inbox and was put back`, () => this.d.restore!(was));
      else if (!this.told.has(`lost:${id}`)) {
        this.told.add(`lost:${id}`);
        this.note("needs-roee", `${id} (${was.title}) disappeared from the inbox`, id);
      }
    }
    // 2. Agents stuck as busy.
    if (this.d.releaseBusy) {
      const freed = await this.d.releaseBusy().catch(() => [] as string[]);
      for (const line of freed.slice(0, 5)) this.note("released", line);
    }
    let moves = 0;
    let claudeFree = await this.d.claudeIdle().catch(() => false);
    // 3. A task that failed on a test approval runs once more.
    for (const t of tasks) {
      if (t.status !== "failed" || this.reran.has(t.id) || !APPROVAL_FAIL.test(`${t.lastFail?.note ?? ""} ${t.note ?? ""}`) || !/test|check/i.test(`${t.lastFail?.note ?? ""} ${t.note ?? ""}`)) continue;
      this.reran.add(t.id);
      await run("rerun", t.id, `${t.id} failed on a test approval; ran again once`, () => this.d.rerun(t.id));
    }
    // 4. Stuck on Claude's own agent → Claude Code; waiting on a provider out of quota or on Run → an open provider.
    for (const t of [...tasks].sort((a, b) => categoryRank(categoryOf(a)) - categoryRank(categoryOf(b)))) {
      if (moves >= MAX_MOVES) break;
      if (t.runBy === "claude" || !WAITING.has(t.status)) continue;
      const aged = now - (t.addedAt ?? now) > STUCK_AFTER_MS;
      const stuckOnOwn = (t.runBy as string) === "opus" && aged;
      const quota = t.status === "deferred-quota" && (t.retryAt ?? 0) > now;
      // Antigravity tasks wait for a press of Run; one that has waited a long time at night will not get it.
      const needsRun = t.status === "waiting" && t.runBy === "antigravity" && aged;
      if (!stuckOnOwn && !quota && !needsRun) continue;
      if (stuckOnOwn) {
        if (!claudeFree) continue;
        if (await run("moved", t.id, `${t.id} was stuck on Claude's own agent; moved to Claude Code`, () => this.d.startOnClaude(t.id, "night self-check: stuck on Claude's own agent"))) {
          claudeFree = false;
          moves++;
        }
        continue;
      }
      const to = await this.target(t, claudeFree);
      if (!to) {
        if (!this.told.has(`nowhere:${t.id}`)) {
          this.told.add(`nowhere:${t.id}`);
          this.note("needs-roee", `${t.id} (${t.title}) waits on ${t.runBy} (${quota ? "out of quota" : "needs Run"}) and no provider can take it`, t.id);
        }
        continue;
      }
      const why = `night self-check: ${t.runBy} ${quota ? "out of quota" : "needs Run"}`;
      const done = await run(to === "claude" ? "started" : "moved", t.id, `${t.id} waited on ${t.runBy} (${quota ? "out of quota" : "needs Run"}); moved to ${to}`, () => (to === "claude" ? this.d.startOnClaude(t.id, why) : this.d.moveTo(t.id, to, why)));
      if (done) {
        moves++;
        if (to === "claude") claudeFree = false;
      }
    }
    // 5. Claude Code is idle while tasks wait: start the top one by category (0a first).
    if (claudeFree) {
      const top = tasks.filter((t) => t.runBy !== "claude" && t.status === "waiting").sort((a, b) => categoryRank(categoryOf(a)) - categoryRank(categoryOf(b)) || (a.addedAt ?? 0) - (b.addedAt ?? 0))[0];
      if (top) await run("started", top.id, `Claude Code was idle; started ${top.id} (${top.title}, category ${categoryOf(top)})`, () => this.d.startOnClaude(top.id, "night self-check: Claude Code idle"));
    }
    // Remember what is open now, for the next check's "disappeared" test.
    this.seen = new Map(tasks.filter((t) => !["done", "declined", "skipped"].includes(t.status)).map((t) => [t.id, t]));
    this.save();
    return this.actions.slice(before);
  }

  /** The recorded actions (tests). */
  list(): NightAction[] {
    return this.actions.map((a) => ({ ...a }));
  }

  /**
   * The short night summary for the connector: what was started, moved, re-run, restored, released, what failed, and
   * what needs the owner. One small text, so the Duet coordinator's check reads one answer.
   */
  async report(): Promise<string> {
    await this.load();
    const from = this.now() - REPORT_MS;
    const mine = this.actions.filter((a) => a.at >= from);
    const on = this.d.enabled?.() !== false;
    const head = `Night self-check (every 20 min, 23:00-08:00): ${on ? "on" : "OFF (Settings › Task inbox)"}.`;
    // Failed and partial tasks that stay on the board, with the reason (22.12: failed tasks vanished from the morning view).
    const kept = await this.keptFailures(from);
    const order = [...(await this.outOfOrder()), ...(await this.notInWorkList())];
    if (!mine.length && !kept.length && !order.length) return `${head}\nNothing to report in the last 12 hours.`;
    const kinds: Array<[NightActionKind, string]> = [["started", "Started"], ["moved", "Moved"], ["rerun", "Re-run"], ["restored", "Restored"], ["released", "Released"], ["failed", "Failed"], ["needs-roee", "Needs Roee"]];
    const lines = kinds.flatMap(([k, label]) => {
      const rows = mine.filter((a) => a.kind === k);
      return rows.length ? [`${label} (${rows.length}):`, ...rows.slice(-8).map((a) => `- ${new Date(a.at).toISOString().slice(11, 16)} ${a.text}`)] : [];
    });
    return [head, ...lines, ...kept, ...order].join("\n");
  }

  /**
   * "Out of order / no category" (the one-list report, shared one-list-report.ts): tasks with no category and running
   * tasks whose category comes after one that still has a waiting task.
   *
   * @returns The lines (a heading and at most 10 ids), or none.
   */
  private async outOfOrder(): Promise<string[]> {
    let tasks: InboxTaskView[];
    try {
      tasks = await this.d.tasks();
    } catch {
      return [];
    }
    const r = oneListReport([], tasks.filter((t) => OPEN.has(t.status)).map((t) => ({ id: t.id, title: t.title, status: t.status, category: t.category })));
    const ids = [...r.outOfOrder.map((o) => `${o.task.id} (running ${o.category}, ${o.waitingCategory} waits)`), ...r.tasksWithoutCategory.map((t) => `${t.id} (no category)`)];
    if (!ids.length) return [];
    return [`Out of order / no category (${ids.length}):`, ...ids.slice(0, 10).map((x) => `- ${x}`)];
  }

  /**
   * "Not in WORK_LIST": open, failed and partial tasks that no work-list item points to (by anchor, title or task id),
   * so the list and the board stay one. Left out when the list cannot be read.
   *
   * @returns The lines (a heading and at most 10 tasks), or none.
   */
  private async notInWorkList(): Promise<string[]> {
    const text = await this.d.workList?.().catch(() => undefined);
    if (!text) return [];
    let tasks: InboxTaskView[];
    try {
      tasks = await this.d.tasks();
    } catch {
      return [];
    }
    const rows = oneListReport(oneListItemsOf(text), oneListTasksOf(tasks), text).tasksNotInWorkList;
    if (!rows.length) return [];
    return [`Not in WORK_LIST (${rows.length}):`, ...rows.slice(-10).map((t) => `- ${t.id} ${(t.title ?? "").slice(0, 60)}`)];
  }

  /**
   * The tasks that ended failed or partial since `from` and are still on the board, one line each with its reason.
   *
   * @param from - Start of the report window (ms).
   * @returns The lines (a heading and at most 12 tasks), or none.
   */
  private async keptFailures(from: number): Promise<string[]> {
    let tasks: InboxTaskView[];
    try {
      tasks = await this.d.tasks();
    } catch {
      return [];
    }
    const rows = tasks.filter((t) => (t.status === "failed" || t.status === "partial") && (t.endedAt ?? t.addedAt ?? 0) >= from);
    if (!rows.length) return [];
    const why = (t: InboxTaskView) => (t.note ?? t.lastFail?.note ?? "no reason recorded").replace(/\s+/g, " ").slice(0, 140);
    return [`Failed or partial, kept on the board (${rows.length}):`, ...rows.slice(-12).map((t) => `- ${t.id} ${t.status}: ${t.title.slice(0, 60)} — ${why(t)}`)];
  }
}

/**
 * Progress-based watching of one agent run (Roee, 2026-11-24: "why a time limit at all?"; overnight all 10 paid OpenCode
 * runs were killed at 15 minutes while working and their work was lost).
 *
 * Generic: any agent run (task inbox of every executor, self-work, a chat's agent) can attach a {@link RunGuard}. It has
 * three layers:
 * 1. Hard rules in code ({@link RunWatch}): stop when nothing changed for `stallMs`, when the same step repeats
 *    {@link REPEAT_LIMIT} times in a row, at the request budget, or at the safety ceiling.
 * 2. A rescue: before a stall or repeat stops the run, a different model is asked for ONE concrete hint, which is
 *    injected into the run; at most once per run, and the run gets one more stall window.
 * 3. A light watchdog: every few minutes a small local model looks at the latest steps and answers `ok`, `stuck` or
 *    `off-task`. It never stops a run; `stuck` and `off-task` only trigger the rescue early (and `off-task` is passed on
 *    to the reviewer).
 * A user's own chat uses `advise` instead of `stop`/`inject`: it only reports (the chat shows "the agent may be stuck").
 *
 * Everything takes its clock and model calls as parameters, so tests run with fakes and no real waiting.
 */
import { createHash } from "node:crypto";
import { dangerReason, deleteOutside } from "@kesher/agent";
import { HEAVY_STEP_CHARS } from "./usage-log.js";

/** Why a run is stopped: no progress, the same step again and again, the request budget, or the safety ceiling. */
export type StopReason = "stall" | "repeat" | "budget" | "ceiling" | "danger";

/** What makes a rescue or an advice: a hard rule, or the watchdog's verdict. */
export type Worry = StopReason | "stuck" | "off-task";

/** The same step this many times in a row stops the run. */
export const REPEAT_LIMIT = 4;
/** How often the watchdog looks (ms). */
export const LOOK_EVERY_MS = 3 * 60_000;
/** The step lines kept for the rescue and the watchdog. */
const KEEP_LINES = 40;

/** The safety ceiling never goes below this many minutes (older saved settings still say 15). */
export const SAFETY_FLOOR_MINUTES = 120;

/**
 * The limits for one task: the stall window and request budget from the settings, and the safety ceiling as the longest
 * of the task's own minutes, the setting and {@link SAFETY_FLOOR_MINUTES}.
 *
 * @param task - The task's `maxMinutes`.
 * @param s - The settings (`maxMinutes`, `stallMinutes`, `maxRequests`; each may be unset).
 */
export function limitsFor(task: number, s: { maxMinutes?: number; stallMinutes?: number; maxRequests?: number }): WatchLimits & { stallMinutes: number; ceilingMinutes: number } {
  const stallMinutes = Math.max(1, s.stallMinutes ?? 10);
  const ceilingMinutes = Math.max(task || 0, s.maxMinutes ?? 0, SAFETY_FLOOR_MINUTES);
  return { stallMs: stallMinutes * 60_000, maxRequests: Math.max(1, s.maxRequests ?? 80), ceilingMs: ceilingMinutes * 60_000, stallMinutes, ceilingMinutes };
}

/** One step the agent took (a tool call). */
export interface AgentStep {
  tool: string;
  /** The arguments (any shape; compared by hash, shown briefly). */
  args?: unknown;
  /** The error it ended with, if any. */
  error?: string;
  /** The agent's session found that it only removes a temporary folder the run made. */
  tempCleanup?: boolean;
}

/** What the worktree looks like now: a hash of its changes and the changed paths. */
export interface WorkProbe {
  fp: string;
  files: string[];
}

/** The numbers of a watch. */
export interface WatchLimits {
  /** No progress for this long stops the run. */
  stallMs: number;
  /** The most steps (requests) one run may take. */
  maxRequests: number;
  /** The safety ceiling for the whole run. */
  ceilingMs: number;
}

/**
 * A stable key for a step: the tool and a short hash of its arguments (same tool + same arguments = same key).
 *
 * @param tool - The tool's name.
 * @param args - Its arguments.
 */
export function stepKey(tool: string, args?: unknown): string {
  const text = typeof args === "string" ? args : JSON.stringify(args ?? null, (_k, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1))) : v)) ?? "";
  return `${tool}:${createHash("sha1").update(text).digest("hex").slice(0, 10)}`;
}

/** How much of a step's text {@link stepLine} tidies (enough for 120 characters unless it is mostly spaces). */
const LINE_SOURCE_CHARS = 2000;

/**
 * A step as one short line for a model to read.
 * Only the start is tidied (the line keeps 120 characters): collapsing the spaces of a whole 1 MB write_file first took
 * most of the guard's 26 ms per step (scan 29.11).
 */
export function stepLine(s: AgentStep): string {
  const a = typeof s.args === "string" ? s.args : s.args === undefined ? "" : JSON.stringify(s.args);
  const short = (x: string) => x.slice(0, LINE_SOURCE_CHARS).replace(/\s+/g, " ").slice(0, 120);
  return `${s.tool}${a ? ` ${short(a)}` : ""}${s.error ? ` ERROR: ${short(s.error)}` : ""}`;
}

/** The English note for a stop (shown on the task). */
export function stopNote(reason: StopReason, o: { stallMinutes: number; maxRequests: number; ceilingMinutes: number }): string {
  switch (reason) {
    case "stall":
      return `Stopped: no progress for ${o.stallMinutes} minutes.`;
    case "repeat":
      return `Stopped: the same step repeated ${REPEAT_LIMIT} times.`;
    case "budget":
      return `Stopped at the request budget (${o.maxRequests}).`;
    case "ceiling":
      return `Stopped at the ${o.ceilingMinutes}-minute safety limit.`;
    case "danger":
      return "Stopped: a step ran a dangerous command (the reason is in the watch log).";
  }
}

/** How many recent steps a new step is compared with (a step among them is not progress). */
export const RECENT_STEPS = 8;

/** What a run is told when it keeps calling what the loop guard refused. */
const REFUSED_HINT = "[KesherAI] That call was refused because nothing changed since it last ran. Do not send it again: read its earlier output, edit what is wrong (then you may run it again), or finish and report what is left.";

/** The hard rules: counts steps, tells progress from no progress, and says when a limit is reached. */
export class RunWatch {
  /** Steps taken so far (every one is a request). */
  requests = 0;
  /** A rescue was already used. */
  rescued = false;
  private readonly start: number;
  private lastProgress: number;
  /** The worktree fingerprint at the first look (not progress by itself); undefined before it. */
  private fp: string | undefined;
  private files: string[] = [];
  private prevKey: string | undefined;
  /** The keys of the last {@link RECENT_STEPS} steps: a step among them is a loop, not progress. */
  private recentKeys: string[] = [];
  private streak = 0;
  private ceilingPassed = false;
  private lines: string[] = [];
  private unseen: string[] = [];

  /**
   * @param limits - The numbers.
   * @param now - The clock.
   * @param probe - Reads the worktree (a changed file counts as progress); absent: only steps count.
   * @param holdWhile - True while the run legitimately waits (for the owner's approval, a model load, an engine job): the
   *   stall clock does not run then and starts again when it turns false.
   */
  constructor(readonly limits: WatchLimits, private readonly now: () => number, private readonly probe?: () => Promise<WorkProbe>, private readonly holdWhile?: () => boolean) {
    this.start = now();
    this.lastProgress = this.start;
  }

  /**
   * A new attempt on another model: its own request budget, repeat count and stall window (found 25.11: free models that
   * failed first spent the budget, and the paid model that took over was stopped after 6 steps).
   */
  newAttempt(): void {
    this.requests = 0;
    this.streak = 0;
    this.prevKey = undefined;
    this.recentKeys = [];
    this.lastProgress = this.now();
  }

  /**
   * Records one step. A step that is none of the last {@link RECENT_STEPS} counts as progress, so a run that goes round
   * between a few steps (search A, search B, search A …; found 13.12: an agent chat did that for an hour) stalls.
   *
   * @returns `budget` or `repeat` when this step reached that limit.
   */
  step(s: AgentStep): StopReason | undefined {
    this.requests++;
    const key = stepKey(s.tool, s.args);
    // Looking again at a background command is waiting, not a repeat (30.12); the stall window still applies.
    this.streak = s.tool === "command_output" || s.tool === "commands" ? 0 : key === this.prevKey ? this.streak + 1 : 1;
    if (!this.recentKeys.includes(key)) this.lastProgress = this.now();
    this.recentKeys = [...this.recentKeys, key].slice(-RECENT_STEPS);
    this.prevKey = key;
    const line = stepLine(s);
    this.lines = [...this.lines, line].slice(-KEEP_LINES);
    this.unseen = [...this.unseen, line].slice(-KEEP_LINES);
    if (this.requests >= this.limits.maxRequests) return "budget";
    if (this.streak >= REPEAT_LIMIT) return "repeat";
    return undefined;
  }

  /**
   * Looks at the clock and the worktree.
   *
   * @returns `ceiling` or `stall` when that limit is reached.
   */
  async check(): Promise<StopReason | undefined> {
    const now = this.now();
    if (!this.ceilingPassed && now - this.start >= this.limits.ceilingMs) return "ceiling";
    if (this.holdWhile?.()) {
      this.lastProgress = now;
      return undefined;
    }
    if (this.probe) {
      const p = await this.probe().catch(() => undefined);
      if (p) {
        if (this.fp !== undefined && p.fp !== this.fp) this.lastProgress = this.now();
        this.fp = p.fp;
        this.files = p.files;
      }
    }
    return this.now() - this.lastProgress >= this.limits.stallMs ? "stall" : undefined;
  }

  /** The rescue was given: one more window, and the repeat count starts again. */
  rescue(): void {
    this.rescued = true;
    this.lastProgress = this.now();
    this.streak = 0;
    this.prevKey = undefined;
  }

  /** Something is going on between steps (a command runs, a long answer streams): not a stall. The ceiling stays. */
  alive(): void {
    this.lastProgress = this.now();
  }

  /** The repeat count and the stall window start again (a hint about a refused step; the run's one rescue is kept). */
  again(): void {
    this.lastProgress = this.now();
    this.streak = 0;
    this.prevKey = undefined;
  }

  /** The ceiling was passed and the run goes on (a user's chat): it is not reported again, so a stall can still be seen. */
  passCeiling(): void {
    this.ceilingPassed = true;
  }

  /** The last `n` step lines (for the rescue prompt). */
  recent(n = 10): string[] {
    return this.lines.slice(-n);
  }

  /** The step lines since the last call (for the watchdog), and the paths changed now. */
  sinceLastLook(): { steps: string[]; files: string[] } {
    const steps = this.unseen;
    this.unseen = [];
    return { steps, files: this.files };
  }
}

/** The watchdog's answer. */
export interface WatchVerdict {
  state: "ok" | "stuck" | "off-task";
  why: string;
}

/**
 * Reads the small model's answer: JSON `{state, why}`, possibly inside other text or a code fence.
 *
 * @returns The verdict, or undefined when the answer is not one (a model that rambles counts as `ok`: it never stops a run).
 */
export function parseWatchVerdict(text: string): WatchVerdict | undefined {
  const m = /\{[\s\S]*\}/.exec(text);
  if (!m) return undefined;
  try {
    const j = JSON.parse(m[0]) as { state?: unknown; why?: unknown };
    if (j.state !== "ok" && j.state !== "stuck" && j.state !== "off-task") return undefined;
    return { state: j.state, why: typeof j.why === "string" ? j.why.replace(/\s+/g, " ").slice(0, 200) : "" };
  } catch {
    return undefined;
  }
}

/** The system line and prompt for the watchdog's look. */
export function watchdogPrompt(o: { goal: string; allowedPaths: readonly string[]; steps: readonly string[]; files: readonly string[]; flags?: readonly string[] }): { system: string; prompt: string } {
  return {
    system: 'You watch a coding agent. Answer ONLY with JSON: {"state":"ok"|"stuck"|"off-task","why":"<one short sentence>"}. "stuck": it repeats itself, loops on errors, wastes requests (see the flags) or does nothing useful. "off-task": it works on files or things unrelated to the goal. Otherwise "ok". In "why" say what is wasteful, e.g. "re-reading the same large file each step".',
    prompt: [`Goal: ${o.goal.slice(0, 600)}`, `Allowed paths: ${o.allowedPaths.slice(0, 12).join(", ") || "any"}`, `Files changed now: ${o.files.slice(0, 20).join(", ") || "none"}`, ...(o.flags?.length ? [`Usage flags: ${o.flags.join("; ")}`] : []), "Steps since the last look:", ...o.steps.slice(-25).map((l) => `- ${l}`)].join("\n"),
  };
}

/** The system line and prompt for the rescue (one concrete hint from a different model). */
export function rescuePrompt(o: { goal: string; reason: Worry; steps: readonly string[] }): { system: string; prompt: string } {
  return {
    system: "A coding agent seems stuck. Give ONE concrete hint (at most 3 sentences) that would get it moving: a specific next action, file or fix. No preface.",
    prompt: [`Goal: ${o.goal.slice(0, 800)}`, `Why it looks stuck: ${o.reason}`, "Its last steps:", ...o.steps.slice(-10).map((l) => `- ${l}`)].join("\n"),
  };
}

/** What a guard may do. Without `inject`/`stop` (a user's own chat) it only advises. */
export interface GuardHooks {
  /** Asks a different model for one hint (undefined: none could answer). */
  rescue?: (o: { reason: Worry; steps: string[] }) => Promise<{ hint: string; model: string } | undefined>;
  /** Puts the hint into the running agent as a user message. */
  inject?: (hint: string) => Promise<void>;
  /** The watchdog's look (undefined: no small model available now). */
  look?: (o: { steps: string[]; files: string[]; flags: string[] }) => Promise<WatchVerdict | undefined>;
  /** A usage anomaly the code found (a heavy step, far over the usual requests); the watchdog is told, nothing is stopped. */
  anomaly?: (detail: string) => void;
  /** Ends the run. */
  stop?: (reason: StopReason) => void;
  /** Which limits `stop` ends the run for; the others are only advised and the watching goes on (absent: all of them). */
  stops?: (reason: StopReason) => boolean;
  /** Tells the user the agent may be stuck, with the hint when there is one (a user's chat; nothing is stopped). */
  advise?: (o: { reason: Worry; why: string; hint?: string }) => void;
  /** Writes a line to the task's steps. */
  log: (line: string) => void;
}

/** Tool names of an outside coder's shell step (OpenCode `bash`, Claude `Bash`, Gemini `run_shell_command`, ...). */
const SHELL_TOOLS = /^(bash|shell|sh|run_command|run_shell_command|execute|exec|terminal|powershell|cmd|command)$/i;

/**
 * Reads the command line of a shell step of an outside coder, which has its own permissions and so never goes through
 * KesherAI's approval gate.
 *
 * @param s - The step.
 * @returns The command line, or undefined when the step is not a shell step or holds no command.
 */
export function shellCommandOf(s: AgentStep): string | undefined {
  if (!SHELL_TOOLS.test(s.tool.trim())) return undefined;
  const a = s.args;
  if (typeof a === "string") return a.trim() || undefined;
  if (!a || typeof a !== "object") return undefined;
  const o = a as Record<string, unknown>;
  const inner = o.input && typeof o.input === "object" ? (o.input as Record<string, unknown>) : o;
  for (const k of ["command", "cmd", "script", "input"]) if (typeof inner[k] === "string" && (inner[k] as string).trim()) return (inner[k] as string).trim();
  return undefined;
}

/**
 * The tiny hard-block list for Claude Code (it has its own permission system on the user's subscription): only what must
 * never happen from any executor. A force push, a push to or a change of the release branch, a delete outside the
 * task's worktree, and secrets or personal paths written into git.
 *
 * @param command - The shell command.
 * @param workspace - The task's worktree.
 * @returns Why it is blocked, or undefined.
 */
export function hardBlockReason(command: string, workspace?: string): string | undefined {
  if (/\bgit\s+push\b[^\n;&|]*(\s--force(-with-lease)?\b|\s-[a-z]*f[a-z]*\b|\s\+\S)/i.test(command)) return "force-pushes";
  if (/\bgit\s+push\b[^\n;&|]*(?:^|[\s:/])release(?![\w./-])/i.test(command)) return "pushes to the release branch";
  if (/\bgit\s+(branch\s+(-[a-zA-Z]+\s+)*release(?![\w./-])|checkout\s+(-[bB]\s+)?release(?![\w./-])|switch\s+(-c\s+)?release(?![\w./-])|reset\b[^\n;&|]*\s(origin\/)?release(?![\w./-])|update-ref\s+\S*release(?![\w./-]))/.test(command)) return "changes the release branch";
  if (workspace !== undefined && deleteOutside(command, workspace)) return "deletes files outside the task's worktree";
  if (/\bgit\s+add\b[^\n;&|]*(\.env\b|\.pem\b|\.key\b|id_rsa|credentials\.json)/i.test(command)) return "adds secrets to git";
  if (/\bgit\s+commit\b[^\n]*(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|(?:[A-Za-z]:[\\/]+Users[\\/]+|\/home\/|\/Users\/)[^\s\\/]+)/.test(command)) return "writes a secret or a personal path into git";
  return undefined;
}

/** Joins a {@link RunWatch}, the rescue and the watchdog for one run. Call {@link RunGuard.step} per step and {@link RunGuard.tick} on a timer. */
export class RunGuard {
  /** Set once a stop was ordered. */
  stopped: StopReason | undefined;
  /** What the watchdog saw when it said `off-task` (for the reviewer). */
  offTask: string | undefined;
  private busy = false;
  private lastLook: number;
  private advised = false;
  /** The last step was refused by the loop guard, and whether the run was already told what to do instead. */
  private refused = false;
  private nudged = false;
  private flags: string[] = [];
  private overFlagged = false;

  /**
   * @param watch - The hard rules.
   * @param hooks - What the guard may do.
   * @param now - The clock.
   * @param lookEveryMs - How often the watchdog looks.
   * @param overBaseline - Says why a request count is far above the usual for this kind of run (usage-log.ts), or undefined.
   * @param workspace - The run's project folder. Set only for an outside coder with its own permissions (inbox): a shell step
   *   that `dangerReason` (the same list as the chat's approval gate) names stops the run, because nobody can be asked.
   * @param hardOnly - Claude Code (own permission system): only {@link hardBlockReason} stops the run.
   */
  constructor(readonly watch: RunWatch, private readonly hooks: GuardHooks, private readonly now: () => number, private readonly lookEveryMs = LOOK_EVERY_MS, private readonly overBaseline?: (requests: number) => string | undefined, private readonly workspace?: string, private readonly hardOnly = false) {
    this.lastLook = now();
  }

  /** Records one step; a limit reached acts at once. */
  step(s: AgentStep): void {
    if (this.stopped) return;
    const cmd = this.workspace !== undefined && !s.tempCleanup ? shellCommandOf(s) : undefined;
    const danger = cmd ? (this.hardOnly ? hardBlockReason(cmd, this.workspace) : dangerReason(cmd, this.workspace)) : undefined;
    if (danger && this.hooks.stop) {
      this.hooks.log(`${this.hardOnly ? "Blocked command" : "Dangerous command"} (${danger}): ${cmd!.replace(/\s+/g, " ").slice(0, 160)}`);
      this.stopped = "danger";
      this.hooks.stop("danger");
      return;
    }
    const size = (typeof s.args === "string" ? s.args : JSON.stringify(s.args ?? "")).length;
    if (size > HEAVY_STEP_CHARS) this.flag(`Heavy step: ${s.tool} (${size} characters of input)`);
    this.refused = !!s.error && s.error.includes("with exactly these arguments twice");
    const r = this.watch.step(s);
    const over = !this.overFlagged ? this.overBaseline?.(this.watch.requests) : undefined;
    if (over) {
      this.overFlagged = true;
      this.flag(`Over the usual: ${over}`);
    }
    if (r) void this.reached(r);
  }

  /** One look at the clock, the worktree and (every few minutes) the watchdog. */
  async tick(): Promise<void> {
    if (this.stopped || this.busy) return;
    const r = await this.watch.check();
    if (r) return this.reached(r);
    if (this.hooks.look && this.now() - this.lastLook >= this.lookEveryMs) {
      this.lastLook = this.now();
      const flags = this.flags;
      this.flags = [];
      const v = await this.hooks.look({ ...this.watch.sinceLastLook(), flags }).catch(() => undefined);
      if (v && v.state !== "ok") {
        this.hooks.log(`Watchdog: ${v.state}${v.why ? ` — ${v.why}` : ""}`);
        if (v.state === "off-task") this.offTask = v.why || "worked on something unrelated";
        await this.help(v.state, v.why);
      }
    }
  }

  private flag(detail: string): void {
    this.flags = [...this.flags, detail].slice(-5);
    this.hooks.anomaly?.(detail);
  }

  private async reached(r: StopReason): Promise<void> {
    if (this.stopped || this.busy) return;
    // A refused step repeated: the agent is told once what to do instead before anything stops it.
    if (r === "repeat" && this.refused && !this.nudged && this.hooks.inject) {
      this.nudged = true;
      this.watch.again();
      await this.hooks.inject(REFUSED_HINT).catch(() => undefined);
      return;
    }
    // Without anyone to ask, the stop is made at once, before a further step can reach another limit.
    if ((r === "stall" || r === "repeat") && this.hooks.rescue && (await this.help(r, r === "stall" ? "no progress" : "the same step again and again"))) return;
    // A limit that does not end the run (a user's chat) is told, and the run stays watched.
    if (!this.hooks.stop || this.hooks.stops?.(r) === false) {
      if (r === "ceiling") this.watch.passCeiling();
      this.advise(r, r);
      return;
    }
    this.stopped = r;
    this.hooks.stop(r);
  }

  /** One rescue per run (inbox), or one advice (a chat). @returns Whether a hint went to the agent or the user. */
  private async help(reason: Worry, why: string): Promise<boolean> {
    if (this.watch.rescued || this.advised || !this.hooks.rescue || this.busy) return false;
    this.busy = true;
    try {
      const h = await this.hooks.rescue({ reason, steps: this.watch.recent(10) });
      if (this.hooks.inject) {
        if (!h) return false;
        await this.hooks.inject(h.hint);
        this.watch.rescue();
        this.hooks.log(`Rescued by ${h.model}: ${h.hint.split(/\r?\n/)[0]!.slice(0, 160)}`);
        return true;
      }
      this.advise(reason, why, h?.hint);
      return true;
    } catch {
      return false;
    } finally {
      this.busy = false;
    }
  }

  private advise(reason: Worry, why: string, hint?: string): void {
    if (this.advised || !this.hooks.advise) return;
    this.advised = true;
    this.watch.rescue();
    this.hooks.advise({ reason, why, ...(hint ? { hint } : {}) });
  }
}

/** The end reviewer's answer. */
export interface ReviewVerdict {
  verdict: "ok" | "doubtful" | "reject";
  reasons: string[];
}

/**
 * Reads the reviewer's JSON `{verdict, reasons}`.
 *
 * @returns The review, or undefined when the answer is not one.
 */
export function parseReview(text: string): ReviewVerdict | undefined {
  const m = /\{[\s\S]*\}/.exec(text);
  if (!m) return undefined;
  try {
    const j = JSON.parse(m[0]) as { verdict?: unknown; reasons?: unknown };
    if (j.verdict !== "ok" && j.verdict !== "doubtful" && j.verdict !== "reject") return undefined;
    const reasons = Array.isArray(j.reasons) ? j.reasons.map((r) => String(r).replace(/\s+/g, " ").slice(0, 200)).filter(Boolean).slice(0, 5) : [];
    return { verdict: j.verdict, reasons };
  } catch {
    return undefined;
  }
}

/** The system line and prompt for the end reviewer. */
export function reviewPrompt(o: { goal: string; acceptance?: string; allowedPaths: readonly string[]; diff: string; offTask?: string }): { system: string; prompt: string } {
  return {
    system: 'You review a code change against its task. Answer ONLY with JSON: {"verdict":"ok"|"doubtful"|"reject","reasons":["<short>", ...]}. "reject": it does not do the task, breaks something obvious or touches unrelated things. "doubtful": it may be fine but something needs a human look. Otherwise "ok".',
    prompt: [`Goal: ${o.goal.slice(0, 1200)}`, o.acceptance ? `Acceptance: ${o.acceptance.slice(0, 600)}` : "", `Allowed paths: ${o.allowedPaths.slice(0, 20).join(", ") || "any"}`, o.offTask ? `A watcher noted: it worked off-task (${o.offTask}).` : "", "Diff:", o.diff.slice(0, 14_000)].filter(Boolean).join("\n"),
  };
}

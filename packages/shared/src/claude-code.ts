/**
 * Claude Code as a task-inbox executor (docs/WORK_LIST.md "Claude as a KesherAI executor"; docs/RESEARCH_LOG.md
 * 2026-11-24): the user's own `claude` CLI on the PC, signed in with their own Claude subscription (never an API key),
 * run headless in a worktree. These are the settings, the state the pages show, and the quota rule both sides share.
 *
 * @packageDocumentation
 */

/** Settings > Task inbox > Claude Code (config `taskInbox.claude`). */
export interface ClaudeSettings {
  /** Claude Code may take tasks (off: its tasks wait). */
  enabled: boolean;
  /** Each task waits for the user's Run tap (default on, like Antigravity); off: they start by themselves. */
  askRun: boolean;
  /**
   * When Claude Code is idle it takes for itself the next code task still queued (not started) on another provider,
   * and any task whose last run on GhostCLI failed (default on; WORK_LIST 0a, Roee 11.12). There is no daily cap: the
   * subscription guards below hold it back.
   */
  pullUnstarted: boolean;
  /** No new task while the 5-hour window is at or above this percent (default 80). */
  fiveHourMax: number;
  /** No new task while the weekly window is at or above this percent (default 85). */
  weekMax: number;
  /** The model alias or id passed to `--model` (empty: Claude Code's own default). */
  model: string;
  /**
   * "Claude Code tasks at once" (1–3, default 1; Roee 19.12): how many Claude Code tasks may run side by side, each
   * in its own worktree. The subscription guards above still hold every new start.
   */
  parallel?: number;
  /** A one-off override until a time ("3 until 11:00"); after `until` the setting above counts again. */
  parallelOverride?: { lanes: number; until: number };
}

/** The defaults (Roee, 2026-11-24). */
export const CLAUDE_DEFAULTS: ClaudeSettings = { enabled: true, askRun: true, pullUnstarted: true, fiveHourMax: 80, weekMax: 85, model: "", parallel: 1 };

/** The most Claude Code tasks that may run at once. */
export const CLAUDE_MAX_LANES = 3;

/**
 * How many Claude Code tasks may run at once now: the one-off override while it lasts, else the setting (1–3).
 *
 * @param s - The Claude Code settings.
 * @param now - The clock (ms).
 * @returns The number of lanes (1–3).
 */
export function claudeLanes(s: Pick<ClaudeSettings, "parallel" | "parallelOverride">, now: number): number {
  const o = s.parallelOverride;
  const n = o && o.until > now ? o.lanes : s.parallel ?? 1;
  return Math.min(CLAUDE_MAX_LANES, Math.max(1, Math.floor(Number(n) || 1)));
}

/** One usage window of the subscription: how much of it is used and when it resets. */
export interface ClaudeWindow {
  /** 0–100. */
  usedPercentage: number;
  /** When the window resets (ms since epoch). */
  resetsAt: number;
}

/**
 * The last reading of the subscription's limits, from Claude Code itself (its status-line JSON or its stream's
 * `rate_limit_event`): the whole account, the Claude app included. A window may be missing ("unknown").
 */
export interface ClaudeQuota {
  fiveHour?: ClaudeWindow;
  sevenDay?: ClaudeWindow;
  /** When it was read (ms since epoch). */
  at: number;
}

/** What Settings › Connections and the inbox show about Claude Code on this PC. */
export interface ClaudeState {
  /** The `claude` program was found and answered `--version`. */
  installed: boolean;
  version?: string;
  /** `claude auth status`: signed in (undefined: not known yet). */
  loggedIn?: boolean;
  /** How it is signed in: the user's subscription (allowed), an API key (refused), or none. */
  account?: "subscription" | "api-key" | "none";
  /** The plan's name when Claude Code says it (`max`, `pro`). */
  plan?: string;
  /** The last quota reading with its time (absent: none yet). */
  quota?: ClaudeQuota;
  /** Why no Claude task starts now, and until when (absent: it can start). */
  blocked?: { why: string; until?: number };
  /** Tasks started today. */
  used: number;
  /** Tokens the day's Claude Code runs reported (absent: none reported). */
  tokensToday?: number;
  /** When the install and login were last checked (ms since epoch). */
  checkedAt?: number;
}

/**
 * Whether the quota holds back a new Claude Code task: a window at or above its threshold that has not reset yet. A
 * missing window is unknown and holds nothing back (a usage-limit message from the CLI still stops the run).
 *
 * @param q - The last reading (undefined: unknown).
 * @param s - The thresholds.
 * @param now - The clock (ms).
 * @returns The window that blocks, its percent and its reset, or undefined.
 */
export function claudeQuotaBlock(q: ClaudeQuota | undefined, s: Pick<ClaudeSettings, "fiveHourMax" | "weekMax">, now: number): { window: "five_hour" | "seven_day"; used: number; until: number } | undefined {
  if (!q) return undefined;
  const over = (w: ClaudeWindow | undefined, max: number) => !!w && w.resetsAt > now && w.usedPercentage >= max;
  // The weekly window first: it lasts longer, so its reset is the real "until".
  if (over(q.sevenDay, s.weekMax)) return { window: "seven_day", used: q.sevenDay!.usedPercentage, until: q.sevenDay!.resetsAt };
  if (over(q.fiveHour, s.fiveHourMax)) return { window: "five_hour", used: q.fiveHour!.usedPercentage, until: q.fiveHour!.resetsAt };
  return undefined;
}

/**
 * A window's percent for a card: rounded, or undefined when unknown or already reset.
 *
 * @param w - The window.
 * @param now - The clock (ms).
 */
export function claudeWindowPercent(w: ClaudeWindow | undefined, now: number): number | undefined {
  return w && w.resetsAt > now ? Math.round(w.usedPercentage) : undefined;
}

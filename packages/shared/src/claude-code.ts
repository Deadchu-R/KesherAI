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
  /** The model alias or id passed to `--model` (empty: Claude Code's own default). New installs: `sonnet` (12-MP: a cheap default). */
  model: string;
  /** The reasoning effort passed to `--effort` (empty: Claude Code's own; absent in older settings = empty). */
  effort?: ClaudeEffort;
}

/** Claude Code's `--effort` levels; "" leaves it to Claude Code. */
export const CLAUDE_EFFORTS = ["", "low", "medium", "high", "xhigh", "max"] as const;

/** One of {@link CLAUDE_EFFORTS}. */
export type ClaudeEffort = (typeof CLAUDE_EFFORTS)[number];

/** The defaults (Roee, 2026-11-24; 14.12 standing rule 12-MP: a cheap model and a medium effort unless chosen). */
export const CLAUDE_DEFAULTS: ClaudeSettings = { enabled: true, askRun: true, pullUnstarted: true, fiveHourMax: 80, weekMax: 85, model: "sonnet", effort: "medium" };

/**
 * Whether a task's own Claude Code model choice is well formed: an alias or id (letters, digits, `.`, `-`, `_`, `[1m]`),
 * optionally `@<effort>`, or `@<effort>` alone.
 *
 * @param m - The choice, e.g. `opus@high`.
 * @returns True when it can be passed to `claude --model` / `--effort`.
 */
export function isClaudeTaskModel(m: string): boolean {
  return /^(?:[A-Za-z][\w.-]{0,79}(?:\[1m\])?)?(?:@(?:low|medium|high|xhigh|max))?$/.test(m.trim()) && m.trim() !== "";
}

/**
 * The model and effort one Claude Code task runs with: the task's own model wins (`<model>@<effort>` like Codex's, or a
 * bare model), else the settings'.
 *
 * @param s - The Claude Code settings.
 * @param taskModel - The task's own model choice, if any.
 * @returns The model ("" = Claude Code's default) and effort ("" = Claude Code's own).
 */
export function claudeRunChoice(s: Pick<ClaudeSettings, "model" | "effort">, taskModel?: string): { model: string; effort: ClaudeEffort } {
  const own = taskModel?.trim() ?? "";
  const at = own.lastIndexOf("@");
  const tail = at >= 0 ? own.slice(at + 1) : "";
  const ownEffort = (CLAUDE_EFFORTS as readonly string[]).includes(tail) && tail ? (tail as ClaudeEffort) : undefined;
  const ownModel = ownEffort ? own.slice(0, at) : own;
  return { model: ownModel || s.model.trim(), effort: ownEffort ?? s.effort ?? "" };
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

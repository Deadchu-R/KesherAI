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
  /** The reasoning effort passed to `--effort` (empty: Claude Code's own; absent counts as the default, medium). */
  effort?: ClaudeEffort | "";
  /** The most turns one run may take (`--max-turns`; default 80). */
  maxTurns: number;
  /** The most tokens one run may use, cache reads included (0: no cap, the default). */
  maxTokens: number;
  /** Stop a run when the same check fails this many times with the same error (default 2; 0: off). */
  sameFailureStop: number;
  /**
   * Small tasks (docs-only, style-only or one file, see {@link pickClaudeModel}) run on {@link CLAUDE_SMALL_MODEL} at low
   * effort; the configured model is kept for multi-file work (default on; absent counts as on).
   */
  cheapSmall?: boolean;
}

/** The effort levels KesherAI offers for Claude Code runs. */
export const CLAUDE_EFFORTS = ["low", "medium", "high"] as const;
/** One of {@link CLAUDE_EFFORTS}. */
export type ClaudeEffort = (typeof CLAUDE_EFFORTS)[number];

/** The defaults (Roee, 2026-11-24; Sonnet at medium as the cheap default, 14.12). */
export const CLAUDE_DEFAULTS: ClaudeSettings = { enabled: true, askRun: true, pullUnstarted: true, fiveHourMax: 80, weekMax: 85, model: "sonnet", effort: "medium", maxTurns: 80, maxTokens: 0, sameFailureStop: 2, cheapSmall: true };

/** The small Claude model (an explicit cheap default, never the CLI's own) and its effort for small tasks. */
export const CLAUDE_SMALL_MODEL = "haiku";
/** The effort a small task runs at. */
export const CLAUDE_SMALL_EFFORT = "low";

/** The part of a task spec {@link pickClaudeModel} looks at. */
export interface ClaudeTaskShape {
  title: string;
  allowedPaths: readonly string[];
  maxFiles: number;
  /** The model set for the task; it runs as it is (see {@link isClaudeModelId}). */
  model?: string;
}

/** Whether Claude Code's `--model` takes this name (a `claude-*` id or one of its aliases). */
export const isClaudeModelId = (m: string): boolean => /^(claude-[\w.-]+|opus|sonnet|haiku)$/i.test(m);

/**
 * Which model and effort a Claude Code run gets. Small tasks: every allowed path is docs (under `docs/` or a `.md` /
 * `.txt` file), or one file at most (`maxFiles` 1 or a single allowed path), or style wording in the title with at most
 * two files. They get the small model at low effort; anything else gets the configured model and effort.
 *
 * @param t - The task's title, allowed paths and file limit.
 * @param s - The Claude settings (`cheapSmall` off: always the configured model).
 * @returns The model (empty: the CLI's default) and the effort to pass (absent: not passed); `small` says the rule fired.
 */
export function pickClaudeModel(t: ClaudeTaskShape, s: Pick<ClaudeSettings, "model" | "effort" | "cheapSmall">): { model: string; effort?: ClaudeEffort; small: boolean } {
  const big = { model: s.model, ...(s.effort ? { effort: s.effort } : {}), small: false };
  if (t.model && isClaudeModelId(t.model)) return { ...big, model: t.model };
  if (s.cheapSmall === false) return big;
  const paths = t.allowedPaths.map((p) => p.trim().replace(/\\/g, "/").replace(/^\.\//, "")).filter(Boolean);
  const docsOnly = paths.length > 0 && paths.every((p) => /^docs\//.test(p) || /\.(md|txt)$/i.test(p));
  const oneFile = t.maxFiles <= 1 || (paths.length === 1 && !/[*]|\/$/.test(paths[0]!) && /\.[\w]+$/.test(paths[0]!));
  const style = /\b(typo|wording|rename label|copy text|css|style|styling|עיצוב|ניסוח)\b/i.test(t.title) && t.maxFiles <= 2;
  if (!(docsOnly || oneFile || style)) return big;
  return { model: CLAUDE_SMALL_MODEL, effort: CLAUDE_SMALL_EFFORT, small: true };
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
  /** The measured quota cost per agent-hour (quota-cost.ts), or how far the measurement got. */
  cost?: import("./quota-cost.js").ClaudeCostMeasure;
  /** Why no Claude task starts now, and until when (absent: it can start). */
  blocked?: { why: string; until?: number };
  /** Tasks started today. */
  used: number;
  /** Tokens the day's Claude Code runs reported (absent: none reported). */
  tokensToday?: number;
  /** The cache reads of those runs (`tokensToday` leaves them out). */
  cacheReadToday?: number;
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

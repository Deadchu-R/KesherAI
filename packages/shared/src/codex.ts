/**
 * OpenAI Codex CLI as a task-inbox executor (docs/CODEX_TRIAL.md, Roee 14.12: a free month of ChatGPT Plus, which
 * includes Codex, to see whether Codex can join or replace Claude for KesherAI's work; decision before the plan renews
 * about 14.1.2027). The user's own `codex` program on the PC, signed in with ChatGPT (never an API key), run headless in
 * a worktree. Off by default. These are its settings and the state the pages show.
 *
 * Privacy: a consumer ChatGPT plan may train on what it is sent unless "Improve the model for everyone" is off, so
 * Codex gets only tasks a relay may get (`safeForRelay`) that are safe for a service that may train
 * (`safeForTrainingProvider`), never one marked sensitive or about security.
 *
 * @packageDocumentation
 */
import type { RelayReport } from "./task-inbox.js";

/** Settings > Task inbox > Codex (config `taskInbox.codex`). */
export interface CodexSettings {
  /** Codex may take tasks (default off: nothing runs until Roee turns it on after signing in). */
  enabled: boolean;
  /** Codex tasks started a day (the plan's 5-hour windows are the real ceiling; this keeps one day from eating them). */
  dailyCap: number;
  /** The model passed to `-m` (empty: Codex's own default). */
  model: string;
  /** Take large (L) tasks too (default off: small and medium only; a large one goes to Claude). */
  takeHeavy: boolean;
  /**
   * Take tasks from the other queues by itself while it has nothing of its own (Roee 14.12: like the other providers),
   * in the queue's category order, only those its rules allow (code, not security, not sensitive, safe for a service that
   * may train). Default on; it does nothing while Codex is off.
   */
  pull: boolean;
  /** Quick answers a day (`/v1/ask` with prefer "codex", low reasoning; 0 = none). Apart from the daily task limit. */
  askCap: number;
}

/** The defaults: off, 20 tasks a day, Codex's own model, no large tasks, takes from the queue once it is on, 300 quick answers a day. */
export const CODEX_DEFAULTS: CodexSettings = { enabled: false, dailyCap: 20, model: "", takeHeavy: false, pull: true, askCap: 300 };

/**
 * The settings as saved, cleaned (anything odd falls back to the default).
 *
 * @param x - What was saved (anything).
 * @returns The settings.
 */
export function codexSettingsOf(x: unknown): CodexSettings {
  const o = x && typeof x === "object" ? (x as Partial<Record<keyof CodexSettings, unknown>>) : {};
  const cap = typeof o.dailyCap === "number" && Number.isFinite(o.dailyCap) ? Math.max(0, Math.min(200, Math.round(o.dailyCap))) : CODEX_DEFAULTS.dailyCap;
  const model = typeof o.model === "string" && /^[\w.:/-]{0,80}$/.test(o.model.trim()) ? o.model.trim() : CODEX_DEFAULTS.model;
  const askCap = typeof o.askCap === "number" && Number.isFinite(o.askCap) ? Math.max(0, Math.min(2000, Math.round(o.askCap))) : CODEX_DEFAULTS.askCap;
  return { enabled: o.enabled === true, dailyCap: cap, model, takeHeavy: o.takeHeavy === true, pull: o.pull !== false, askCap };
}

/** What the inbox, Settings and the quotas page show about Codex on this PC. */
export interface CodexState {
  /** The `codex` program was found and answered `--version`. */
  installed: boolean;
  version?: string;
  /** `codex login status`: signed in (undefined: not known yet). */
  loggedIn?: boolean;
  /** How it is signed in: ChatGPT (allowed), an API key (refused), none, or a wording KesherAI does not know (refused). */
  account?: "chatgpt" | "api-key" | "none" | "unknown";
  /** Why no Codex task starts now, and until when (absent: it can start). */
  blocked?: { why: string; until?: number };
  /** Tasks started today (UTC). */
  used: number;
  /** Tokens the day's runs reported (absent: none). */
  tokensToday?: number;
  /** A usage limit Codex reported: no task starts before this (ms). */
  until?: number;
  /** When the install and login were last checked (ms). */
  checkedAt?: number;
  /** The trial report (per task, failures on Codex's side only), once it ran a task. */
  report?: RelayReport;
}

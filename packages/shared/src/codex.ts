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
import { NO_DAILY_LIMIT } from "./daily-limit.js";

/** Settings > Task inbox > Codex (config `taskInbox.codex`). */
export interface CodexSettings {
  /** Codex may take tasks (default off: nothing runs until Roee turns it on after signing in). */
  enabled: boolean;
  /** Codex tasks started a day (the plan's 5-hour windows are the real ceiling; this keeps one day from eating them). */
  dailyCap: number;
  /**
   * The model for code tasks, passed to `-m` (empty: Codex's own default, which may be its most expensive one). Default
   * Sol (Roee 14.12: all of one day's runs went to Astra, Codex's default, and used the 5-hour window in two hours).
   */
  model: string;
  /** Reasoning for code tasks (`model_reasoning_effort`; default medium). */
  effort: CodexEffort;
  /** The model for quick answers (empty: the code tasks' model). */
  askModel: string;
  /** Reasoning for quick answers (default low; an ask with `think` gets medium at least). */
  askEffort: CodexEffort;
  /** Take large (L) tasks too (default off: small and medium only; a large one goes to Claude). */
  takeHeavy: boolean;
  /**
   * Take tasks from the other queues by itself while it has nothing of its own (Roee 14.12: like the other providers),
   * in the queue's category order, only those its rules allow (code, not security, not sensitive, safe for a service that
   * may train). Default on; it does nothing while Codex is off.
   */
  pull: boolean;
  /** Code tasks that run at once, each in its own worktree (default 3; one at a time for an hour after "too many requests"). */
  parallel: number;
  /** Quick answers a day (`/v1/ask` with prefer "codex", low reasoning; 0 = none). Apart from the daily task limit. */
  askCap: number;
}

/** Codex's reasoning levels KesherAI offers (Codex has more; the higher ones cost far more of the plan). */
export const CODEX_EFFORTS = ["low", "medium", "high"] as const;
/** A reasoning level for Codex. */
export type CodexEffort = (typeof CODEX_EFFORTS)[number];

/** The models Settings offers (Codex's list on 14.12, cheapest family first; any other id may be typed). */
export const CODEX_MODELS: ReadonlyArray<{ id: string; he: string; en: string }> = [
  { id: "gpt-6.2-sol", he: "Sol 6.2 (ברירת מחדל, חסכוני)", en: "Sol 6.2 (default, economical)" },
  { id: "gpt-6-luna", he: "Luna 6 (הכי זול, למשימות קטנות)", en: "Luna 6 (cheapest, small tasks)" },
  { id: "gpt-6.1-terra", he: "Terra 6.1", en: "Terra 6.1" },
  { id: "gpt-6.3-astra", he: "Astra 6.3 (הכי חזק, אוכל מכסה מהר)", en: "Astra 6.3 (strongest, uses the plan fast)" },
];

/** The most Codex tasks at once the owner may choose (each one runs checks on this PC). */
export const CODEX_MAX_PARALLEL = 12;
/** The most Codex tasks a day the owner may set. */
export const CODEX_MAX_DAILY = 1000;

/** The defaults: off, 3 at once, 500 tasks a day (the plan's own limit should stop it first), Sol at medium for code and at low for quick answers, no large tasks, takes from the queue once it is on, 300 quick answers a day. */
export const CODEX_DEFAULTS: CodexSettings = { enabled: false, dailyCap: 500, parallel: 3, model: "gpt-6.2-sol", effort: "medium", askModel: "", askEffort: "low", takeHeavy: false, pull: true, askCap: 300 };

/** Whether a text is a Codex model id (letters, digits, dots, dashes; e.g. gpt-6.2-sol). */
export function isCodexModel(x: string): boolean {
  return /^[a-z][\w.:-]{1,60}$/i.test(x);
}

/**
 * A task's model field split into the two choices the task page shows (the parts codexRunChoice reads).
 *
 * @param pick - The task's model field.
 * @returns The model and effort the task chose itself; "" = it leaves that one to the settings.
 */
export function codexPickParts(pick: string | undefined): { model: string; effort: CodexEffort | "" } {
  const m = /^([^@]*)(?:@(low|medium|high))?$/.exec((pick ?? "").trim());
  return { model: m?.[1] && isCodexModel(m[1]) ? m[1] : "", effort: (m?.[2] as CodexEffort | undefined) ?? "" };
}

/**
 * The task's model field for a model and effort chosen on the task page.
 *
 * @param model - A Codex model id, or "" for the settings' model.
 * @param effort - A reasoning level, or "" for the settings' level.
 * @returns `<model>`, `<model>@<effort>`, `@<effort>` or "" (both from the settings).
 */
export function codexPickText(model: string, effort: CodexEffort | ""): string {
  return effort ? `${model}@${effort}` : model;
}

/**
 * A task's own Codex choice (the task's model field): `<model>`, `<model>@<effort>` or `@<effort>`; the settings fill
 * what it leaves out. Anything else (another provider's model name) is ignored.
 *
 * @param pick - The task's model field.
 * @param s - The Codex settings.
 * @returns The model ("" = Codex's default) and effort for the run.
 */
export function codexRunChoice(pick: string | undefined, s: Pick<CodexSettings, "model" | "effort">): { model: string; effort: CodexEffort } {
  const m = /^([^@]*)(?:@(low|medium|high))?$/.exec((pick ?? "").trim());
  const model = m?.[1] && isCodexModel(m[1]) && !m[1].includes("/") ? m[1] : s.model;
  return { model, effort: (m?.[2] as CodexEffort | undefined) ?? s.effort };
}

/**
 * The settings as saved, cleaned (anything odd falls back to the default).
 *
 * @param x - What was saved (anything).
 * @returns The settings.
 */
export function codexSettingsOf(x: unknown): CodexSettings {
  const o = x && typeof x === "object" ? (x as Partial<Record<keyof CodexSettings, unknown>>) : {};
  const cap = typeof o.dailyCap === "number" && Number.isFinite(o.dailyCap) ? (o.dailyCap === NO_DAILY_LIMIT ? NO_DAILY_LIMIT : Math.max(0, Math.min(CODEX_MAX_DAILY, Math.round(o.dailyCap)))) : CODEX_DEFAULTS.dailyCap;
  const model = typeof o.model === "string" && /^[\w.:/-]{0,80}$/.test(o.model.trim()) ? o.model.trim() : CODEX_DEFAULTS.model;
  const askCap = typeof o.askCap === "number" && Number.isFinite(o.askCap) ? (o.askCap === NO_DAILY_LIMIT ? NO_DAILY_LIMIT : Math.max(0, Math.min(2000, Math.round(o.askCap)))) : CODEX_DEFAULTS.askCap;
  const effortOf = (v: unknown, d: CodexEffort): CodexEffort => ((CODEX_EFFORTS as readonly unknown[]).includes(v) ? (v as CodexEffort) : d);
  const askModel = typeof o.askModel === "string" && /^[\w.:/-]{0,80}$/.test(o.askModel.trim()) ? o.askModel.trim() : CODEX_DEFAULTS.askModel;
  const parallel = typeof o.parallel === "number" && Number.isFinite(o.parallel) ? Math.max(1, Math.min(CODEX_MAX_PARALLEL, Math.round(o.parallel))) : CODEX_DEFAULTS.parallel;
  return { parallel, enabled: o.enabled === true, dailyCap: cap, model, effort: effortOf(o.effort, CODEX_DEFAULTS.effort), askModel, askEffort: effortOf(o.askEffort, CODEX_DEFAULTS.askEffort), takeHeavy: o.takeHeavy === true, pull: o.pull !== false, askCap };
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

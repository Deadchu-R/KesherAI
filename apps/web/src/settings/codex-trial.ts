import type { CodexState } from "@kesher/shared";

/** What the Codex card shows at its top: one state and, when it is held back, why (the server's English reason). */
export type CodexHead = "not-installed" | "signed-out" | "api-key" | "unknown-login" | "off" | "limit" | "cap" | "ready" | "running";

/**
 * The Codex card's headline (Settings › Task inbox › Codex): the first thing that keeps Codex from running, else ready.
 *
 * @param st - Codex's state from the inbox (absent: this KesherAI has no Codex support).
 * @param enabled - The setting is on.
 * @param cap - The daily cap.
 * @param now - The clock (ms).
 * @returns The headline's kind (undefined when there is no Codex support).
 */
export function codexHead(st: CodexState | undefined, enabled: boolean, cap: number, now: number): CodexHead | undefined {
  if (!st) return undefined;
  if (!st.installed) return "not-installed";
  if (st.loggedIn === false || st.account === "none") return "signed-out";
  if (st.account === "api-key") return "api-key";
  if (st.account === "unknown") return "unknown-login";
  if (!enabled) return "off";
  if (st.until && st.until > now) return "limit";
  if (st.used >= cap) return "cap";
  return st.blocked ? "running" : "ready";
}

/** The trial's per-task numbers (failures on Codex's side only), for the small card. */
export interface CodexTrialNumbers {
  tasks: number;
  done: number;
  /** Failed by the model, its server, or its limit (Codex's side). */
  theirs: number;
  /** Stopped by KesherAI or you, or a sign-in problem: not counted. */
  stopped: number;
  /** done ÷ (done + Codex's failures), when any task ended either way. */
  pct?: number;
}

/**
 * The trial's numbers for today and since the start, per task (Roee's rule, 14.12: only failures on Codex's side count).
 *
 * @param st - Codex's state.
 * @returns Today's and the whole report's numbers (absent: no run yet).
 */
export function codexTrialNumbers(st: CodexState | undefined): { today?: CodexTrialNumbers; all?: CodexTrialNumbers } {
  const r = st?.report;
  if (!r) return {};
  const of = (b: { tasks: number; done: number; failed: number; server?: number; limited: number; stopped: number; handedOff?: number }, pct: number | undefined): CodexTrialNumbers => ({ tasks: b.tasks, done: b.done, theirs: b.failed + (b.server ?? 0) + b.limited, stopped: b.stopped, ...(pct !== undefined ? { pct } : {}) });
  return {
    ...(r.today?.byTask.tasks ? { today: of(r.today.byTask, r.today.successPct) } : {}),
    ...(r.byTask?.tasks ? { all: of(r.byTask, r.taskSuccessPctAll) } : {}),
  };
}

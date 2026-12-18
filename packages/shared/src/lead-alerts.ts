/**
 * Automatic alerts from the task inbox to Claude through the lead channel (lead-inbox.ts, Roee 4.12): when failures
 * repeat, ONE short summary goes to the channel instead of a message per failure. Pure logic, no clock and no I/O of its
 * own (the caller passes `now`), so the PC, the tests and the settings page all use the same rules.
 *
 * Two triggers per failure kind (`provider` limits and errors, `ours` = KesherAI's own guards such as the privacy scan,
 * `model` = the model wrote nothing or went wrong): X failures inside the window, or the same provider failing X runs
 * in a row. Each kind (and each streak) speaks at most once per window. Stops by the user are never counted.
 */
import type { FailureSide } from "./task-failure.js";

/** The settings (Settings > Task inbox > "Alerts to Claude"). */
export interface LeadAlertSettings {
  /** Off by default: the channel is only read while Claude is in a session or a scheduled task checks it. */
  on: boolean;
  /** How many failures make an alert (X). */
  count: number;
  /** The window, in minutes. */
  windowMin: number;
}

/** The defaults: off, 3 failures, 60 minutes. */
export const LEAD_ALERT_DEFAULTS: LeadAlertSettings = { on: false, count: 3, windowMin: 60 };

/** The allowed ranges, for the route and the page. */
export const LEAD_ALERT_LIMITS = { count: { min: 2, max: 20 }, windowMin: { min: 5, max: 1440 } } as const;

/** Settings with defaults filled in and numbers kept inside their ranges. */
export function leadAlertSettings(raw?: Partial<LeadAlertSettings>): LeadAlertSettings {
  const clamp = (v: unknown, d: number, r: { min: number; max: number }): number => (typeof v === "number" && Number.isFinite(v) ? Math.min(r.max, Math.max(r.min, Math.round(v))) : d);
  return { on: raw?.on === true, count: clamp(raw?.count, LEAD_ALERT_DEFAULTS.count, LEAD_ALERT_LIMITS.count), windowMin: clamp(raw?.windowMin, LEAD_ALERT_DEFAULTS.windowMin, LEAD_ALERT_LIMITS.windowMin) };
}

/** What kind of failure an alert is about. */
export type AlertKind = "provider" | "ours" | "model" | "other";

/** The kind of a failure side (`user` is never alerted, so it has none). */
export function alertKindOf(side: FailureSide | undefined): AlertKind | undefined {
  if (side === "user") return undefined;
  return side === "provider" || side === "ours" || side === "model" ? side : "other";
}

/** The words of each kind in an alert (English: Claude reads them). */
const KIND_WORDS: Record<AlertKind, string> = {
  provider: "provider-side limits or errors (quota, rate limit, outage, key)",
  ours: "KesherAI's own guards (privacy guard, path or command rules)",
  model: "the model produced no output or failed its own checks",
  other: "no recognised cause",
};

/** One failed run. */
export interface FailureEvent {
  at: number;
  taskId: string;
  /** The executor that ran it (`runBy`). */
  provider: string;
  side?: FailureSide;
  /** The failure code (task-failure.ts), when known. */
  code?: string;
  /** The last failure reason (short). */
  reason: string;
}

/** A message for the channel. */
export interface AlertMessage {
  /** The channel kind (`failure-summary`). */
  kind: "failure-summary";
  text: string;
}

const KEEP_MS = 24 * 3_600_000;
const MAX_EVENTS = 200;

/** Keeps the recent failures and says when an alert is due. */
export class FailureWatch {
  private events: FailureEvent[] = [];
  /** Per provider: failures in a row (a success clears it). */
  private streak = new Map<string, FailureEvent[]>();
  /** When each kind (`kind:x`) and each streak (`streak:provider`) last spoke. */
  private spoke = new Map<string, number>();

  /** A run failed. Stops by the user are ignored. */
  fail(e: FailureEvent): void {
    if (alertKindOf(e.side) === undefined) return;
    this.events.push(e);
    if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS);
    this.streak.set(e.provider, [...(this.streak.get(e.provider) ?? []), e].slice(-50));
  }

  /** A run of this provider succeeded: its streak starts over. */
  ok(provider: string): void {
    this.streak.delete(provider);
  }

  /**
   * The alerts due now (and marks them as sent). Call it after each failure.
   *
   * @param now - The clock (ms).
   * @param s - The settings (`on` is the caller's check).
   */
  due(now: number, s: LeadAlertSettings): AlertMessage[] {
    const win = s.windowMin * 60_000;
    this.events = this.events.filter((e) => now - e.at <= KEEP_MS);
    const out: AlertMessage[] = [];
    const covered = new Set<string>();
    for (const kind of ["provider", "ours", "model", "other"] as const) {
      const key = `kind:${kind}`;
      const last = this.spoke.get(key) ?? -Infinity;
      if (now - last < win) continue;
      const hits = this.events.filter((e) => alertKindOf(e.side) === kind && now - e.at <= win && e.at > last);
      if (hits.length < s.count) continue;
      this.spoke.set(key, now);
      for (const h of hits) {
        covered.add(h.provider);
        this.streak.delete(h.provider);
        this.spoke.set(`streak:${h.provider}`, now);
      }
      out.push({ kind: "failure-summary", text: summary(`${hits.length} failures in ${s.windowMin} min`, kind, hits) });
    }
    for (const [provider, run] of this.streak) {
      const key = `streak:${provider}`;
      if (run.length < s.count || covered.has(provider) || now - (this.spoke.get(key) ?? -Infinity) < win) continue;
      this.spoke.set(key, now);
      this.streak.delete(provider);
      out.push({ kind: "failure-summary", text: summary(`${provider} failed ${run.length} runs in a row`, alertKindOf(run[run.length - 1]!.side)!, run) });
    }
    return out;
  }
}

/** The one-paragraph summary: what happened, the kind, the task ids, the providers and the last reason. */
function summary(head: string, kind: AlertKind, hits: readonly FailureEvent[]): string {
  const ids = [...new Set(hits.map((h) => h.taskId))];
  const providers = [...new Set(hits.map((h) => h.provider))];
  const codes = [...new Set(hits.map((h) => h.code).filter(Boolean))];
  const last = hits[hits.length - 1]!;
  return `${head}: ${KIND_WORDS[kind]}. Tasks: ${ids.slice(0, 5).join(", ")}${ids.length > 5 ? ` (+${ids.length - 5})` : ""}. Providers: ${providers.join(", ")}${codes.length ? `. Codes: ${codes.slice(0, 4).join(", ")}` : ""}. Last: ${last.reason}`;
}

/** A GitHub run that failed on `main` or `release` (a release build or the security check). */
export interface FailedRun {
  id: number;
  name: string;
  /** The branch it ran on (`main` when absent). */
  branch?: string;
  /** The conclusion (`failure`, `timed_out`, `cancelled`, ...). */
  conclusion: string;
}

/**
 * The alerts for failed GitHub runs not told before (a release build or a security check on `main` or `release`).
 *
 * @param runs - The latest completed runs, newest first.
 * @param told - The run ids already told (updated here).
 * @returns The messages, at most one per run, in the same channel kind.
 */
export function failedRunAlerts(runs: readonly FailedRun[], told: Set<number>): AlertMessage[] {
  const out: AlertMessage[] = [];
  for (const r of runs) {
    if (told.has(r.id) || !["failure", "timed_out", "startup_failure"].includes(r.conclusion)) continue;
    told.add(r.id);
    out.push({ kind: "failure-summary", text: `GitHub run failed on ${(r.branch ?? "main").replace(/[^\w./-]/g, "").slice(0, 40)}: "${r.name.replace(/[^\w .:/()-]/g, "").slice(0, 60)}" (${r.conclusion}, run ${r.id}). A release build or the security check needs a look.` });
  }
  return out;
}

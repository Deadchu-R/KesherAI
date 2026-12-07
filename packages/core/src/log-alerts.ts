import { redactLeaks } from "@kesher/shared";
import type { LogPattern } from "./log-patterns.js";

/**
 * Logs l-02 (opt-in): a phone note when KesherAI's own log shows an error pattern it never showed before.
 *
 * Off by default (Logs page › "Tell my phone about new errors"). While on, the log reader checks KesherAI's main log
 * every {@link LOG_ALERT_EVERY_MS}; each error pattern is told at most once (its id is remembered), the first check
 * only remembers what is already there, patterns the user marked "known" or "ignore" are never told, and one check
 * sends at most one note (several new ones are counted in it). The note carries only the pattern's masked template
 * (paths, addresses, strings and numbers already replaced by log-patterns.ts `maskMessage`), passed through the leak
 * guard as well, since a note may go out through ntfy.
 */

/** How often KesherAI's main log is checked while the alert is on. */
export const LOG_ALERT_EVERY_MS = 10 * 60_000;

/** The most pattern ids remembered as already told. */
export const LOG_ALERT_KEEP = 500;

/** The saved state of the alert (in the log reader's `logs/log-reader.json`). */
export interface LogAlertState {
  on: boolean;
  /** Error pattern ids already told (or already there when the alert was turned on). Missing: no check yet. */
  told?: string[];
}

/**
 * Which error patterns are new since the last check, and what to remember now.
 *
 * @param patterns - The log's error patterns, labels applied (log-reader `patterns`).
 * @param told - The ids remembered at the last check; undefined on the first check (nothing is new then).
 * @returns The new patterns (most lines first) and the ids to keep.
 */
export function freshErrorPatterns(patterns: readonly LogPattern[], told: readonly string[] | undefined): { fresh: LogPattern[]; told: string[] } {
  const errors = patterns.filter((p) => p.level === "error");
  const known = new Set(told ?? []);
  const fresh = told === undefined ? [] : errors.filter((p) => !known.has(p.id) && p.label !== "known" && p.label !== "ignore").sort((a, b) => b.count - a.count);
  const keep = [...new Set([...(told ?? []), ...errors.map((p) => p.id)])].slice(-LOG_ALERT_KEEP);
  return { fresh, told: keep };
}

/**
 * The phone note for new error patterns.
 *
 * @param fresh - The new patterns (at least one), most lines first.
 * @param lang - The phone's language.
 * @returns Title, body and where a tap opens (the Logs page).
 */
export function logAlertNote(fresh: readonly LogPattern[], lang: "he" | "en"): { title: string; body: string; path: string } {
  const top = fresh[0];
  const line = redactLeaks(top ? top.template : "").text.slice(0, 160);
  const more = fresh.length - 1;
  const he = lang === "he";
  const title = he ? (fresh.length > 1 ? `${fresh.length} שגיאות חדשות ביומן של KesherAI` : "שגיאה חדשה ביומן של KesherAI") : fresh.length > 1 ? `${fresh.length} new errors in KesherAI's log` : "New error in KesherAI's log";
  const body = more > 0 ? `${line}\n${he ? `ועוד ${more}` : `and ${more} more`}` : line;
  return { title, body, path: "#/logs?source=kesher-main" };
}

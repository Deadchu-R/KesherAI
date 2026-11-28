import type { RelayReport } from "@kesher/shared";

/** Whether GhostCLI is answering right now, from the trial report (Roee, 25.11: is "unlimited" real?). */
export type TrialVerdict =
  /** It answered lately; `minutesAgo` since the last answer (a check or a finished run). */
  | { kind: "working"; minutesAgo: number }
  /** The last availability check got no answer; `at` is when (ms). */
  | { kind: "down"; at: number }
  /** It answered, but the newest run ended with "too many requests"; `at` is when (ms). */
  | { kind: "limited"; at: number }
  /** Nothing to judge from yet. */
  | { kind: "unknown" };

/**
 * Judges the relay from its report: the newest signal wins. An answer is a successful availability check or a run that
 * finished (done or partial); a failed check or a run that ended in "too many requests" after the last answer means it
 * is not answering. The report's `recent` is newest first.
 *
 * @param r - The relay's trial report.
 * @param now - The current time (ms).
 * @returns The verdict the card's headline shows.
 */
export function trialVerdict(r: RelayReport, now: number): TrialVerdict {
  const answered = r.recent.find((x) => x.status === "done" || x.status === "partial")?.at ?? 0;
  const okCheck = r.health?.ok ? r.health.at : 0;
  const lastAnswer = Math.max(answered, okCheck);
  if (r.health && !r.health.ok && r.health.at > lastAnswer) return { kind: "down", at: r.health.at };
  const newest = r.recent[0];
  if (newest && newest.at > lastAnswer && (newest.status === "rate-limited" || newest.status === "failed")) {
    return newest.status === "rate-limited" ? { kind: "limited", at: newest.at } : { kind: "down", at: newest.at };
  }
  if (!lastAnswer) return { kind: "unknown" };
  return { kind: "working", minutesAgo: Math.max(0, Math.floor((now - lastAnswer) / 60_000)) };
}

/**
 * Whether the report has anything to show (the card stays hidden before the first check or run).
 *
 * @param r - The relay's trial report, when the server sent one.
 * @returns True when there is at least one run, one check or a last check.
 */
export function hasTrialData(r: RelayReport | undefined): r is RelayReport {
  return !!r && (r.runs > 0 || r.probes > 0 || !!r.health);
}

/**
 * The part of a duration the headline shows: minutes under an hour, hours under a day, else days.
 *
 * @param minutes - Whole minutes, 0 or more.
 * @returns The unit and the count.
 */
export function agoParts(minutes: number): { unit: "now" | "min" | "hour" | "day"; n: number } {
  if (minutes < 1) return { unit: "now", n: 0 };
  if (minutes < 60) return { unit: "min", n: minutes };
  if (minutes < 1440) return { unit: "hour", n: Math.floor(minutes / 60) };
  return { unit: "day", n: Math.floor(minutes / 1440) };
}

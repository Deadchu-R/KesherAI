import { HOUR_MIN_TRIES, type RelayHourBand, type RelayReport } from "@kesher/shared";

/** One translator for the text the card shows: the panel's own `L(he, en)`. */
export type TrialText = (he: string, en: string) => string;

/** The colour of a band without any try: everything else runs from red to green (white text stays readable on all). */
const HOUR_GREY = "hsl(0 0% 32%)";

/** Tries the row of 8 hour bands needs in all before it is shown (Roee, 29.11). */
export const HOUR_BANDS_MIN_TRIES = 10;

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
 * The hours one band covers, as its label: "00–03" for band 0 up to "21–24" for band 7 (always an en dash, so it
 * reads the same in every language).
 *
 * @param band - The band's index, 0 to 7.
 */
export function hourBandLabel(band: number): string {
  const start = (band % 8) * 3;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(start)}–${pad(start + 3)}`;
}

/**
 * A band's cell: its colour from the success share and the count under it. The share is runs ok / runs when the band
 * has runs, else probes answered / probes; red at 0, green at 1, grey when the band has no try at all. The count is
 * "7/9" from whichever of runs and probes it came from, and "" when there is nothing to count.
 *
 * @param b - The band's counts.
 * @returns The cell for the card's row of 8 bands.
 */
export function hourBandCell(b: RelayHourBand): { label: string; color: string; count: string } {
  const label = hourBandLabel(b.band);
  const fromRuns = b.runs > 0;
  const ok = fromRuns ? b.ok : b.probesOk;
  const all = fromRuns ? b.runs : b.probes;
  if (!all) return { label, color: HOUR_GREY, count: "" };
  const share = Math.max(0, Math.min(1, ok / all));
  return { label, color: `hsl(${Math.round(share * 120)} 70% 45%)`, count: `${ok}/${all}` };
}

/** One of the bands the best/worst line names: its index, its hours and its count. */
export interface HourBandPick {
  /** The band's index, 0 to 7. */
  band: number;
  /** Its success count, e.g. "7/9". */
  count: string;
}

/**
 * The best and the worst band of those with at least {@link HOUR_MIN_TRIES} tries (runs when the band has runs, else
 * probes), sorted by success share: more tries wins a tie, then the lower band. A band with too few tries is left out.
 *
 * @param bands - The report's 8 bands.
 * @returns The two bands to name, or null when fewer than two bands have enough tries.
 */
export function hourBandBestWorst(bands: readonly RelayHourBand[]): { best: HourBandPick; worst: HourBandPick } | null {
  const ranked = bands
    .filter((b) => (b.runs > 0 ? b.runs : b.probes) >= HOUR_MIN_TRIES)
    .map((b) => {
      const all = b.runs > 0 ? b.runs : b.probes;
      const ok = b.runs > 0 ? b.ok : b.probesOk;
      return { band: b.band, count: `${ok}/${all}`, share: ok / all, all };
    })
    .sort((a, z) => z.share - a.share || z.all - a.all || a.band - z.band);
  if (ranked.length < 2) return null;
  const pick = (r: (typeof ranked)[number]): HourBandPick => ({ band: r.band, count: r.count });
  return { best: pick(ranked[0]!), worst: pick(ranked[ranked.length - 1]!) };
}

/**
 * Whether the row of 8 hour bands is shown: it needs at least {@link HOUR_BANDS_MIN_TRIES} tries in all (runs and
 * probes together), so a handful of attempts never fills the card.
 *
 * @param bands - The report's 8 bands.
 */
export function showHourBands(bands: readonly RelayHourBand[]): boolean {
  return bands.reduce((n, b) => n + b.runs + b.probes, 0) >= HOUR_BANDS_MIN_TRIES;
}

/** One piece of the line under the row: plain text, or an hour range the card wraps in a `<bdi>`. */
export type HourBandLinePart = { text: string; band?: undefined } | { text?: undefined; band: number; label: string };

/**
 * The line under the row: the best and the worst band with enough tries, split so the card can wrap each hour range
 * in a `<bdi>` and mark the line `dir="auto"`.
 *
 * @param bands - The report's 8 bands.
 * @param L - The panel's `L(he, en)`.
 * @returns The pieces of the line, empty when there are not two bands with enough tries.
 */
export function hourBandLineParts(bands: readonly RelayHourBand[], L: TrialText): HourBandLinePart[] {
  const p = hourBandBestWorst(bands);
  if (!p) return [];
  const parts = (best: string, worst: string): HourBandLinePart[] => [
    { text: best },
    { band: p.best.band, label: hourBandLabel(p.best.band) },
    { text: ` (${p.best.count})${worst}` },
    { band: p.worst.band, label: hourBandLabel(p.worst.band) },
    { text: ` (${p.worst.count})` },
  ];
  return parts(L("הכי טוב: ", "Best: "), L(" · הכי חלש: ", " · Worst: "));
}

/**
 * The line under the row as one string (the same pieces as {@link hourBandLineParts}, without the `<bdi>`s).
 *
 * @param bands - The report's 8 bands.
 * @param L - The panel's `L(he, en)`.
 * @returns The line, or "" when there are not two bands with enough tries.
 */
export function hourBandLine(bands: readonly RelayHourBand[], L: TrialText): string {
  return hourBandLineParts(bands, L)
    .map((p) => p.text ?? p.label)
    .join("");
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

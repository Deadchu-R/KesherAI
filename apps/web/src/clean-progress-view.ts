/** The words and numbers of the cleaning progress (CleanProgress.tsx): what `GET /api/pc-health/clean-progress` answers. */
import { size } from "./disk-ui";

/** Which cleaning a run is. */
export type CleanKind = "caches" | "disk" | "auto" | "worktrees";
/** Why something was left where it is. */
export type CleanKept = "in-use" | "too-new" | "link" | "program-open" | "refused" | "failed";

/** One place of a run. */
export interface CleanPlaceView {
  id: string;
  he: string;
  en: string;
  state: "waiting" | "now" | "done" | "skipped";
  freed: number;
  moved: number;
  files: number;
  kept: Partial<Record<CleanKept, number>>;
  error?: string;
}

/** A run (the core's clean-progress.ts). */
export interface CleanRunView {
  id: number;
  kind: CleanKind;
  startedAt: number;
  endedAt?: number;
  total?: number;
  count?: number;
  freed: number;
  moved: number;
  files: number;
  places: CleanPlaceView[];
  now?: string;
  live: boolean;
  error?: string;
}

/** An ended run stays on the page this long. */
export const CLEAN_SHOWN_MS = 3_600_000;

const TITLES: Record<CleanKind, [string, string]> = {
  caches: ["ניקוי קאש וקבצים זמניים", "Cleaning caches and temporary files"],
  disk: ["ניקוי הדיסק", "Cleaning the disk"],
  auto: ["ניקוי אוטומטי", "Automatic cleaning"],
  worktrees: ["ניקוי תיקיות של משימות", "Cleaning task folders"],
};

const KEPT: Record<CleanKept, [string, string]> = {
  "in-use": ["בשימוש", "in use"],
  "too-new": ["חדשים מדי", "too new"],
  link: ["קיצורי דרך (קישורים)", "links"],
  "program-open": ["התוכנה פתוחה", "the program is open"],
  refused: ["מוגן, לא נמחק", "protected, not removed"],
  failed: ["לא הצליח", "failed"],
};

const pick = (p: [string, string], he: boolean) => p[he ? 0 : 1];
/** A size kept left to right inside a Hebrew line. */
const iso = (bytes: number) => `\u2066${size(bytes)}\u2069`;

/** The run's name. */
export function cleanTitle(r: CleanRunView, he: boolean): string {
  return pick(TITLES[r.kind], he);
}

/**
 * How far a running cleaning got, 0–99; undefined when there is nothing measured to compare with (no made-up percent).
 */
export function cleanPercent(r: CleanRunView): number | undefined {
  if (!r.live) return undefined;
  const of = r.total ? (r.freed + r.moved) / r.total : r.count ? r.files / r.count : undefined;
  return of === undefined ? undefined : Math.max(0, Math.min(99, Math.floor(of * 100)));
}

/** The amounts line: freed (of the total), moved to quarantine and how many went. */
export function cleanAmounts(r: CleanRunView, he: boolean): string {
  const ended = r.endedAt !== undefined;
  if (r.kind === "worktrees") {
    const of = !ended && r.count ? (he ? ` מתוך ${r.count}` : ` of ${r.count}`) : "";
    return he ? `הוסרו ${r.files}${of} תיקיות` : `${r.files}${of} folders removed`;
  }
  if (!r.live && !ended) return he ? "מנקה… הכמות תופיע בסוף" : "Cleaning… the amount shows at the end";
  const of = !ended && r.total ? (he ? ` מתוך כ־${iso(r.total)}` : ` of about ${size(r.total)}`) : "";
  const parts = [r.freed || !r.moved ? (he ? `פונו ${r.freed ? iso(r.freed) : "\u20660 MB\u2069"}${of}` : `${r.freed ? size(r.freed) : "0 MB"}${of} freed`) : ""];
  if (r.moved) parts.push(he ? `${iso(r.moved)} הועברו להסגר ל-7 ימים` : `${size(r.moved)} moved to quarantine for 7 days`);
  if (r.files) parts.push(r.kind === "caches" ? (he ? `${r.files.toLocaleString()} קבצים` : `${r.files.toLocaleString()} files`) : he ? `${r.files.toLocaleString()} פריטים` : `${r.files.toLocaleString()} items`);
  return parts.filter(Boolean).join(" · ");
}

/** One place's result: what was freed there and what was left, and why. */
export function cleanPlaceLine(p: CleanPlaceView, kind: CleanKind, he: boolean): string {
  const parts: string[] = [];
  if (kind === "worktrees") parts.push(he ? `הוסרו ${p.files}` : `${p.files} removed`);
  else if (p.freed) parts.push(he ? `פונו ${iso(p.freed)}` : `${size(p.freed)} freed`);
  if (p.moved) parts.push(he ? `${iso(p.moved)} להסגר` : `${size(p.moved)} to quarantine`);
  const kept = (Object.keys(KEPT) as CleanKept[]).filter((k) => p.kept[k]);
  for (const k of kept) parts.push(k === "program-open" || k === "refused" ? pick(KEPT[k], he) : he ? `${p.kept[k]} לא נמחקו: ${pick(KEPT[k], he)}` : `${p.kept[k]} left: ${pick(KEPT[k], he)}`);
  if (!parts.length) parts.push(p.state === "skipped" ? (he ? "לא בוצע" : "not done") : he ? "לא היה מה לנקות" : "nothing to clean");
  return parts.join(" · ");
}

/**
 * The runs a page shows: its kinds, running or ended within the last hour.
 *
 * @param runs - What the route answered.
 * @param kinds - The page's kinds.
 * @param now - The computer's time (the phone's clock may differ).
 */
export function shownRuns(runs: CleanRunView[], kinds: readonly CleanKind[], now: number): CleanRunView[] {
  return runs.filter((r) => kinds.includes(r.kind) && (r.endedAt === undefined || now - r.endedAt < CLEAN_SHOWN_MS));
}

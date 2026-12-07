/**
 * What the Tasks page and Settings show of the task dispatcher (WORK_LIST D5; boards DispatcherTasksDesktop,
 * DispatcherSettings, DispatcherPaused in tools/design/scenarios/dispatcher.json). Pure helpers only (no React, no
 * network), so they are tested on their own in dispatch-view.test.ts.
 *
 * The server sends the scorer's reasons in Hebrew and English (`DispatchText`), but the reasons a hard rule leaves an
 * executor out (quota-failover.ts `failoverBlock`) and the decision log's reason are English only: {@link exclusionText}
 * turns the known ones into Hebrew, and anything else is shown as it came (inside `dir="ltr"`).
 */
import { EXECUTOR_NAMES, type DispatchExcluded, type DispatchLogRow, type DispatchText, type InboxBusy, type InboxExecutor, type TaskChatAction } from "@kesher/shared";

/** An executor the dispatcher can name (never `auto`). */
type Ex = Exclude<InboxExecutor, "auto">;

/** The dispatcher's preview of one task (GET /api/task-inbox/tasks/:id `dispatch`, routes/task-inbox.ts). */
export interface DispatchPreview {
  /** The task class the scorer used (research, review, test, docs, fix, code). */
  cls: string;
  /** The top pick, when there is one. */
  top?: Ex;
  /** Its score (UCB1 value, 0 and up). */
  score?: number;
  /** Its model, when the scorer chose one. */
  model?: string;
  /** Why the top pick, in Hebrew and English. */
  reason?: DispatchText;
  /** How many executors were scored. */
  picks: number;
  /** The executors a hard rule left out, with why (English). */
  excluded: DispatchExcluded[];
}

/** One row of the "why?" popover. */
export interface WhyRow {
  executor: Ex;
  /** The executor's display name. */
  name: string;
  /** The score line ("0.91 · picked") or why it was left out. */
  note: string;
  /** Whether the note is in English only (the page sets `dir="ltr"` on it). */
  ltr: boolean;
  /** `picked`: the top pick; `out`: left out by a hard rule. */
  kind: "picked" | "out";
}

/** Hebrew for the English reasons quota-failover.ts and dispatch-score.ts give (`<to>` is the executor's id). */
const EXCLUSION_HE: ReadonlyArray<[RegExp, (m: RegExpMatchArray) => string]> = [
  [/^Claude is never picked automatically$/, () => "לא נבחר אוטומטית"],
  [/^(\S+) does not take (\S+) tasks$/, (m) => (m[2] === "research" ? "לא לוקח משימות מחקר" : "לא לוקח משימות קוד")],
  [/^(\S+) is not set up$/, () => "לא מוגדר"],
  [/^(\S+) would cost extra money$/, () => "יעלה כסף נוסף"],
  [/^a security-sensitive task goes only to Antigravity$/, () => "משימת אבטחה הולכת רק ל-Antigravity"],
  [/^not safe for a relay$/, () => "לא בטוח לשירות ריליי"],
  [/^not safe for a service that may train$/, () => "לא בטוח לשירות שעשוי לאמן"],
  [/^the local model takes only small low-risk tasks$/, () => "המודל המקומי לוקח רק משימות קטנות ובטוחות"],
  [/^L tasks stay off OpenCode Go$/, () => "משימות L לא הולכות ל-OpenCode Go"],
  [/^(\S+) has no quota now$/, () => "אין מכסה עכשיו"],
];

/**
 * The words for why an executor was left out, in the page's language.
 *
 * @param why - The English reason from the server.
 * @param he - Whether the page is in Hebrew.
 * @returns The text, and whether it stayed English (an unknown reason in Hebrew).
 */
export function exclusionText(why: string, he: boolean): { text: string; ltr: boolean } {
  if (!he) return { text: why, ltr: false };
  for (const [re, say] of EXCLUSION_HE) {
    const m = why.match(re);
    if (m) return { text: say(m), ltr: false };
  }
  return { text: why, ltr: true };
}

/**
 * The executor's display name ("the local model" in words, the others by their product name).
 *
 * @param ex - The executor.
 * @param he - Whether the page is in Hebrew.
 * @returns The name.
 */
export function executorName(ex: Ex, he: boolean): string {
  if (ex === "local") return he ? "מודל מקומי" : "Local model";
  if (ex === "opus") return he ? "סוכן Opus" : "Opus agent";
  return EXECUTOR_NAMES[ex] ?? ex;
}

/**
 * A score as the page shows it (two decimals; a missing one is "–").
 *
 * @param n - The score.
 * @returns The text.
 */
export function scoreText(n: number | undefined): string {
  return typeof n === "number" && Number.isFinite(n) ? n.toFixed(2) : "–";
}

/**
 * The "why?" popover's rows: the top pick first, then every executor a hard rule left out (each once).
 *
 * @param d - The task's dispatch preview.
 * @param he - Whether the page is in Hebrew.
 * @returns The rows (empty when the scorer has nothing to say).
 */
export function whyRows(d: DispatchPreview, he: boolean): WhyRow[] {
  const rows: WhyRow[] = [];
  if (d.top) rows.push({ executor: d.top, name: executorName(d.top, he), note: `${scoreText(d.score)} · ${he ? "נבחר" : "picked"}`, ltr: false, kind: "picked" });
  const seen = new Set<Ex>(d.top ? [d.top] : []);
  for (const x of d.excluded) {
    if (seen.has(x.executor)) continue;
    seen.add(x.executor);
    const w = exclusionText(x.why, he);
    rows.push({ executor: x.executor, name: executorName(x.executor, he), note: w.text, ltr: w.ltr, kind: "out" });
  }
  return rows;
}

/**
 * The one line under a waiting row: its place in the order and why.
 *
 * @param order - The row's `order` (GET /api/task-inbox).
 * @param he - Whether the page is in Hebrew.
 * @returns The line, or undefined while the dispatcher is off (no order).
 */
export function orderLine(order: { rank: number; reason: DispatchText } | undefined, he: boolean): string | undefined {
  if (!order) return undefined;
  // An older PC (or the relay) may send no reason, or one string for both languages.
  const r = order.reason as DispatchText | string | undefined;
  const reason = (typeof r === "string" ? r : (he ? r?.he : r?.en) ?? "").trim();
  return reason || undefined;
}

/**
 * The games that pause the dispatcher now (from the busy state's `game: a, b` reason, inbox-busy.ts).
 *
 * @param busy - GET /api/task-inbox `busy`.
 * @returns The game names; empty when no game is running.
 */
export function pausingGames(busy: InboxBusy | undefined): string[] {
  const line = busy?.reasons.find((r) => r.startsWith("game:"));
  if (!line) return [];
  return line.slice("game:".length).split(",").map((g) => g.trim()).filter(Boolean);
}

/**
 * One decision-log row as the Settings card shows it.
 *
 * @param r - The row (GET /api/task-inbox/dispatch/log).
 * @param he - Whether the page is in Hebrew.
 * @returns Its executor name and the reason line (in Hebrew the English reason is kept, `ltr`, unless `reasonHe` is there).
 */
export function logLine(r: DispatchLogRow, he: boolean): { name: string; what: string; reason: string; ltr: boolean } {
  const what = r.what === "assign" ? (he ? "נשלחה ל" : "went to") : (he ? "הסדר שונה, רצה על" : "order changed, runs on");
  // The small model (D3) may also write the reason in Hebrew; otherwise it stays English.
  if (he && r.reasonHe) return { name: executorName(r.executor, he), what, reason: r.reasonHe, ltr: false };
  return { name: executorName(r.executor, he), what, reason: r.reason, ltr: he };
}

/**
 * One proposed change of the dispatcher chat in words (the proposal card; hub-task-chat.ts `TaskChatAction`).
 *
 * @param a - The action.
 * @param he - Whether the page is in Hebrew.
 * @returns The line (task titles are the user's own text: the page wraps the line in `dir="auto"`).
 */
export function actionText(a: TaskChatAction, he: boolean): string {
  const who = (x: string): string => (x === "auto" ? (he ? "אוטומטי" : "automatic") : x in EXECUTOR_NAMES || x === "local" || x === "opus" ? executorName(x as Ex, he) : x);
  switch (a.op) {
    case "add":
      return (he ? `משימה חדשה: "${a.title}" ← ${who(a.executor)}` : `New task: "${a.title}" → ${who(a.executor)}`) + [a.category ? ` · ${he ? "קטגוריה" : "category"} ${a.category}` : "", a.size ? ` · ${a.size}` : "", a.acceptance ? ` · ${he ? "קבלה" : "accept"}: ${a.acceptance.slice(0, 60)}` : ""].join("");
    case "split":
      return he ? `לפצל את "${a.title}" ל-${a.parts.length} חלקים ← ${who(a.executor)}` : `Split "${a.title}" into ${a.parts.length} parts → ${who(a.executor)}`;
    case "assign":
      return he ? `"${a.title}" ← ${who(a.to)}` : `"${a.title}" → ${who(a.to)}`;
    case "category":
      return he ? `קטגוריה ${a.category}: "${a.title}"` : `Category ${a.category}: "${a.title}"`;
    case "priority":
      return a.priority === "high"
        ? (he ? `לראש הרשימה: "${a.title}"` : `To the top: "${a.title}"`)
        : a.priority === "low" ? (he ? `לסוף הרשימה: "${a.title}"` : `To the bottom: "${a.title}"`) : (he ? `חזרה לסדר רגיל: "${a.title}"` : `Back to normal order: "${a.title}"`);
    case "queue":
      return he ? `להוסיף לתור: "${a.title}"` : `Add to the queue: "${a.title}"`;
    case "unqueue":
      return he ? `להוציא מהתור: "${a.title}"` : `Take out of the queue: "${a.title}"`;
    case "skip":
      return he ? `לדלג על: "${a.title}"` : `Skip: "${a.title}"`;
    case "run":
      return he ? `להריץ עכשיו: "${a.title}"` : `Run now: "${a.title}"`;
    case "stop":
      return he ? `לעצור (העבודה עד עכשיו נשמרת): "${a.title}"` : `Stop (the work so far is kept): "${a.title}"`;
    case "research":
      return he ? `מחקר חדש בתור של Gemini: "${a.title}"` : `New research prompt in the Gemini queue: "${a.title}"`;
    case "companion":
      return he ? `Companion: ${({ open: "לפתוח", update: "לעדכן", repair: "לתקן", restart: "להפעיל מחדש", stop: "לסגור" })[a.command]} את KesherAI` : `Companion: ${a.command} KesherAI`;
  }
}

/**
 * Puts the waiting rows the dispatcher ranked in its order, each in one of the places the ranked rows already had, so
 * running, asking and ended rows stay where the list put them.
 *
 * @param rows - The rows as listed.
 * @returns A new array: the ranked rows sorted by rank in the ranked slots; the others unchanged.
 */
export function rankSlots<T extends { order?: { rank: number } }>(rows: readonly T[]): T[] {
  const out = [...rows];
  const slots: number[] = [];
  rows.forEach((r, i) => {
    if (r.order) slots.push(i);
  });
  const ranked = slots.map((i) => rows[i]!).sort((a, b) => a.order!.rank - b.order!.rank);
  slots.forEach((slot, k) => {
    out[slot] = ranked[k]!;
  });
  return out;
}

/**
 * The page logic of "Copy many for Gemini" (Tasks › Designs, Research, Deep Research, Gemini code, the chat card, the
 * phone; server: packages/core gemini-batch.ts): which rows a quick button ticks, the one selection shared by every tab, and
 * the words of the copy buttons. Pure, so it is tested without the page.
 */
import { autoBatchKeys, fitSlots, GEMINI_BATCH, selectBatchRows, type BatchKind, type GeminiBatchLimits, type GeminiBatchRow, type BatchScope } from "@kesher/shared";

/** The quick buttons that tick many rows at once. */
export type QuickPick = { scope: Exclude<BatchScope, "category"> } | { scope: "category"; category: string };

/**
 * The keys a quick button ticks among the rows of the shown kinds (held rows are never ticked).
 *
 * @param rows - The list.
 * @param pick - The button.
 * @param kinds - The kinds shown (empty: every kind).
 */
export function quickPickKeys(rows: readonly GeminiBatchRow[], pick: QuickPick, kinds: readonly BatchKind[] = []): string[] {
  return selectBatchRows(rows, { ...(pick.scope === "category" ? { scope: "category" as const, category: pick.category } : { scope: pick.scope }), ...(kinds.length ? { kinds } : {}) }).map((r) => r.key);
}

/**
 * Ticked keys that still exist in the list, in the list's order (an item that was done meanwhile drops out).
 *
 * @param rows - The list.
 * @param ticked - The ticked keys.
 */
export function liveTicked(rows: readonly GeminiBatchRow[], ticked: readonly string[]): string[] {
  const t = new Set(ticked);
  return rows.filter((r) => t.has(r.key) && !r.held).map((r) => r.key);
}

/**
 * What a "Select all"-style button may tick: the wanted keys cut to the free slots at Gemini (items already in progress cost
 * none), and how many were left out so the page can say so.
 *
 * @param keys - The keys the button would tick.
 * @param rows - The list.
 * @param max - The owner's in-flight limit.
 */
export function ticksWithinLimit(keys: readonly string[], rows: readonly GeminiBatchRow[], max: number): { keys: string[]; over: number; free: number } {
  const r = fitSlots(keys, rows, max);
  return { keys: r.fit, over: r.over, free: r.free };
}

/**
 * The slots line: "3 of 10 slots used".
 *
 * @param used - Items in progress at Gemini.
 * @param max - The limit.
 * @param he - True for Hebrew.
 */
export function slotsLabel(used: number, max: number, he: boolean): string {
  return he ? `${used} מתוך ${max} מקומות תפוסים` : `${used} of ${max} slots used`;
}

/**
 * The rows the kind filter shows.
 *
 * @param rows - The list.
 * @param kinds - The kinds shown (empty: every kind).
 */
export function shownRows(rows: readonly GeminiBatchRow[], kinds: readonly BatchKind[]): GeminiBatchRow[] {
  return kinds.length ? rows.filter((r) => kinds.includes(r.kind)) : [...rows];
}

/**
 * The list right after a copy, before the PC answers: the copied items move to "in progress at Gemini" (with the time) and
 * count as used slots, the waiting counts per kind and per category drop. The PC's own list replaces it when it arrives.
 *
 * @param list - The list shown (rows, kinds, categories, used).
 * @param keys - The keys of the copied items.
 * @param at - When they were sent (ISO time).
 */
export function markRowsSent<T extends { rows: GeminiBatchRow[]; used: number; kinds: Partial<Record<BatchKind, number>>; categories: Array<{ id: string; count: number }> }>(list: T, keys: readonly string[], at: string): T {
  const set = new Set(keys);
  const moved = list.rows.filter((r) => set.has(r.key) && r.state === "waiting");
  if (!moved.length) return list;
  const kinds = { ...list.kinds };
  const cats = new Map(list.categories.map((c) => [c.id, c.count] as const));
  for (const r of moved) {
    kinds[r.kind] = Math.max(0, (kinds[r.kind] ?? 0) - 1);
    cats.set(r.category, Math.max(0, (cats.get(r.category) ?? 0) - 1));
  }
  const rest = list.rows.filter((r) => !moved.includes(r));
  return {
    ...list,
    // Waiting rows first, then those in progress (the PC's own order), the new ones at the top of that section.
    rows: [...rest.filter((r) => r.state === "waiting"), ...moved.map((r) => ({ ...r, state: "sent" as const, sentAt: at, claim: "unconfirmed" as const })), ...rest.filter((r) => r.state !== "waiting")],
    kinds,
    categories: list.categories.map((c) => ({ ...c, count: cats.get(c.id) ?? 0 })).filter((c) => c.count > 0),
    used: list.used + moved.length,
  };
}

/**
 * One copy's button text: "Copy many for Gemini" for a single copy, "Copy 1 of 3" for a split one.
 *
 * @param index - The copy's place (1-based).
 * @param total - How many copies.
 * @param count - The items in this copy.
 * @param he - True for Hebrew.
 */
export function copyButtonLabel(index: number, total: number, count: number, he: boolean): string {
  if (total <= 1) return he ? `העתק הכול ל-Gemini (${count})` : `Copy many for Gemini (${count})`;
  return he ? `העתקה ${index} מתוך ${total} (${count})` : `Copy ${index} of ${total} (${count})`;
}

/**
 * One copy's plain label with the items it holds, counted over the whole selection: "Copy 1 of 3: items 1-10".
 *
 * @param copies - Every copy of the build, in order (only their `ids` and `total` are read).
 * @param index - The copy's place (1-based).
 * @param he - True for Hebrew.
 */
export function copyRangeLabel(copies: ReadonlyArray<{ ids: readonly string[]; total: number }>, index: number, he: boolean): string {
  const start = copies.slice(0, index - 1).reduce((n, c) => n + c.ids.length, 0) + 1;
  const end = start + (copies[index - 1]?.ids.length ?? 1) - 1;
  const total = copies[0]?.total ?? copies.length;
  const items = start === end ? (he ? `פריט ${start}` : `item ${start}`) : he ? `פריטים ${start}-${end}` : `items ${start}-${end}`;
  return he ? `העתקה ${index} מתוך ${total}: ${items}` : `Copy ${index} of ${total}: ${items}`;
}

/**
 * The button that copies the next part of a split batch: "2 more copies".
 *
 * @param left - The copies not copied yet.
 * @param he - True for Hebrew.
 */
export function moreCopiesLabel(left: number, he: boolean): string {
  if (left === 1) return he ? "עוד העתקה אחת" : "1 more copy";
  return he ? `עוד ${left} העתקות` : `${left} more copies`;
}

/**
 * The note shown when the owner's "Most per copy" is below the default (6.12: a saved low value split ten designs into
 * several copies without a word); empty when it is not.
 *
 * @param perCopy - The owner's setting.
 * @param selected - How many items are ticked.
 * @param he - True for Hebrew.
 */
export function lowPerCopyNote(perCopy: number, selected: number, he: boolean): string {
  if (perCopy >= GEMINI_BATCH.maxItems) return "";
  const copies = selected > perCopy ? Math.ceil(selected / perCopy) : 0;
  const split = copies ? (he ? ` ${selected} שנבחרו יתחלקו ל-${copies} העתקות.` : ` The ${selected} picked go in ${copies} copies.`) : "";
  return he ? `"מקסימום בהעתקה אחת" מוגדר ל-${perCopy}.${split}` : `"Most per copy" is set to ${perCopy}.${split}`;
}

/**
 * The next copy to put on the clipboard: the first one not copied yet.
 *
 * @param copies - The copies of the build.
 * @param done - The indexes already copied.
 */
export function nextCopy<C extends { index: number }>(copies: readonly C[], done: readonly number[]): C | undefined {
  return copies.find((c) => !done.includes(c.index));
}

/** What "Copy next for Gemini" takes now: the keys in priority order, and why nothing is taken (if so). */
export interface NextPick {
  /** The keys to copy, in priority order (empty when nothing may be taken). */
  keys: string[];
  /** Why the button is disabled: no free slot at Gemini, or nothing waiting. */
  blocked?: "full" | "none";
  /** The free slots at Gemini and the items in progress. */
  free: number;
  used: number;
}

/**
 * The next research prompts for Gemini (the "Copy next" button of Tasks › Research and Deep Research): only this tab's
 * kind, only waiting rows that are not held back, ordered by the category order of docs/WORK_LIST.md (a row whose category is
 * not one of them goes after all of them) and then by its KesherAI#n ascending; at most `perCopy` and never more than the
 * free slots of the in-flight limit.
 *
 * @param rows - The list of GET /api/gemini-batch.
 * @param kind - "research" or "deep" (the two are never mixed; a prompt moved by the deep override already has its new kind).
 * @param limits - The owner's limits (`maxInFlight`, `perCopy`).
 * @param order - The owner's saved ↑ / ↓ order (GET /api/gemini-batch `order`): those keys go first, in it.
 */
export function pickNextForGemini(rows: readonly GeminiBatchRow[], kind: "research" | "deep", limits: Pick<GeminiBatchLimits, "maxInFlight" | "perCopy">, order: readonly string[] = []): NextPick {
  // The same automatic pick as the "Copy for Gemini" card (shared gemini-batch-auto.ts), for this tab's kind only.
  return autoBatchKeys(rows, limits, { kinds: [kind], order });
}

/**
 * The line shown after a copy: "Copied 4: #15 #16 #17 #18, 6 in flight".
 *
 * @param ids - The ids (KesherAI#n numbers) that were copied.
 * @param inFlight - How many are in progress at Gemini now.
 * @param he - True for Hebrew.
 */
export function copiedNextLine(ids: readonly string[], inFlight: number, he: boolean): string {
  const list = ids.map((i) => `#${i}`).join(" ");
  return he ? `הועתקו ${ids.length}: ${list}, ${inFlight} בתהליך` : `Copied ${ids.length}: ${list}, ${inFlight} in flight`;
}

/**
 * Why "Copy next" is disabled.
 *
 * @param p - The pick.
 * @param max - The in-flight limit.
 * @param he - True for Hebrew.
 */
export function nextBlockedReason(p: NextPick, max: number, he: boolean): string {
  if (p.blocked === "full") return he ? `מגבלת התהליכים ב-Gemini מלאה (${p.used} מתוך ${max})` : `In-flight limit reached (${p.used} of ${max})`;
  return he ? "אין מה להעתיק: כל הבקשות כבר נשלחו" : "Nothing waiting to copy";
}

// ---- the one selection every tab shares (module state: moving between tabs keeps the ticks) ----

let ticked: string[] = [];
const listeners = new Set<() => void>();

/** @returns The ticked keys. */
export function getTicked(): readonly string[] {
  return ticked;
}

/**
 * Replaces the shared selection.
 *
 * @param next - The new ticked keys.
 */
export function setTicked(next: readonly string[]): void {
  ticked = [...new Set(next)];
  for (const l of listeners) l();
}

/**
 * Subscribes to the shared selection (for `useSyncExternalStore`).
 *
 * @param l - Called after every change.
 * @returns The unsubscribe function.
 */
export function subscribeTicked(l: () => void): () => void {
  listeners.add(l);
  return () => void listeners.delete(l);
}

/**
 * The label of "Copy next for Gemini" while a split batch still has copies to copy (7.12: only copy 1 was ever copied,
 * the rest were dropped). The next press copies the next part of the same build instead of building again.
 *
 * @param rest - The copies not copied yet, in order.
 * @param he - True for Hebrew.
 * @returns The label, or "" when nothing is left.
 */
export function nextPartLabel(rest: ReadonlyArray<{ index: number; total: number }>, he: boolean): string {
  const c = rest[0];
  if (!c) return "";
  return he ? `העתק את החלק הבא (${c.index} מתוך ${c.total})` : `Copy the next part (${c.index} of ${c.total})`;
}

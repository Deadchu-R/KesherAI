/**
 * The research card's "Move to deep research" / "Move to regular research" button (Tasks › Research and Deep Research,
 * also inside the chat panel). Pure, so it is tested without the page.
 */

/** The fields of a prompt that decide whether and how it can change mode. */
export interface DeepToggleItem {
  kind: "research" | "plan";
  status: string;
  deep?: boolean;
}

/**
 * Whether a card shows the move button: a research prompt that was not sent to Gemini yet (the server refuses the rest).
 *
 * @param p - The prompt.
 */
export function canMoveDeep(p: DeepToggleItem): boolean {
  return p.kind === "research" && p.status === "not-sent";
}

/**
 * The button's text: the move target, not the current mode.
 *
 * @param p - The prompt.
 * @param he - true for Hebrew.
 */
export function moveDeepLabel(p: Pick<DeepToggleItem, "deep">, he: boolean): string {
  return p.deep ? (he ? "העבר למחקר רגיל" : "Move to regular research") : he ? "העבר למחקר מעמיק" : "Move to deep research";
}

/**
 * The route and body that move a prompt to the other mode.
 *
 * @param id - The prompt's id.
 * @param p - The prompt (its current mode).
 */
export function moveDeepRequest(id: number, p: Pick<DeepToggleItem, "deep">): { path: string; body: { deep: boolean } } {
  return { path: `/api/gemini-reader/prompts/${id}/deep`, body: { deep: !p.deep } };
}

/** How long the "Moved … · Undo" line stays (board ResearchMoveMode). */
export const MOVE_UNDO_MS = 8000;

/**
 * Why a research card's move button is greyed out, in words (board ResearchMoveMode), or undefined when it can move.
 * A plan prompt has no mode and shows no button at all (see `canMoveDeep`); this is only for research prompts.
 *
 * @param p - The prompt.
 * @param he - true for Hebrew.
 */
export function moveDeepBlocked(p: DeepToggleItem, he: boolean): string | undefined {
  if (p.kind !== "research" || p.status === "not-sent") return undefined;
  if (p.status === "done") return he ? "המחקר הסתיים, אין מה להעביר" : "This research is done, nothing to move";
  return he ? "כבר נשלח ל-Gemini. החזירו אותו להמתנה קודם" : "Already sent to Gemini, return it to waiting first";
}

/**
 * The confirmation after a move, by where the prompt went.
 *
 * @param toDeep - true when it moved to Deep Research.
 * @param he - true for Hebrew.
 */
export function movedText(toDeep: boolean, he: boolean): string {
  return toDeep ? (he ? "הועבר למחקר מעמיק" : "Moved to Deep Research") : he ? "הועבר למחקר רגיל" : "Moved to regular research";
}

/** A local move of one or more prompts to a mode, kept so one tap undoes it (no chat message is sent). */
export interface MoveRecord {
  ids: number[];
  title: string;
  toDeep: boolean;
  at: number;
}

/**
 * Builds the record of a move of one prompt or a group.
 *
 * @param items - The moved prompts (id and title).
 * @param toDeep - true when they moved to Deep Research.
 * @param at - The time of the move (ms).
 */
export function makeMoveRecord(items: { id: number; title: string }[], toDeep: boolean, at: number): MoveRecord | undefined {
  if (items.length === 0) return undefined;
  return { ids: items.map((i) => i.id), title: items[0]?.title ?? "", toDeep, at };
}

/**
 * The requests that put a move back: one per prompt, to the opposite mode.
 *
 * @param m - The move to undo.
 */
export function undoMoveRequests(m: Pick<MoveRecord, "ids" | "toDeep">): { path: string; body: { deep: boolean } }[] {
  return m.ids.map((id) => ({ path: `/api/gemini-reader/prompts/${id}/deep`, body: { deep: !m.toDeep } }));
}

/**
 * The confirmation line of a move: the title for one prompt, a count for a group.
 *
 * @param m - The move.
 * @param he - true for Hebrew.
 */
export function moveRecordText(m: Pick<MoveRecord, "ids" | "title" | "toDeep">, he: boolean): string {
  const what = m.ids.length > 1 ? (he ? `${m.ids.length} פריטים` : `${m.ids.length} items`) : m.title;
  return `${what} · ${movedText(m.toDeep, he)}`;
}

/**
 * The mode chip on a research card, so the mode is clear on either tab.
 *
 * @param deep - The prompt's mode.
 * @param he - true for Hebrew.
 */
export function modeChip(deep: boolean | undefined, he: boolean): string {
  return deep ? (he ? "🔭 מעמיק" : "🔭 Deep") : he ? "📄 רגיל" : "📄 Regular";
}

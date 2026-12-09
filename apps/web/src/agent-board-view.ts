/**
 * What the "all agents" strip shows, without React or network (tested on its own): which status chips are on by
 * default, which rows a chip choice keeps, and the board's empty state. The words and the statuses themselves come
 * from the shared agent-board.ts, so the strip, the chat card, the phone and the connector agree.
 */
import type { AgentBoard, AgentRow, AgentState } from "@kesher/shared";

/** The chips in the order they show: the person's attention first. */
export const BOARD_CHIPS: readonly AgentState[] = ["needs-you", "working", "queued", "failed", "done"];

/**
 * The chips that are on when the strip opens: everything that is not over (done and skipped stay folded away), so a
 * long history never pushes the live agents down.
 */
export const DEFAULT_CHIPS: readonly AgentState[] = ["needs-you", "working", "queued", "failed"];

/**
 * The rows a choice of chips keeps, in the board's order (needs-you first). A skipped task shows with `done`.
 *
 * @param b - The board.
 * @param chips - The chosen states.
 * @param max - Most rows to show (the rest are counted in the chips).
 */
export function rowsFor(b: AgentBoard, chips: readonly string[], max: number): AgentRow[] {
  const keep = (r: AgentRow) => chips.includes(r.state === "idle" ? "done" : r.state);
  return b.rows.filter(keep).slice(0, Math.max(0, max));
}

/**
 * Whether the strip has anything to say: an agent works, waits for the person, fails, or two tasks collide. A board of
 * only finished or queued-and-calm tasks stays out of the Tasks page's way.
 *
 * @param b - The board.
 */
export function boardWorthShowing(b: AgentBoard): boolean {
  return b.counts.working + b.counts["needs-you"] + b.counts.failed > 0 || b.overlaps.length > 0;
}

/**
 * The count of one chip (a skipped task counts under `done`).
 *
 * @param b - The board.
 * @param s - The chip's state.
 */
export function chipCount(b: AgentBoard, s: AgentState): number {
  return s === "done" ? b.counts.done + b.counts.idle : b.counts[s];
}

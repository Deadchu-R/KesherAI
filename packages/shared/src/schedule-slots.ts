/**
 * Per-account schedule cap and staggered slots (research 2026-12-02: a Google AI Pro family plan allows 10 active
 * scheduled actions per account, and heavy runs share a 5-hour usage window). Pure: the caller keeps the list.
 */

/** The most active schedules one account may hold. */
export const MAX_SCHEDULES_PER_ACCOUNT = 10;

/** The length of one usage window, in hours. */
export const WINDOW_HOURS = 5;

/** One active schedule: which account owns it, when it first runs (ms) and whether it is heavy. */
export interface SlotSchedule {
  account: string;
  startMs: number;
  heavy?: boolean;
}

const HOUR = 3_600_000;
const WINDOW_MS = WINDOW_HOURS * HOUR;

/** @returns How many active schedules `account` holds. */
export function activeCount(list: readonly SlotSchedule[], account: string): number {
  return list.filter((s) => s.account === account).length;
}

/** @returns Whether `account` may add another schedule (fewer than {@link MAX_SCHEDULES_PER_ACCOUNT}). */
export function canAddSchedule(list: readonly SlotSchedule[], account: string): boolean {
  return activeCount(list, account) < MAX_SCHEDULES_PER_ACCOUNT;
}

/**
 * The start time for a new schedule. A light one starts at `want`. A heavy one is moved to the start of the first
 * 5-hour window, at or after `want`, that holds no other heavy schedule of the account (windows are aligned to the
 * clock, so heavy runs spread one per window).
 *
 * @param list - The schedules so far.
 * @param account - The account.
 * @param want - The wanted start (ms).
 * @param heavy - Whether the run is heavy.
 * @returns The start (ms), or undefined when the account is at the cap.
 */
export function nextSlot(list: readonly SlotSchedule[], account: string, want: number, heavy: boolean): number | undefined {
  if (!canAddSchedule(list, account)) return undefined;
  if (!heavy) return want;
  const taken = new Set(list.filter((s) => s.account === account && s.heavy).map((s) => Math.floor(s.startMs / WINDOW_MS)));
  const first = Math.floor(want / WINDOW_MS);
  let w = first;
  while (taken.has(w)) w++;
  return w === first ? want : w * WINDOW_MS;
}

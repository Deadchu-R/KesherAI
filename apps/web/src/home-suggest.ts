/**
 * The pure half of the Home's one yes/no suggestion (PersonalHome): which block the user opens at this time of day on
 * several days, kept on this device only. Nothing moves until the user says yes.
 */

/** Per block and part of day: the days (`YYYY-MM-DD`) it was used on. */
export type Uses = Record<string, Partial<Record<PartOfDay, string[]>>>;
export type PartOfDay = "morning" | "day" | "evening";

/** How many days in a row of habit ask the question, and how long a day is remembered. */
export const HABIT_DAYS = 3;
const KEEP_DAYS = 7;

/** @returns The part of the day `now` is in. */
export function partOfDay(now: number): PartOfDay {
  const h = new Date(now).getHours();
  return h >= 5 && h < 12 ? "morning" : h >= 12 && h < 18 ? "day" : "evening";
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** @returns The uses with one more: today counts once for the block in this part of the day. */
export function recordUse(uses: Uses, id: string, now: number): Uses {
  const part = partOfDay(now);
  const oldest = day(now - KEEP_DAYS * 86_400_000);
  const days = [...(uses[id]?.[part] ?? []).filter((d) => d > oldest && d !== day(now)), day(now)];
  return { ...uses, [id]: { ...uses[id], [part]: days } };
}

/**
 * @param uses - What was used.
 * @param shown - The blocks on the screen, top to bottom.
 * @param dismissed - The blocks the user said "no" to.
 * @returns The block to offer to move to the top, or none.
 */
export function suggestion(uses: Uses, shown: readonly string[], dismissed: readonly string[], now: number): string | undefined {
  const part = partOfDay(now);
  const oldest = day(now - KEEP_DAYS * 86_400_000);
  const days = (id: string) => (uses[id]?.[part] ?? []).filter((d) => d > oldest).length;
  return shown.slice(1).filter((id) => !dismissed.includes(id) && days(id) >= HABIT_DAYS).sort((a, b) => days(b) - days(a))[0];
}

const USES = "kesher-home-uses";
const NO = "kesher-home-suggest-no";

function read<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? "null") as T | null) ?? fallback;
  } catch {
    return fallback;
  }
}
function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private mode: nothing is remembered.
  }
}

export const loadUses = (): Uses => read<Uses>(USES, {});
export const used = (id: string): void => write(USES, recordUse(loadUses(), id, Date.now()));
export const loadDismissed = (): string[] => read<string[]>(NO, []);
export const dismiss = (id: string): void => write(NO, [...loadDismissed(), id]);

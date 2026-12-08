/**
 * The words of the weekly schedule (WeeklyScheduleEditor): day names and the "next change" summary line, in Hebrew
 * and English. No React here, so it is tested on its own; the schedule maths is in `@kesher/shared` (schedule.ts).
 */
import { nextScheduleChange, normalizeSchedule, type WeekDay } from "@kesher/shared";

/** Which language the words are in. */
export type Lang = "he" | "en";

const DAY_FULL: Record<Lang, readonly string[]> = {
  he: ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"],
  en: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
};
const DAY_CHIP: Record<Lang, readonly string[]> = {
  he: ["א׳", "ב׳", "ג׳", "ד׳", "ה׳", "ו׳", "ש׳"],
  en: ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"],
};

/** The full name of a day (for the chip's accessible label). */
export const dayName = (d: WeekDay, lang: Lang): string => DAY_FULL[lang][d]!;
/** The short chip text of a day (one or two characters, so seven fit in a 390 px row). */
export const dayChip = (d: WeekDay, lang: Lang): string => DAY_CHIP[lang][d]!;

/** `HH:MM` of a date (local). */
const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

/**
 * The summary line under the schedule: what is on now and when it changes.
 * "Active now until 08:00", "Starts tomorrow at 23:00", "Active always", "Off: no hour limit".
 *
 * @param schedule - The stored schedule (either shape; undefined = off).
 * @param now - The clock.
 * @param lang - The words' language.
 */
export function scheduleSummary(schedule: unknown, now: Date, lang: Lang): string {
  const s = normalizeSchedule(schedule);
  const he = lang === "he";
  if (!s?.enabled) return he ? "כבוי: ללא הגבלת שעות" : "Off: no hour limit";
  const c = nextScheduleChange(s, now);
  if (!c) return s.rows.some((r) => r.enabled) ? (he ? "פעיל תמיד" : "Always active") : (he ? "אף פעם לא פעיל" : "Never active");
  const t = hhmm(c.at);
  const day = c.daysAhead >= 2 ? dayName(c.at.getDay() as WeekDay, lang) : "";
  if (c.active) {
    // The schedule is off now and turns on at `t`.
    if (he) return c.daysAhead === 0 ? `יופעל היום ב-${t}` : c.daysAhead === 1 ? `יופעל מחר ב-${t}` : `יופעל ביום ${day} ב-${t}`;
    return c.daysAhead === 0 ? `Starts today at ${t}` : c.daysAhead === 1 ? `Starts tomorrow at ${t}` : `Starts ${day} at ${t}`;
  }
  if (he) return c.daysAhead === 0 ? `עכשיו פעיל עד ${t}` : c.daysAhead === 1 ? `עכשיו פעיל עד מחר ב-${t}` : `עכשיו פעיל עד יום ${day} ב-${t}`;
  return c.daysAhead === 0 ? `Active now until ${t}` : c.daysAhead === 1 ? `Active now until tomorrow ${t}` : `Active now until ${day} ${t}`;
}

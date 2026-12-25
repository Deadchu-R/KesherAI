/**
 * The words of the weekly schedule (WeeklyScheduleEditor): day names and the "next change" summary line, in Hebrew
 * and English. No React here, so it is tested on its own; the schedule maths is in `@kesher/shared` (schedule.ts).
 */
import { isScheduleUse, nextScheduleChange, normalizeSchedule, type ScheduleUse, type WeekDay } from "@kesher/shared";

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

/** What "active" means for each use of the schedule: the words of the summary line and the editor's labels. */
interface UseWords {
  /** "Active now until 08:00" / "Starts today at 23:00" (he, en). */
  until: [string, string];
  startsFrom: [string, string];
  /** The line when the master switch is off. */
  off: [string, string];
  /** The editor's master switch label. */
  master: [string, string];
  /** The one-line explanation above the editor. */
  hint: [string, string];
}

/** Words per use. `autonomous` keeps the first wording; the others say what the hours do. */
export const USE_WORDS: Record<ScheduleUse, UseWords> = {
  autonomous: {
    until: ["עכשיו פעיל עד", "Active now until"],
    startsFrom: ["יופעל", "Starts"],
    off: ["כבוי: ללא הגבלת שעות", "Off: no hour limit"],
    master: ["רק בשעות האלה", "Only in these hours"],
    hint: ["השעות הן למודלים שרצים על המחשב הזה: לבדם הם מתחילים רק בשעות שבלוז, לפי שעון המחשב. מבצעים בענן מתחילים בכל שעה; PR, מיזוג ושחרור עצמי עדיין לפי השעות. משימה שאתה מריץ ידנית תמיד מותרת.", "The hours are for models that run on this computer: by themselves they start only in the scheduled hours, by the PC's clock. Cloud executors start at any hour; PRs, merges and self-release still follow the hours. A task you run by hand is always allowed."],
  },
  updates: {
    until: ["התקנה אוטומטית מותרת עד", "Automatic install allowed until"],
    startsFrom: ["ההתקנה האוטומטית תותר", "Automatic install allowed"],
    off: ["כבוי: מתקין בכל רגע פנוי", "Off: installs at any free moment"],
    master: ["להתקין עדכון לבד רק בשעות האלה", "Install updates by themselves only in these hours"],
    hint: ["עדכון שמחכה מותקן לבד רק בשעות האלה, ורק כשהמחשב פנוי. ״עצור הכול ועדכן עכשיו״ עובד בכל שעה, ומשחק לא משנה דבר.", "A waiting update installs by itself only in these hours, and only when the computer is free. “Stop everything and update now” works at any hour, and a game changes nothing."],
  },
  unload: {
    until: ["פריקה מהירה של מודלים עד", "Fast model unloading until"],
    startsFrom: ["הפריקה המהירה תתחיל", "Fast unloading starts"],
    off: ["כבוי: מודלים יורדים אחרי הזמן הרגיל", "Off: models unload after their usual time"],
    master: ["לפרוק מודלים מהר בשעות האלה", "Unload models fast in these hours"],
    hint: ["בשעות האלה מודל שלא בשימוש יורד מהזיכרון אחרי דקה, גם מודל שהוגדר להישאר טעון. זה אף פעם לא טוען מודל: מודלים נשארים סגורים עד שמשהו צריך אותם.", "In these hours a model that is not in use unloads after one minute, even one set to stay loaded. This never loads a model: models stay closed until something needs them."],
  },
  quiet: {
    until: ["שקט עכשיו עד", "Quiet now until"],
    startsFrom: ["השקט יתחיל", "Quiet starts"],
    off: ["כבוי: כל ההתראות מגיעות", "Off: every notification reaches you"],
    master: ["שקט בשעות האלה", "Quiet in these hours"],
    hint: ["בשעות האלה הטלפון והשעון שקטים, חוץ ממה שמחכה לך (אישורים והתראות חשובות). ההתראות נשארות ברשימה במחשב.", "In these hours the phone and watch stay quiet except for what waits for you (approvals and important alerts). Notifications stay in the list on the computer."],
  },
};

/**
 * The summary line under the schedule: what is on now and when it changes.
 * "Active now until 08:00", "Starts tomorrow at 23:00", "Active always", "Off: no hour limit".
 *
 * @param schedule - The stored schedule (either shape; undefined = off).
 * @param now - The clock.
 * @param lang - The words' language.
 * @param use - Which schedule (the words differ; default the autonomous hours).
 */
export function scheduleSummary(schedule: unknown, now: Date, lang: Lang, use: ScheduleUse = "autonomous"): string {
  const s = normalizeSchedule(schedule);
  const he = lang === "he";
  const w = USE_WORDS[use];
  const [until, startsFrom] = [w.until[he ? 0 : 1], w.startsFrom[he ? 0 : 1]];
  if (!s?.enabled) return w.off[he ? 0 : 1];
  const c = nextScheduleChange(s, now);
  if (!c) return s.rows.some((r) => r.enabled) ? (he ? "פעיל תמיד" : "Always active") : (he ? "אף פעם לא פעיל" : "Never active");
  const t = hhmm(c.at);
  const day = c.daysAhead >= 2 ? dayName(c.at.getDay() as WeekDay, lang) : "";
  if (c.active) {
    // The schedule is off now and turns on at `t`.
    if (he) return c.daysAhead === 0 ? `${startsFrom} היום ב-${t}` : c.daysAhead === 1 ? `${startsFrom} מחר ב-${t}` : `${startsFrom} ביום ${day} ב-${t}`;
    return c.daysAhead === 0 ? `${startsFrom} today at ${t}` : c.daysAhead === 1 ? `${startsFrom} tomorrow at ${t}` : `${startsFrom} ${day} at ${t}`;
  }
  if (he) return c.daysAhead === 0 ? `${until} ${t}` : c.daysAhead === 1 ? `${until} מחר ב-${t}` : `${until} יום ${day} ב-${t}`;
  return c.daysAhead === 0 ? `${until} ${t}` : c.daysAhead === 1 ? `${until} tomorrow ${t}` : `${until} ${day} ${t}`;
}

/**
 * Which schedule a chat item shows: `which` in its JSON data, else the autonomous hours (items made before the
 * update and quiet hours existed carry no `which`).
 *
 * @param data - The item's `data` text.
 */
export function scheduleUseOf(data: string | undefined): ScheduleUse {
  try {
    const w = (JSON.parse(data ?? "{}") as { which?: unknown }).which;
    return isScheduleUse(w) ? w : "autonomous";
  } catch {
    return "autonomous";
  }
}

/** The titles of the three schedules (he, en): the chat surface and the Settings headings. */
export const USE_TITLE: Record<ScheduleUse, [string, string]> = {
  autonomous: ["לוז עבודה אוטונומית", "Autonomous work schedule"],
  updates: ["שעות עדכון", "Update hours"],
  quiet: ["שעות שקט", "Quiet hours"],
  unload: ["שעות פריקת מודלים", "Model unload hours"],
};

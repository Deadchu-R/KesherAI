/**
 * Work that is not split into tasks yet, so no measured estimate can count it (Roee, 22.12). A short hand-kept list;
 * the computer's and the phone's time-left cards show it marked "rough estimate". Remove a row once it has tasks.
 */

/** One piece of work with a rough hand estimate. */
export interface RoughWork {
  /** The WORK_LIST category number or id. */
  category: string;
  /** The category as a person reads it (the number alone means nothing on screen). */
  label: string;
  name: { he: string; en: string };
  /** Agent-hours, very rough. */
  hours: number;
  /** Where the number comes from. */
  basis: { he: string; en: string };
  /** When it was estimated (YYYY-MM-DD). */
  date: string;
}

/** The mark every rough row carries. */
export const ROUGH_MARK = { he: "הערכה גסה", en: "rough estimate" } as const;

/** The list. */
export const ROUGH_WORK: readonly RoughWork[] = [
  {
    category: "16",
    label: "16 · Rust (kesherd)",
    name: { he: "להעביר את שאר האפליקציה ל-Rust (kesherd)", en: "Move the rest of the app to Rust (kesherd)" },
    hours: 230,
    basis: {
      he: "כ-230,000 שורות TypeScript שנשארו ב-core, agent ו-providers, בקצב של כ-1,000 שורות לשעת סוכן (לפי פרוסות קטנות לקריאה בלבד מהיום, לכן מאוד לא בטוח): כ-230 שעות סוכן, בערך 10 ימי עבודה רצופה",
      en: "about 230,000 lines of TypeScript left in core, agent and providers, at about 1,000 lines an agent-hour (from today's small read-only slices, so very uncertain): about 230 agent-hours, roughly 10 days of nonstop work",
    },
    date: "2026-12-22",
  },
];

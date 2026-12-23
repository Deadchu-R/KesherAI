/**
 * The words for a task failure's side and code (FailureViews.tsx). Apart so the Provider usage surface loads only
 * these, not the whole "Why tasks fail" panel (surfaces-budget.test.ts).
 */
import type { FailureCode, FailureSide } from "@kesher/shared";
import { getLocale, he$ } from "./i18n";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** Each side's chip text and color class. */
export const SIDE_TEXT: Record<FailureSide, { he: string; en: string }> = {
  ours: { he: "אצלנו", en: "Ours" },
  provider: { he: "אצל הספק", en: "Provider" },
  model: { he: "המודל", en: "Model" },
  user: { he: "מצדך", en: "Yours" },
  unknown: { he: "לא ידוע", en: "Unknown" },
};

/** A short name for a code (its hint's first words are too long for a chip). */
const CODE_NAME: Record<FailureCode, { he: string; en: string }> = {
  "path-not-allowed": { he: "נתיב לא מותר", en: "path not allowed" },
  "privacy-scan": { he: "סריקת פרטיות", en: "privacy scan" },
  "needs-owner": { he: "ממתינה לך", en: "waits for you" },
  "guard-refused": { he: "נחסם בידי כלל", en: "blocked by a rule" },
  "stale-state": { he: "מצב ישן", en: "stale state" },
  "stopped-by-user": { he: "נעצר בידיך", en: "stopped by you" },
  "provider-error": { he: "שגיאת ספק", en: "provider error" },
  "rate-limit": { he: "הגבלת קצב", en: "rate limit" },
  quota: { he: "מכסה", en: "quota" },
  auth: { he: "התחברות", en: "auth" },
  timeout: { he: "חריגת זמן", en: "timeout" },
  network: { he: "רשת", en: "network" },
  stalled: { he: "תקוע", en: "stalled" },
  "step-budget": { he: "תקציב צעדים", en: "step budget" },
  "no-output": { he: "בלי תוצאה", en: "no output" },
  "tests-failed": { he: "בדיקות נכשלו", en: "tests failed" },
  "build-failed": { he: "בנייה נכשלה", en: "build failed" },
  unknown: { he: "לא זוהה", en: "unrecognised" },
};

/** A code's short name in the current language (also used by the Provider usage page). */
export const codeName = (c: FailureCode): string => (CODE_NAME[c] ? L(CODE_NAME[c].he, CODE_NAME[c].en) : c);

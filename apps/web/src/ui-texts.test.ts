/**
 * Guards the UI text fixes from the texts review (docs/research/c-20261121-04.md, X-28): the Hebrew typos and
 * mixed terms that were fixed stay fixed, and the labels that were shortened for a 390 px phone stay short.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (name: string): string => readFileSync(new URL(name, import.meta.url), "utf8");

/** Wrong strings that must not come back, by file. */
const GONE: Record<string, string[]> = {
  "./i18n.ts": ["תמונות בכמות", "\"שניהם\"", "מוח פתוח", "pagesNav: \"מסמכים\"", "רשום אחד", "תסתכל על הפרויקט", "קבצי GGUF", "קבצי מודל", "קבצי pickle", "plugins: \"תוספים\""],
  "./pages/AvatarCamera.tsx": ["וממשיכים", "7GB", "ספירה לאחור 3 שניות", "האווטאר מדבר הקלטה"],
  "./pages/BankPage.tsx": ["בנק היצירות", "צ׳אט"],
  "./VoiceCloneSection.tsx": ["בנק היצירות", "4GB"],
  "./pages/ChatReportsPage.tsx": ["קשר פותח", "הקורא של קשר", "האמוג'ים", "צ׳אט"],
  "./pages/CodeHome.tsx": ["בחרו תיקייה", "תארו מה"],
  "./pages/GamesPage.tsx": ["לעכשיו"],
  "./pages/TrainingPage.tsx": ["דף המסמכים", "4GB"],
  "./pages/UnityCliPanel.tsx": ["פלטפורמת בילד"],
  "./pages/TaskInboxPage.tsx": ["או הוסיפו"],
};

test("the fixed Hebrew texts do not come back", () => {
  for (const [file, bad] of Object.entries(GONE)) {
    const src = read(file);
    for (const s of bad) assert.ok(!src.includes(s), `${file} still has "${s}"`);
  }
});

/** The labels shortened for a 390 px phone: [file, Hebrew, English]. */
const SHORT: [string, string, string][] = [
  ["./pages/AvatarCamera.tsx", "התחלת הקלטה (3 שנ')", "Start recording (3s)"],
  ["./pages/AvatarCamera.tsx", "בדיקת הקלטה לדוגמה (20 שניות)", "Test sample recording (20s)"],
  ["./pages/BankPage.tsx", "🗑 מחק עותקים (הישן נשמר)", "🗑 Delete copies (oldest kept)"],
  ["./pages/ChatReportsPage.tsx", "ייבוא דוח מ-What Brandon Thinks", "Import from What Brandon Thinks"],
  ["./pages/Day.tsx", "⏸ השהה לשעה", "⏸ Pause for 1 hr"],
  ["./pages/StudyPage.tsx", "מבחן תרגול על נושאים חלשים", "Practice test on weak topics"],
  ["./pages/StudyPage.tsx", "+ הרצאה מקובץ או צילום", "+ Lecture from file or photo"],
  ["./pages/StudyPage.tsx", "מבחן דמה מתוזמן", "Timed mock exam"],
];

test("phone labels are in place and fit 390 px (at most 32 characters)", () => {
  for (const [file, he, en] of SHORT) {
    const src = read(file);
    assert.ok(src.includes(`L(${JSON.stringify(he)}, ${JSON.stringify(en)})`), `${file} has the short label "${en}"`);
    assert.ok(he.length <= 32 && en.length <= 32, `"${en}" is short`);
  }
});

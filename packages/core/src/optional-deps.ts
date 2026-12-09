/**
 * The optional packages (packages/core `optionalDependencies`) as the interface knows them: one installable each, so
 * the app can offer a calm one-tap install when a feature needs a package that the lean installer left out. Only
 * names and words live here; the tarballs behind each one are in optional-deps-lock.ts (generated).
 */

/** One optional package, as the Install card shows it. */
export interface OptionalDep {
  /** The npm package. */
  pkg: string;
  /** The installable's id (installables.ts, routes/installables.ts). */
  id: string;
  he: string;
  en: string;
  /** One line: what it does for the user. */
  aboutHe: string;
  aboutEn: string;
}

/** Every optional package. A test keeps this list equal to the `optionalDependencies` of core and agent. */
export const OPTIONAL_DEPS: readonly OptionalDep[] = [
  { pkg: "@agentclientprotocol/sdk", id: "dep-acp", he: "סוכני קוד (ACP)", en: "Coding agents (ACP)", aboutHe: "מחבר סוכני קוד חיצוניים כמו Gemini CLI ו-Claude Code לצ'אט.", aboutEn: "Connects outside coding agents such as Gemini CLI and Claude Code to the chat." },
  { pkg: "@lydell/node-pty", id: "dep-terminal", he: "מסוף מלא", en: "Full terminal", aboutHe: "מסוף אמיתי עם צבעים ותוכניות אינטראקטיביות.", aboutEn: "A real terminal with colours and interactive programs." },
  { pkg: "docx", id: "dep-docx", he: "ייצוא Word", en: "Word export", aboutHe: "שומר מסמכים וטבלאות כקובץ Word.", aboutEn: "Saves documents and tables as a Word file." },
  { pkg: "fflate", id: "dep-zip", he: "קובצי ZIP", en: "Zip files", aboutHe: "פותח ויוצר קובצי ZIP, גם בתוך Word, Excel ו-PowerPoint.", aboutEn: "Opens and makes zip files, also inside Word, Excel and PowerPoint." },
  { pkg: "mammoth", id: "dep-mammoth", he: "קריאת Word", en: "Word reading", aboutHe: "קורא קובצי Word לצ'אט ולתצוגה מקדימה.", aboutEn: "Reads Word files for the chat and for previews." },
  { pkg: "sharp", id: "dep-sharp", he: "עיבוד תמונות מהיר", en: "Fast picture processing", aboutHe: "מקטין, חותך וממיר תמונות מהר (תמונות ממוזערות, מסגרות טלפון).", aboutEn: "Resizes, crops and converts pictures fast (thumbnails, phone frames)." },
  { pkg: "tesseract.js", id: "dep-ocr", he: "קריאת טקסט מתמונות (OCR)", en: "Reading text from pictures (OCR)", aboutHe: "מוציא טקסט מתמונות וסריקות.", aboutEn: "Reads text from pictures and scans." },
  { pkg: "ts-fsrs", id: "dep-fsrs", he: "חזרות מרווחות", en: "Spaced repetition", aboutHe: "מתזמן כרטיסי לימוד לפי מתי כדאי לחזור עליהם.", aboutEn: "Schedules study cards for when you should review them." },
];

/**
 * @param pkg - An npm package name.
 * @returns The installable's id for it, or undefined when it is not one of the optional packages.
 */
export function depIdOf(pkg: string): string | undefined {
  return OPTIONAL_DEPS.find((d) => d.pkg === pkg)?.id;
}

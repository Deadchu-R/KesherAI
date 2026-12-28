/**
 * The language the person chose for the interface, so notifications come in it (the page keeps the choice itself and
 * tells the computer: POST /api/ui-lang). Kept in its own small file. Until the page has said anything, every text
 * stays as each sender wrote it before (Hebrew, English, or both).
 */
import { readFileSync } from "node:fs";
import { writeFileSafeSync } from "./replace-file.js";

/** The interface's languages. */
export type UiLang = "he" | "en";

let chosen: UiLang | undefined;
let file: string | undefined;

const HEBREW = /[\u0590-\u05ff]/;

/**
 * Reads the saved choice, and keeps later ones in that file.
 *
 * @param path - The file, or undefined to forget the choice and keep nothing (tests).
 */
export function initUiLang(path: string | undefined): void {
  file = path;
  chosen = undefined;
  if (!path) return;
  try {
    const saved = (JSON.parse(readFileSync(path, "utf8")) as { lang?: unknown }).lang;
    if (saved === "he" || saved === "en") chosen = saved;
  } catch {
    // No file yet (or a broken one): nothing was chosen.
  }
}

/**
 * Saves the choice.
 *
 * @param lang - The interface's language now.
 */
export function setUiLang(lang: UiLang): void {
  if (chosen === lang) return;
  chosen = lang;
  try {
    if (file) writeFileSafeSync(file, JSON.stringify({ lang }));
  } catch {
    // The page says it again at its next start.
  }
}

/** @returns The chosen language, or undefined while the page has not said. */
export function chosenLang(): UiLang | undefined {
  return chosen;
}

/** For a text whose language followed its content: the chosen one, else `fallback` as before. */
export function hebrewOr(fallback: boolean): boolean {
  return chosen ? chosen === "he" : fallback;
}

/**
 * For a text that was written in both languages.
 *
 * @returns The chosen one; "he / en" while nothing is chosen.
 */
export function bi(he: string, en: string): string {
  return chosen === "he" ? he : chosen === "en" ? en : `${he} / ${en}`;
}

/**
 * For a text that was written in Hebrew only.
 *
 * @returns English only when English was chosen.
 */
export function fromHe(he: string, en: string): string {
  return chosen === "en" ? en : he;
}

/**
 * For a text that was written in English only.
 *
 * @returns Hebrew only when Hebrew was chosen.
 */
export function fromEn(he: string, en: string): string {
  return chosen === "he" ? he : en;
}

/**
 * The chosen language's half of a ready-made two-language text: "עברית / English" (either order) on a line, or a Hebrew
 * line and an English line. For fixed texts whose writer cannot pick by itself; anything else comes back unchanged.
 * The English half keeps what stood before the Hebrew one's first Hebrew letter (an icon, names).
 *
 * @param text - A title or a body.
 */
export function oneLanguage(text: string): string {
  if (!chosen) return text;
  const he = chosen === "he";
  const lines = text.split("\n").map((line) => {
    const parts = line.split(" / ");
    if (parts.length !== 2 || HEBREW.test(parts[0]!) === HEBREW.test(parts[1]!)) return line;
    const [hebrew, english] = HEBREW.test(parts[0]!) ? [parts[0]!, parts[1]!] : [parts[1]!, parts[0]!];
    if (he) return hebrew;
    const lead = hebrew.slice(0, hebrew.search(HEBREW));
    return english.includes(lead.trim()) ? english : `${lead}${english}`;
  });
  const mixed = lines.some((l) => HEBREW.test(l)) && lines.some((l) => /[A-Za-z]/.test(l) && !HEBREW.test(l));
  return (mixed ? lines.filter((l) => HEBREW.test(l) === he || !/[A-Za-z\u0590-\u05ff]/.test(l)) : lines).join("\n");
}

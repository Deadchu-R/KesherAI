import { hebrewFor, type HebrewAddress } from "@kesher/shared";
import type { en } from "./i18n-en";
/**
 * UI strings. Every visible word goes through `t()`, so adding a language is
 * one new `i18n-<locale>.ts` file (and RTL languages get `dir="rtl"` automatically).
 * Only the language in use is downloaded: main.tsx waits for `loadStrings` before the first screen.
 * Strings with `{name}` placeholders are filled by `t(key, { name })`.
 */
export type Locale = "he" | "en";

export type StringKey = keyof typeof en;

/** The languages loaded so far. */
const tables: Partial<Record<Locale, Record<StringKey, string>>> = {};

/**
 * Makes a language's strings available to `t` (loadStrings, and the tests' preload).
 *
 * @param locale - The language.
 * @param table - Its strings.
 */
export function addStrings(locale: Locale, table: Record<StringKey, string>): void {
  tables[locale] = table;
}

/**
 * Downloads a language's strings (once; the service worker keeps the file for offline use).
 *
 * @param locale - The language.
 */
export async function loadStrings(locale: Locale): Promise<void> {
  if (tables[locale]) return;
  addStrings(locale, locale === "he" ? (await import("./i18n-he")).he : (await import("./i18n-en")).en);
}

/**
 * The language to start in when none was chosen yet: the computer's (or phone's) first language.
 *
 * @param languages - The browser's `navigator.languages`.
 * @returns "he" when the first one is Hebrew ("iw" is its old code), else "en".
 */
export function computerLocale(languages: readonly string[]): Locale {
  return /^(he|iw)\b/i.test(languages[0] ?? "") ? "he" : "en";
}

/** The saved choice; else the computer's language. Without a page (tests under Node): Hebrew. */
function firstLocale(): Locale {
  try {
    const saved = localStorage.getItem("locale") as Locale | null;
    if (saved) return saved;
  } catch {
    // Private mode, or no storage: nothing was saved.
  }
  return typeof window === "undefined" ? "he" : computerLocale(navigator.languages ?? [navigator.language]);
}

let current: Locale = firstLocale();

/** @returns The active locale. */
let address: HebrewAddress | undefined = (() => {
  try {
    const a = localStorage.getItem("kesher-address");
    return a === "f" || a === "m" || a === "p" ? a : undefined;
  } catch {
    return undefined;
  }
})();

/** How she is addressed in Hebrew (Settings → About you); kept here too so the text is right at once on the next start. */
export function getAddress(): HebrewAddress | undefined {
  return address;
}

/** Sets how she is addressed (f, m, p, or undefined for the text as written). */
export function setAddress(a: HebrewAddress | undefined): void {
  address = a;
  try {
    if (a) localStorage.setItem("kesher-address", a);
    else localStorage.removeItem("kesher-address");
  } catch {
    // private mode: for this visit only
  }
}

/** Hebrew text in the form she chose (commands and "you" words; see @kesher/shared hebrew-address). */
export function he$(text: string): string {
  return hebrewFor(text, address);
}

/**
 * The interface language now.
 *
 * @returns "he" or "en".
 */
export function getLocale(): Locale {
  return current;
}

/**
 * Switches language, saves the choice and sets `dir` on the document.
 *
 * @param locale - New locale.
 */
export function setLocale(locale: Locale): void {
  current = locale;
  try {
    localStorage.setItem("locale", locale);
  } catch {
    // Private mode: the choice just isn't remembered.
  }
  document.documentElement.lang = locale;
  document.documentElement.dir = locale === "he" ? "rtl" : "ltr";
}

/**
 * Loads a language's strings, then switches to it (the interface's language buttons).
 *
 * @param locale - New locale.
 */
export async function switchLocale(locale: Locale): Promise<void> {
  await loadStrings(locale);
  setLocale(locale);
  for (const tell of chosen) tell(locale);
}

const chosen: Array<(locale: Locale) => void> = [];

/** Calls `tell` whenever the person switches language (main.tsx: the computer writes its notifications in it). */
export function onLocaleSwitch(tell: (locale: Locale) => void): void {
  chosen.push(tell);
}

/**
 * Translates a key.
 *
 * @param key - String key.
 * @param vars - Values for `{placeholders}`.
 * @returns The text in the active locale.
 */
export function t(key: StringKey, vars?: Record<string, string | number>): string {
  let text = tables[current]?.[key] ?? key;
  if (current === "he") text = he$(text);
  for (const [k, v] of Object.entries(vars ?? {})) text = text.replace(`{${k}}`, String(v));
  return text;
}

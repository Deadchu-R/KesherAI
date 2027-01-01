/**
 * Helpers for replacing the owner's personal name with a neutral "waiting for you" label.
 *
 * Pure string helpers with no browser or Node APIs so the core server, web UI, and checks can share them.
 * The label wording reuses the existing UI strings from `apps/web/src/i18n-en.ts` ("Waiting for you")
 * and `apps/web/src/i18n-he.ts` ("מחכה לך").
 */

/** Supported languages for the neutral "waiting for you" label. */
export type OwnerLabelLang = "en" | "he";

/** A single line of text tagged with its source file and line number. */
export interface TextLine {
  file: string;
  line: number;
  text: string;
}

/** Neutral wording shown instead of the owner's name, matching existing i18n keys (`waitingForYou`). */
const WAITING_FOR_YOU: Record<OwnerLabelLang, string> = {
  en: "Waiting for you",
  he: "מחכה לך",
};

/** Single-letter Hebrew prefixes (בכל"מ, ו, ה, ש) that can attach directly to a Hebrew name. */
const HEBREW_PREFIX = "[והבלכמש]{0,2}";

/** Matches a Hebrew letter (used to decide whether Hebrew prefix letters may precede a name). */
const STARTS_WITH_HEBREW = /^[\u0590-\u05FF]/;

/** Boundary before a matched word: start of string or any non-letter/digit/underscore character. */
const BOUNDARY_START = "(^|[^\\p{L}\\p{N}_])";

/** Boundary after a matched word: not followed by a letter, digit, or underscore. */
const BOUNDARY_END = "(?![\\p{L}\\p{N}_])";

/** Escapes special regular-expression characters in a literal string. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Builds a single whole-word regex matching any of the given names (longest first).
 * Capturing group 1 is the leading boundary character (or empty at start of string);
 * capturing group 2 is any attached Hebrew prefix (or empty/undefined otherwise).
 */
function buildNameMatcher(names: readonly string[], global: boolean): RegExp | undefined {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const raw of names) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(trimmed);
  }
  if (unique.length === 0) return undefined;

  unique.sort((a, b) => b.length - a.length);
  const hebrew = unique.filter((name) => STARTS_WITH_HEBREW.test(name)).map(escapeRegExp);
  const other = unique.filter((name) => !STARTS_WITH_HEBREW.test(name)).map(escapeRegExp);

  const flags = global ? "giu" : "iu";
  if (hebrew.length > 0) {
    const hebrewAlt = `(${HEBREW_PREFIX})(?:${hebrew.join("|")})`;
    const body = other.length > 0 ? `${hebrewAlt}|(?:${other.join("|")})` : hebrewAlt;
    return new RegExp(`${BOUNDARY_START}(?:${body})${BOUNDARY_END}`, flags);
  }
  return new RegExp(`${BOUNDARY_START}()(?:${other.join("|")})${BOUNDARY_END}`, flags);
}

/**
 * Returns the neutral "waiting for you" label in the requested language.
 *
 * @param lang - Target language (`"en"` or `"he"`).
 * @returns The localized label string.
 */
export function waitingForYouLabel(lang: OwnerLabelLang): string {
  return WAITING_FOR_YOU[lang];
}

/**
 * Finds entries whose text mentions any of the given names as a whole word.
 * Latin names are matched case-insensitively; Hebrew names also match when common prefixes
 * (`ו`, `ה`, `ב`, `ל`, `כ`, `מ`, `ש`, up to two attached letters) precede the name.
 *
 * @param texts - Source entries containing `file`, `line`, and `text`.
 * @param names - Names to search for (empty/blank entries are ignored).
 * @returns Entries whose `text` contains at least one whole-word name match, preserving input order.
 */
export function findNameMentions<T extends TextLine>(texts: readonly T[], names: readonly string[]): T[] {
  const matcher = buildNameMatcher(names, false);
  if (!matcher) return [];
  return texts.filter((entry) => matcher.test(entry.text));
}

/**
 * Replaces whole-word mentions of the given names with the neutral "waiting for you" label,
 * keeping surrounding text, punctuation, whitespace, and attached Hebrew prefixes intact.
 *
 * @param text - Input text to transform.
 * @param names - Names to replace (empty/blank entries are ignored).
 * @param lang - Language of the replacement label (`"en"` or `"he"`).
 * @returns The text with matching names replaced by the label.
 */
export function replaceNameWithLabel(text: string, names: readonly string[], lang: OwnerLabelLang): string {
  const matcher = buildNameMatcher(names, true);
  if (!matcher) return text;
  const label = waitingForYouLabel(lang);
  return text.replace(matcher, (_match, lead: string, prefix?: string) => `${lead}${prefix ?? ""}${label}`);
}

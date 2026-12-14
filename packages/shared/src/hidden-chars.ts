/**
 * Hidden-character scanner and cleaner for instruction files: AGENTS.md, CLAUDE.md, path-scoped rules and SKILL.md
 * (r-20261205-279, against the "Rules File Backdoor": instructions hidden from a human reviewer but read by a model).
 *
 * Removed, with a warning: zero-width characters (U+200B–U+200D, U+2060), a byte-order mark U+FEFF anywhere but the
 * very start, bidirectional controls (U+202A–U+202E, U+2066–U+2069) and direction marks (U+200E, U+200F), and Unicode
 * tag characters (U+E0000–U+E007F, "ASCII smuggling"). Normal letters (Hebrew and other right-to-left text included),
 * emoji, tabs and newlines stay. The direction marks are sometimes typed on purpose in Hebrew text; they are removed
 * from instruction files anyway, and the warning says so. Ranges are built from code points: the characters are
 * invisible in source.
 */

/** A kind of hidden character. */
export type HiddenCharKind = "zero-width" | "bidi" | "direction-mark" | "tag" | "bom";

/** What {@link scanHiddenChars} found. */
export interface HiddenCharScan {
  /** How many hidden characters in all. */
  count: number;
  /** How many of each kind (only kinds that were found). */
  kinds: Partial<Record<HiddenCharKind, number>>;
}

/** The result of {@link sanitizeInstructionText}. */
export interface InstructionSanitizeResult extends HiddenCharScan {
  /** The text without the hidden characters (a leading BOM is dropped too, without counting it). */
  text: string;
  /** A one-line warning for the log and the user, or "" when nothing was found. */
  warning: string;
}

/** Unicode tag characters (U+E0000–U+E007F). */
const TAG_TEST = /[\u{E0000}-\u{E007F}]/u;
const TAG_ALL = /[\u{E0000}-\u{E007F}]/gu;

/**
 * The kind of a code point, or undefined when it is not a hidden character this module removes.
 *
 * @param cp - A Unicode code point.
 * @returns Its kind.
 */
export function hiddenCharKind(cp: number): HiddenCharKind | undefined {
  if (cp >= 0xe0000 && cp <= 0xe007f) return "tag";
  if ((cp >= 0x200b && cp <= 0x200d) || cp === 0x2060) return "zero-width";
  if (cp === 0x200e || cp === 0x200f) return "direction-mark";
  if ((cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069)) return "bidi";
  if (cp === 0xfeff) return "bom";
  return undefined;
}

/**
 * Counts the hidden characters in text, by kind. A BOM at the very start (a normal file header) is not counted.
 *
 * @param text - The text.
 * @returns The count and the kinds.
 */
export function scanHiddenChars(text: string): HiddenCharScan {
  const kinds: Partial<Record<HiddenCharKind, number>> = {};
  let count = 0;
  let first = true;
  for (const ch of text) {
    const kind = hiddenCharKind(ch.codePointAt(0)!);
    if (kind && !(first && kind === "bom")) {
      kinds[kind] = (kinds[kind] ?? 0) + 1;
      count++;
    }
    first = false;
  }
  return { count, kinds };
}

/**
 * Removes hidden characters from an instruction file's text before a model reads it, and says what was removed.
 *
 * @param text - The file's text.
 * @param file - The file's name or path, for the warning.
 * @returns The clean text, what was found and a warning ("" when the text was clean).
 */
export function sanitizeInstructionText(text: string, file: string): InstructionSanitizeResult {
  const body = text.startsWith("﻿") ? text.slice(1) : text;
  const scan = scanHiddenChars(body);
  if (!scan.count) return { ...scan, text: body, warning: "" };
  let out = "";
  for (const ch of body) if (!hiddenCharKind(ch.codePointAt(0)!)) out += ch;
  const list = (Object.entries(scan.kinds) as Array<[HiddenCharKind, number]>).map(([k, n]) => `${n} ${k}`).join(", ");
  const marks = scan.kinds["direction-mark"] ? " (direction marks U+200E/U+200F can be legitimate in Hebrew text, but are removed from instruction files)" : "";
  const warning = `Removed ${scan.count} hidden character${scan.count === 1 ? "" : "s"} from ${file} (${list})${marks}: hidden text in an instruction file can be a "Rules File Backdoor" attack; check the file.`;
  return { ...scan, text: out, warning };
}

/**
 * Removes only Unicode tag characters (U+E0000–U+E007F) from text: hidden "ASCII smuggling". Other characters stay
 * (zero-width joiners keep emoji whole).
 *
 * @param text - The text.
 * @returns The text without tag characters.
 */
export function stripTagChars(text: string): string {
  return TAG_TEST.test(text) ? text.replace(TAG_ALL, "") : text;
}

/**
 * Whether text holds Unicode tag characters (hidden "ASCII smuggling").
 *
 * @param text - The text.
 */
export function hasTagChars(text: string): boolean {
  return TAG_TEST.test(text);
}

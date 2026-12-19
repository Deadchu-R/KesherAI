/**
 * Store page packager (X-35, c-38 idea 13): turns one bilingual description of a game into ready-to-paste store
 * copy for Steam and itch.io, in Hebrew and English, and says what is missing or too long before the developer
 * pastes it.
 *
 * This is the text half only. Cutting screenshots and a 30-second teaser from a gameplay video needs ffmpeg and a
 * scene picker (its own task); the screenshots here are paths the developer already has.
 *
 * Limits are the stores' own: Steam's short description is at most 300 characters and a store page needs at least
 * 5 screenshots; itch.io's short text ("tagline") shows about 140 characters and it takes up to 10 tags.
 */

/** One text in both languages. */
export interface BiText {
  he: string;
  en: string;
}

/** What the developer writes once. */
export interface StorePageInput {
  /** The game's name (one name for both languages). */
  title: string;
  /** One line that sells the game. */
  tagline: BiText;
  /** The long description, paragraphs split by a blank line. */
  description: BiText;
  /** Main features, one line each. */
  features?: { he: string[]; en: string[] };
  /** Genre / topic tags (English, as the stores take them). */
  tags?: string[];
  /** Screenshot file paths, in the order to show them. */
  screenshots?: string[];
}

/** The stores the packager writes for. */
export type StoreName = "steam" | "itch";
/** The languages it writes in. */
export type Lang = "he" | "en";

/** One problem with the input for one store. */
export interface StoreIssue {
  store: StoreName;
  lang?: Lang;
  /** Hebrew and English text for the user. */
  message: BiText;
}

/** The copy for one store in one language. */
export interface StoreCopy {
  store: StoreName;
  lang: Lang;
  title: string;
  short: string;
  /** The long text in the store's markup (Steam BBCode, itch.io Markdown). */
  long: string;
  tags: string[];
  screenshots: string[];
}

/** Everything {@link packageStorePage} returns: one copy per store and language, and the problems found. */
export interface StorePackage {
  copies: StoreCopy[];
  issues: StoreIssue[];
}

/** Steam: short description limit (characters). */
export const STEAM_SHORT_MAX = 300;
/** Steam: screenshots a page needs before it can be reviewed. */
export const STEAM_MIN_SCREENSHOTS = 5;
/** itch.io: how much of the short text shows on the game card. */
export const ITCH_SHORT_MAX = 140;
/** itch.io: most tags a project can have. */
export const ITCH_MAX_TAGS = 10;

const LANGS: Lang[] = ["he", "en"];

/** Paragraphs of a long text (blank-line separated, trimmed, empty ones dropped). */
function paragraphs(text: string): string[] {
  return text
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.trim())
    .filter(Boolean);
}

/** Steam's long description: BBCode with a features list. */
function steamLong(desc: string, features: string[], lang: Lang): string {
  const parts = [...paragraphs(desc)];
  if (features.length) {
    parts.push(`[h2]${lang === "he" ? "תכונות" : "Features"}[/h2]`);
    parts.push(`[list]\n${features.map((f) => `[*] ${f.trim()}`).join("\n")}\n[/list]`);
  }
  return parts.join("\n\n");
}

/** itch.io's long description: Markdown with a features list. */
function itchLong(title: string, desc: string, features: string[], lang: Lang): string {
  const parts = [`# ${title}`, ...paragraphs(desc)];
  if (features.length) {
    parts.push(`## ${lang === "he" ? "תכונות" : "Features"}`);
    parts.push(features.map((f) => `- ${f.trim()}`).join("\n"));
  }
  return parts.join("\n\n");
}

/** Builds Steam and itch.io copy in Hebrew and English, with every problem found. */
export function packageStorePage(input: StorePageInput): StorePackage {
  const copies: StoreCopy[] = [];
  const issues: StoreIssue[] = [];
  const title = input.title.trim();
  const tags = [...new Set((input.tags ?? []).map((t) => t.trim()).filter(Boolean))];
  const shots = (input.screenshots ?? []).filter((s) => s.trim());

  if (!title) {
    for (const store of ["steam", "itch"] as StoreName[]) {
      issues.push({ store, message: { he: "חסר שם למשחק.", en: "The game has no title." } });
    }
  }
  if (shots.length < STEAM_MIN_SCREENSHOTS) {
    issues.push({
      store: "steam",
      message: {
        he: `ל-Steam צריך לפחות ${STEAM_MIN_SCREENSHOTS} צילומי מסך (יש ${shots.length}).`,
        en: `Steam needs at least ${STEAM_MIN_SCREENSHOTS} screenshots (there are ${shots.length}).`,
      },
    });
  }
  if (tags.length > ITCH_MAX_TAGS) {
    issues.push({
      store: "itch",
      message: {
        he: `ב-itch.io אפשר עד ${ITCH_MAX_TAGS} תגיות; נשמרו הראשונות.`,
        en: `itch.io takes up to ${ITCH_MAX_TAGS} tags; the first ones were kept.`,
      },
    });
  }

  for (const lang of LANGS) {
    const short = input.tagline[lang].trim();
    const desc = input.description[lang].trim();
    const features = (input.features?.[lang] ?? []).filter((f) => f.trim());
    const langName = lang === "he" ? { he: "בעברית", en: "Hebrew" } : { he: "באנגלית", en: "English" };
    if (!short || !desc) {
      for (const store of ["steam", "itch"] as StoreName[]) {
        issues.push({
          store,
          lang,
          message: { he: `חסר תיאור ${langName.he}.`, en: `The ${langName.en} description is missing.` },
        });
      }
    }
    if (short.length > STEAM_SHORT_MAX) {
      issues.push({
        store: "steam",
        lang,
        message: {
          he: `התיאור הקצר ${langName.he} ארוך מ-${STEAM_SHORT_MAX} תווים (${short.length}).`,
          en: `The ${langName.en} short description is over ${STEAM_SHORT_MAX} characters (${short.length}).`,
        },
      });
    }
    if (short.length > ITCH_SHORT_MAX) {
      issues.push({
        store: "itch",
        lang,
        message: {
          he: `ב-itch.io רואים רק ${ITCH_SHORT_MAX} תווים מהשורה ${langName.he}.`,
          en: `itch.io shows only ${ITCH_SHORT_MAX} characters of the ${langName.en} tagline.`,
        },
      });
    }
    copies.push({
      store: "steam",
      lang,
      title,
      short,
      long: steamLong(desc, features, lang),
      tags,
      screenshots: shots,
    });
    copies.push({
      store: "itch",
      lang,
      title,
      short,
      long: itchLong(title, desc, features, lang),
      tags: tags.slice(0, ITCH_MAX_TAGS),
      screenshots: shots,
    });
  }
  return { copies, issues };
}

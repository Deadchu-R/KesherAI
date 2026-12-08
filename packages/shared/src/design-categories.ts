/**
 * The categories of the Designs canvas (Roee, 8.12): every designed screen lives in one real category row (chat, tools,
 * editors, engines, models, devices, autonomy, ...), never in a row named after a CSS file or a free-text screen. The ids
 * are the ones apps/web/src/category-hue.ts colours, so a category has the same colour everywhere. No DOM here.
 */

/** A category of the canvas: its id (also the colour key) and its name in both languages. */
export interface DesignCategory {
  id: string;
  he: string;
  en: string;
  /** Lower-case fragments of a screen, route or group name that put a design in this category. */
  words: readonly string[];
}

/** The id of the catch-all category (a design no rule recognises). */
export const DESIGN_OTHER = "other";

/**
 * The categories in the order the canvas shows them, and the words that map a design to one. The first category whose
 * words occur in the design's primary text (its screen, route or group) wins; the title is read only when the primary
 * text decided nothing. Order matters: engines before chat ("Game engines · Chat" is an engines screen), tools before
 * devices ("Browser & computer" is a tools screen).
 */
export const DESIGN_CATEGORIES: readonly DesignCategory[] = [
  { id: "engines", he: "מנועי משחק", en: "Game engines", words: ["unreal", "unity", "godot", "game engine", "מנוע משחק", "מנועי משחק", "blueprint"] },
  { id: "editors", he: "עורכים", en: "Editors", words: ["editor", "עורכ", "עריכ", "photo", "image-edit"] },
  { id: "settings", he: "הגדרות", en: "Settings", words: ["settings", "הגדרות", "appearance", "a11y", "privacy", "פרטיות", "welcome", "פתיחה", "updates", "עדכונים"] },
  { id: "models", he: "מודלים", en: "Models", words: ["model", "מודל", "download", "הורדות", "training", "אימון", "quota", "free cloud", "ענן חינמי"] },
  { id: "autonomy", he: "עבודה עצמאית", en: "Autonomy", words: ["agent", "סוכנ", "task", "משימ", "inbox", "self-work", "selfwork", "research", "מחקר", "schedule", "approval", "אישור", "cooldown", "autonom", "open mind", "מוח פתוח"] },
  { id: "tools", he: "כלים", en: "Tools", words: ["tool", "כלים", "plugin", "תוספ", "connector", "מחבר", "browser", "דפדפן", "mcp", "github", "חיבור", "import", "ייבוא", "game", "משחק", "travel", "טיול", "טיס", "memory", "זיכרון", "web search", "חיפוש", "study", "לימוד", "translat", "מתרגם"] },
  { id: "devices", he: "מכשירים", en: "Devices", words: ["device", "computer", "מחשב", "phone", "טלפון", "remote", "pair", "watch", "שעון", "companion", "hub", "האב", "health", "logs", "יומנ", "console", "קונסול"] },
  { id: "chat", he: "צ'אט", en: "Chat", words: ["chat", "צ'אט", "שיחה", "#/c/", "/c/", "voice", "קול", "composer"] },
  { id: "design", he: "עיצוב", en: "Design", words: ["design", "עיצוב", "canvas", "קנבס"] },
  { id: DESIGN_OTHER, he: "כללי", en: "General", words: [] },
];

/**
 * The category a designed screen belongs to.
 *
 * @param primary - The screen, route or group name (what the design is about).
 * @param title - The design's title, read only when `primary` matches no category.
 * @returns A category id from {@link DESIGN_CATEGORIES} (`other` when nothing matches).
 */
export function designCategoryOf(primary: string, title = ""): string {
  const find = (text: string): string | undefined => {
    const t = String(text ?? "").toLowerCase();
    if (!t) return undefined;
    return DESIGN_CATEGORIES.find((c) => c.words.some((w) => t.includes(w)))?.id;
  };
  return find(primary) ?? find(title) ?? DESIGN_OTHER;
}

/**
 * @param id - A category id.
 * @param he - Whether to write Hebrew.
 * @returns The category's name (an unknown id is returned as it is).
 */
export function designCategoryName(id: string, he: boolean): string {
  const c = DESIGN_CATEGORIES.find((x) => x.id === id);
  return c ? (he ? c.he : c.en) : id;
}

/**
 * @param id - A category id.
 * @returns Its place in {@link DESIGN_CATEGORIES} (unknown ids go last).
 */
export function designCategoryOrder(id: string): number {
  const i = DESIGN_CATEGORIES.findIndex((c) => c.id === id);
  return i < 0 ? DESIGN_CATEGORIES.length : i;
}

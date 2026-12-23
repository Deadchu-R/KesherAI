/**
 * Roee's category priority for inbox tasks (docs/WORK_LIST.md "Order of work by whole categories"): the dispatcher
 * orders the waiting tasks by this category first, and only inside one category by its own score (dispatch-order.ts).
 * Pure (no I/O). A task's category comes from the file (`category:`), the user's own pick (kept, wins over everything),
 * or {@link classifyCategory} (a keyword guess from its title, goal and source) when nothing says.
 */

/** The categories, most important first. */
export const TASK_CATEGORIES = ["0a", "0b", "redesign", "0c", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "engines", "models", "editors", "study", "platform", "future"] as const;

/** One category id. */
export type TaskCategory = (typeof TASK_CATEGORIES)[number];

/** The short names, as the task list and the order's reason show them. */
export const TASK_CATEGORY_NAMES: Record<TaskCategory, { he: string; en: string }> = {
  "0a": { he: "אוטונומיה", en: "autonomy" },
  "0b": { he: "שליטה מרחוק", en: "remote control" },
  "0c": { he: "אישורים מהשעון", en: "watch approvals" },
  "1": { he: "בדיקת מה שיצא", en: "check shipped" },
  "2": { he: "כמו Claude", en: "like Claude" },
  "3": { he: "כלים בצ'אט", en: "tools in chat" },
  "4": { he: "תצוגת סצנה חיה", en: "live scene view" },
  "5": { he: "מתזמן על המעבד", en: "CPU dispatcher" },
  "6": { he: "מודל בטלפון", en: "phone model" },
  "7": { he: "נסיעות", en: "travel" },
  "8": { he: "מחברים", en: "connectors" },
  "9": { he: "טלפון ורכז", en: "phone & hub" },
  "10": { he: "ביצועים", en: "performance" },
  engines: { he: "מנועי משחק", en: "engines" },
  models: { he: "מודלים", en: "models" },
  editors: { he: "עורכים", en: "editors" },
  study: { he: "לימוד", en: "study" },
  platform: { he: "פלטפורמה", en: "platform" },
  redesign: { he: "עיצוב מחדש", en: "redesign" },
  future: { he: "עתיד", en: "future" },
};

/**
 * A category as the lists write it: a numbered one with its number first ("0a autonomy"), a word id by its name only.
 *
 * @param c - The category.
 * @param he - Hebrew, else English.
 * @returns The label.
 */
export function categoryLabel(c: TaskCategory, he: boolean): string {
  const name = TASK_CATEGORY_NAMES[c][he ? "he" : "en"];
  return /^\d/.test(c) ? `${c} ${name}` : name;
}

/** Whether a value is a category id. */
export function isTaskCategory(v: unknown): v is TaskCategory {
  return typeof v === "string" && (TASK_CATEGORIES as readonly string[]).includes(v);
}

/** A category's place in the order (0 = first); a task without one goes after every category. */
export function categoryRank(c: TaskCategory | undefined): number {
  const i = c ? TASK_CATEGORIES.indexOf(c) : -1;
  return i < 0 ? TASK_CATEGORIES.length : i;
}

/** The numbered list's numbers (WORK_LIST "Order of work by whole categories") for the ids that are words; 0a2 is part of 0a. */
const NUMBERED: Record<string, TaskCategory> = { "0a2": "0a", "11": "engines", "12": "models", "13": "editors", "14": "study", "15": "platform", "16": "redesign", "17": "future" };

/**
 * The category a title names with its leading number, e.g. "0a – אוטונומיה: …", "16 – Redesign …", "cat 0a2 – …".
 * The number must be followed by a dash or a colon, so "3D viewer" or "2 bugs" name nothing.
 *
 * @param title - The task's title.
 * @returns The category, or undefined when the title does not start with one.
 */
export function categoryFromTitle(title: string | undefined): TaskCategory | undefined {
  const m = /^\s*(?:cat\.?\s*)?(0a2|0a|0b|0c|1[0-7]|[1-9])\s*[–—:-]/i.exec(title ?? "");
  if (!m) return undefined;
  const id = m[1]!.toLowerCase();
  return NUMBERED[id] ?? (isTaskCategory(id) ? id : undefined);
}

/** First match wins: the specific top categories, then the distinct nouns (editors, engines, study), then the weak words. */
const RULES: Array<[TaskCategory, RegExp]> = [
  ["0c", /wear ?os|\bwatch\b|smart ?watch|שעון/i],
  ["0b", /multi-?monitor|monitors?\b|remote control|trackpad|controlled from the phone|שליטה מרחוק|screen control/i],
  ["0a", /autonom|self-?release|auto-?merge|research queue|github sign-?in|deep research|agent overlay|updates? install themselves|אוטונומי/i],
  ["editors", /\beditors?\b|photoshop|affinity|selection tools?|עורך/i],
  ["engines", /\bunity\b|\bunreal\b|\bgodot\b|game engine|backlog: game engines|מנוע משחק/i],
  ["study", /\bstudy\b|flash ?cards?|lecture|backlog: study|לימוד/i],
  ["redesign", /redesign|עיצוב מחדש/i],
  ["7", /travel|flights?\b|\bstays?\b|hotel|נסיעות|טיסות/i],
  ["6", /on-device|phone'?s own model|phone model|מודל בטלפון/i],
  ["5", /dispatcher|dispatch\b|cpu model|small-?model team|watchdog|מתזמן/i],
  ["4", /scene view|live scene|3d part|viewport/i],
  ["3", /in-chat tool|tools? (inside|in) the chat|chat tools?|כלים בצ'אט/i],
  ["2", /like claude|prompt budget|cache hit|grammar retry|כמו claude/i],
  ["1", /check what shipped|re-?run chat checks|real phone over remote/i],
  ["8", /connectors?\b|plugins?\b|\bmcp\b|מחבר/i],
  ["10", /performance|latency|\bspeed\b|memory use|faster|ביצועים/i],
  ["9", /\bhub\b|phone app|\bphone\b|\bremote\b|android app|טלפון|רכז/i],
  ["models", /\bmodels?\b|gguf|llama|quantiz|מודל/i],
  ["platform", /\bsecurity\b|\btests?\b|e2e|\bmacos\b|\blinux\b|\bwindows\b|platform|אבטחה/i],
];

/**
 * Guesses a task's category from its words.
 *
 * @param t - The task's title, goal, source (a research file or a work-list section) and, when known, the work-list
 *   section it came from (`section`; its heading is read like the title).
 * @returns The first category whose words appear, else `future`.
 */
export function classifyCategory(t: { title?: string; goal?: string; source?: string; section?: string }): TaskCategory {
  const named = categoryFromTitle(t.title);
  if (named) return named;
  const text = [t.section, t.title, t.source, (t.goal ?? "").slice(0, 600)].filter(Boolean).join("\n");
  for (const [c, re] of RULES) if (re.test(text)) return c;
  return "future";
}

/**
 * A task's category: the user's own pick (`categoryManual`), else the number its title starts with, else the file's or
 * the saved one (`category`), else the guess. A guess is not saved over the user's pick.
 *
 * @param t - The task.
 */
export function categoryOf(t: { category?: TaskCategory; categoryManual?: boolean; title?: string; goal?: string; source?: string }): TaskCategory {
  const own = t.category && isTaskCategory(t.category) ? t.category : undefined;
  if (own && t.categoryManual) return own;
  return categoryFromTitle(t.title) ?? own ?? classifyCategory(t);
}

/**
 * Whether a task's category is only a keyword guess ({@link classifyCategory}): nothing names it (no number in the title, no
 * saved or chosen category). Such a task goes after the tasks that name the same category (an old task a word matched to 0a
 * must not outrank a real 0a task).
 *
 * @param t - The task.
 */
export function categoryIsGuessed(t: { category?: TaskCategory; categoryManual?: boolean; title?: string }): boolean {
  return !(t.category && isTaskCategory(t.category)) && categoryFromTitle(t.title) === undefined;
}

/** The categories a list names ("0a, 0b, 16"): numbers as the work list writes them, or the word ids. */
export function parseCategorySet(x: unknown): TaskCategory[] {
  const words = Array.isArray(x) ? x.map(String) : typeof x === "string" ? x.slice(0, 200).split(/[\s,+]+/) : [];
  const ids = words.map((w) => w.trim().toLowerCase()).flatMap((w) => (isTaskCategory(w) ? [w] : (categoryFromTitle(`${w}:`) ?? [])));
  return [...new Set(ids)].sort((a, b) => categoryRank(a) - categoryRank(b));
}

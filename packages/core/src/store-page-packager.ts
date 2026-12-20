/**
 * Store page packager and docs generator (research X-35, c-38 ideas 13 and 20). Pure helpers: they plan and write
 * text; picking video frames, cutting the teaser and calling the model are done by the callers.
 */

/** Hebrew and English text side by side. */
export interface Bilingual {
  he: string;
  en: string;
}

/** What to cut from a gameplay video for a store page. */
export interface StorePagePlan {
  /** Seconds into the video for each screenshot, evenly spread, never at the very start or end. */
  screenshotTimes: number[];
  /** The teaser: start and length in seconds (at most 30). */
  teaser: { start: number; length: number };
  /** Copy to fill in: a prompt for the model in each language. */
  copyPrompts: Bilingual;
}

/**
 * Plans the store page pieces for a video.
 * @param durationSec Length of the video in seconds.
 * @param title Game name.
 * @param shots How many screenshots (1 to 12, default 6).
 */
export function planStorePage(durationSec: number, title: string, shots = 6): StorePagePlan {
  const dur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
  const count = Math.max(1, Math.min(12, Math.floor(shots)));
  const screenshotTimes = Array.from({ length: count }, (_, i) => Math.round(((i + 1) / (count + 1)) * dur * 10) / 10);
  const length = Math.min(30, dur);
  // The teaser starts a little before the middle so it holds the busiest part and still ends inside the video.
  const start = Math.max(0, Math.min(dur - length, Math.round(dur * 0.4 * 10) / 10));
  const name = title.trim() || "Untitled";
  return {
    screenshotTimes,
    teaser: { start, length },
    copyPrompts: {
      he: `כתוב תיאור קצר לדף החנות של המשחק "${name}" בעברית: משפט פתיחה, שלוש נקודות עיקריות וקריאה לפעולה.`,
      en: `Write a short store page description for the game "${name}" in English: a hook, three key points and a call to action.`,
    },
  };
}

/** One class found in source. */
export interface ClassInfo {
  name: string;
  base?: string;
  /** Method names, in order. */
  methods: string[];
}

/** Finds classes (C# and C++) and their method names; a light scan, not a parser. */
export function scanClasses(source: string): ClassInfo[] {
  const out: ClassInfo[] = [];
  const re = /\b(?:class|struct)\s+(?:\w+_API\s+)?([A-Za-z_]\w*)\s*(?::\s*(?:public\s+|private\s+|protected\s+|internal\s+)?([A-Za-z_][\w.]*))?[^;{]*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) {
    let depth = 1;
    let i = re.lastIndex;
    while (i < source.length && depth > 0) {
      if (source[i] === "{") depth++;
      else if (source[i] === "}") depth--;
      i++;
    }
    const body = source.slice(re.lastIndex, i - 1);
    const methods: string[] = [];
    const mre = /(?:^|\n)[ \t]*(?:(?:public|private|protected|internal|static|virtual|override|async)\s+)*[\w<>:,*&[\]]+[ \t]+([A-Za-z_]\w*)\s*\([^)]*\)\s*(?:const\s*)?(?:\{|;|=>)/g;
    let mm: RegExpExecArray | null;
    while ((mm = mre.exec(body))) {
      const name = mm[1] ?? "";
      if (name && !["if", "for", "while", "switch", "return", "foreach"].includes(name)) methods.push(name);
    }
    out.push({ name: m[1] ?? "", base: m[2], methods });
  }
  return out;
}

/** Writes Markdown docs with a Mermaid class diagram. Headings are in the given language. */
export function classDocsMarkdown(classes: ClassInfo[], lang: "he" | "en" = "en"): string {
  const t = lang === "he" ? { title: "מסמכי מחלקות", none: "לא נמצאו מחלקות.", methods: "מתודות", base: "יורשת מ" } : { title: "Class docs", none: "No classes found.", methods: "Methods", base: "Inherits" };
  const lines = [`# ${t.title}`, ""];
  if (classes.length === 0) return [...lines, t.none, ""].join("\n");
  lines.push("```mermaid", "classDiagram");
  for (const c of classes) {
    if (c.base) lines.push(`  ${c.base.replace(/\W/g, "_")} <|-- ${c.name}`);
    lines.push(`  class ${c.name} {`, ...c.methods.map((x) => `    +${x}()`), "  }");
  }
  lines.push("```", "");
  for (const c of classes) {
    lines.push(`## ${c.name}`, "");
    if (c.base) lines.push(`${t.base}: \`${c.base}\``, "");
    if (c.methods.length) lines.push(`${t.methods}:`, ...c.methods.map((x) => `- \`${x}\``), "");
  }
  return lines.join("\n");
}

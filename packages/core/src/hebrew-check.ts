/**
 * Hebrew quality check for the small CPU models (WORK_LIST category 5: "check Hebrew quality 2B vs 4B vs DictaLM 12B"):
 * a fixed set of short English chat sentences goes through the translator role, and each answer is scored by rules that
 * need no judge model: it is Hebrew (not left in English), the names that must stay Latin (GitHub, `npm test`, file
 * names) stay, the key Hebrew words appear (by stem), and it is not a loop. The route (`POST /api/cpu-pool/hebrew-check`)
 * runs it on whichever model the translator role holds now; changing the model in Settings and running again gives the
 * comparison. Pure: the model call is injected, nothing the model writes is kept beyond the score.
 */

/** One sentence to translate and what its Hebrew must show. */
export interface HebrewCase {
  en: string;
  /** Words that must come through unchanged (names, commands, file names). */
  keep: string[];
  /** Stems (Hebrew) at least one of which must appear for each group: the key meaning words. */
  stems: string[][];
}

/** The test set: chat answers of the kind KesherAI translates (a few with code names, a list, a warning, a number). */
export const HEBREW_CASES: readonly HebrewCase[] = [
  { en: "I created the file notes.md in your project folder.", keep: ["notes.md"], stems: [["יצרת"], ["קובץ"], ["תיקי"]] },
  { en: "The download finished, but the checksum does not match, so I deleted the file.", keep: [], stems: [["הורדה"], ["מחיק", "מחקת"], ["קובץ"]] },
  { en: "Run `npm test` before you push to GitHub.", keep: ["npm test", "GitHub"], stems: [["הרץ", "הרצ", "תריץ"], ["לפני"]] },
  { en: "Warning: this command deletes every file in the folder and cannot be undone.", keep: [], stems: [["אזהרה"], ["מוחק", "תמחק"], ["לבטל", "ביטול", "שחזר"]] },
  { en: "The model needs 18 GB of memory, but only 12 GB are free.", keep: ["18", "12"], stems: [["זיכרון"], ["פנוי", "פנויים"]] },
  { en: "Do you want me to open the browser and search for flights to Rome?", keep: [], stems: [["דפדפן"], ["טיסות"], ["רומא"]] },
  { en: "Step 1: install the plugin. Step 2: restart KesherAI. Step 3: open Settings.", keep: ["KesherAI"], stems: [["התקן", "התקנ"], ["הפעל", "אתחל"], ["הגדרות"]] },
  { en: "I could not find the function loadScene in Player.cs, so I searched the whole project.", keep: ["loadScene", "Player.cs"], stems: [["פונקציה"], ["חיפשתי", "חיפוש"], ["פרויקט"]] },
  { en: "Your phone is connected. The computer will wake up when you ask.", keep: [], stems: [["טלפון"], ["מחשב"]] },
  { en: "Thanks! I saved this to memory, so I will remember it next time.", keep: [], stems: [["זיכרון", "זכר", "אזכור"]] },
];

/** The instruction the translator role gets (English in, Hebrew out; names and code unchanged). */
export function hebrewPrompt(en: string): string {
  return `Translate to natural Hebrew. Keep file names, commands in backticks, product names and numbers exactly as they are. Output only the Hebrew translation.\n\n${en}`;
}

/** One case's result. */
export interface HebrewCaseScore {
  /** 0-100. */
  score: number;
  /** What was wrong, in a few words ("not Hebrew", "lost: GitHub", "loop"). */
  issues: string[];
}

/**
 * Scores one translation: 40 points for being Hebrew (share of Hebrew letters among the words that are not kept names),
 * 25 for the kept names, 25 for the key stems, 10 for not looping (no phrase of 4+ words repeated 3 times, not 3x longer
 * than the source).
 *
 * @param c - The case.
 * @param out - The model's answer.
 */
export function scoreHebrew(c: HebrewCase, out: string): HebrewCaseScore {
  const issues: string[] = [];
  let text = out.trim();
  for (const k of c.keep) text = text.split(k).join(" ");
  const letters = text.match(/\p{L}/gu) ?? [];
  const he = letters.filter((ch) => /[֐-׿]/.test(ch)).length;
  const share = letters.length ? he / letters.length : 0;
  let score = 0;
  score += share >= 0.9 ? 40 : share >= 0.7 ? 25 : share >= 0.4 ? 10 : 0;
  if (share < 0.9) issues.push(share < 0.4 ? "not Hebrew" : "English left in it");
  const kept = c.keep.filter((k) => out.includes(k));
  score += c.keep.length ? Math.round((25 * kept.length) / c.keep.length) : 25;
  const lost = c.keep.filter((k) => !out.includes(k));
  if (lost.length) issues.push(`lost: ${lost.join(", ")}`);
  const hit = c.stems.filter((g) => g.some((s) => out.includes(s)));
  score += Math.round((25 * hit.length) / Math.max(1, c.stems.length));
  if (hit.length < c.stems.length) issues.push(`missing ${c.stems.length - hit.length} key word(s)`);
  const words = out.split(/\s+/).filter(Boolean);
  const looped = words.length > c.en.split(/\s+/).length * 3 || repeats(words);
  if (looped) issues.push("loop");
  else score += 10;
  return { score, issues };
}

/** Whether some run of 4 words appears 3 or more times. */
function repeats(words: string[]): boolean {
  const seen = new Map<string, number>();
  for (let i = 0; i + 4 <= words.length; i++) {
    const k = words.slice(i, i + 4).join(" ");
    const n = (seen.get(k) ?? 0) + 1;
    if (n >= 3) return true;
    seen.set(k, n);
  }
  return false;
}

/** The whole check's result. */
export interface HebrewReport {
  /** The model file the translator role held. */
  model: string;
  /** Average score 0-100 over the cases that answered. */
  average: number;
  /** Cases that did not answer at all (error or empty). */
  failed: number;
  /** Average time per answer (ms). */
  avgMs: number;
  cases: Array<{ en: string; he: string; score: number; issues: string[]; ms: number }>;
}

/**
 * Runs the set through a model.
 *
 * @param model - The model's name (for the report).
 * @param ask - Translates one prompt (the translator role); may throw.
 * @param now - The clock (tests).
 */
export async function runHebrewCheck(model: string, ask: (prompt: string) => Promise<string>, now: () => number = Date.now): Promise<HebrewReport> {
  const cases: HebrewReport["cases"] = [];
  let failed = 0;
  for (const c of HEBREW_CASES) {
    const t = now();
    let he = "";
    try {
      he = (await ask(hebrewPrompt(c.en))).trim();
    } catch {
      /* counted as failed below */
    }
    const ms = now() - t;
    if (!he) {
      failed++;
      cases.push({ en: c.en, he: "", score: 0, issues: ["no answer"], ms });
      continue;
    }
    cases.push({ en: c.en, he, ...scoreHebrew(c, he), ms });
  }
  const answered = cases.filter((x) => x.he);
  return {
    model,
    average: answered.length ? Math.round(answered.reduce((a, x) => a + x.score, 0) / answered.length) : 0,
    failed,
    avgMs: answered.length ? Math.round(answered.reduce((a, x) => a + x.ms, 0) / answered.length) : 0,
    cases,
  };
}

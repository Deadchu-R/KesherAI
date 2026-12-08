/**
 * Study with no model (phone alone, a weak laptop): a summary, key terms and a fill-in-the-blank quiz made from the
 * student's own notes by plain rules. Pure functions, the same on the phone page and the computer; the model path stays
 * the better one, this is what runs when no model is loaded (or while a game is running and models stay closed).
 */
import type { StudyCourseData, StudyCourseSummary, StudyQuestion, StudyTerm } from "./study.js";

/** Words that carry no topic (Hebrew and English); kept short on purpose. */
const STOP = new Set(
  ("the and for are was were with that this from have has had not but you your they their them then than into over " +
    "also can will would should could may might about which when what where who how its our out any all one two more " +
    "such been being each other some only very just like של על את עם הוא היא הם הן זה זו זאת אבל או גם כי אם לא כל " +
    "מה מי איך מתי כמו אחר יותר רק עוד היה היו יש אין לפי בין אל מן ללא").split(/\s+/),
);

/** Splits notes into sentences (Hebrew and English punctuation, new lines), keeping the useful ones. */
export function noteSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?։؟])\s+|\n+/u)
    .map((s) => s.replace(/^[\s\-*•\d.)]+/u, "").trim())
    .filter((s) => s.length >= 25 && s.length <= 400 && /\p{L}{3}/u.test(s));
}

/** Hebrew one-letter prefixes (the, in, to, from, that, and, like). */
const HE_PREFIX = "הבלמשוכ";
const HE_WORD = /^[\u05d0-\u05ea]+$/u;

/** The topic words of a text before any prefix is taken off (lower case, 3+ letters). */
function rawWords(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'-]*/gu) ?? [];
}

/**
 * Takes a Hebrew one-letter prefix off a word, conservatively: never when the rest would be shorter than 3 letters;
 * "ה" (the) always, because it is almost never a root letter at the start; the others (ב ל מ ש ו כ) only when the notes
 * also use the rest of the word elsewhere (bare or with another prefix), since they are often part of the root.
 * A second prefix (as in "והמיטוכונדריה") is taken off the same way.
 * @param word one lower-case word
 * @param seen every word of the notes, to look for the stem
 */
export function stripHebrewPrefix(word: string, seen: ReadonlySet<string>): string {
  let w = word;
  for (let i = 0; i < 2; i++) {
    if (!HE_WORD.test(w) || w.length - 1 < 3 || !HE_PREFIX.includes(w[0]!)) break;
    const rest = w.slice(1);
    const known = w[0] === "ה" || seen.has(rest) || [...HE_PREFIX].some((p) => p !== w[0] && seen.has(p + rest));
    if (!known) break;
    w = rest;
  }
  return w;
}

/** Makes a function that turns a text's words into their stems (Hebrew prefixes off), knowing the whole notes. */
function stemmer(whole: string): (w: string) => string {
  const seen = new Set(rawWords(whole));
  return (w) => stripHebrewPrefix(w, seen);
}

/** The topic words of a text (lower case, no stop words, 3+ letters, Hebrew prefixes off), in order of appearance. */
function words(text: string, stem: (w: string) => string): string[] {
  return rawWords(text).map((w) => (STOP.has(w) ? w : stem(w))).filter((w) => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w));
}

/** How often each topic word appears. */
function frequency(text: string, stem: (w: string) => string): Map<string, number> {
  const f = new Map<string, number>();
  for (const w of words(text, stem)) f.set(w, (f.get(w) ?? 0) + 1);
  return f;
}

/** A regular expression for a term as a whole word; a Hebrew term may carry up to two prefix letters (kept in group 2). */
function termRe(term: string): RegExp {
  const pre = HE_WORD.test(term) ? `([${HE_PREFIX}]{0,2})` : "()";
  return new RegExp(`(^|[^\\p{L}\\p{N}])${pre}${escapeRe(term)}(?=$|[^\\p{L}\\p{N}])`, "iu");
}

/**
 * A short extractive summary: the sentences whose words are the most frequent in the notes, shortest-bias, shown in the
 * order they were written, as bullet lines. Empty when the text has no usable sentence.
 * @param text the lecture text or notes
 * @param max the most bullet lines (default 8)
 */
export function extractiveSummary(text: string, max = 8): string {
  const sentences = noteSentences(text);
  if (!sentences.length) return "";
  const stem = stemmer(text);
  const freq = frequency(text, stem);
  const scored = sentences.map((s, i) => {
    const ws = words(s, stem);
    const sum = ws.reduce((n, w) => n + (freq.get(w) ?? 0), 0);
    return { s, i, score: (sum / Math.sqrt(ws.length || 1)) * (i === 0 ? 1.3 : 1) };
  });
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, max))
    .sort((a, b) => a.i - b.i)
    .map((x) => `- ${x.s}`)
    .join("\n");
}

/**
 * Key terms by rule: the words that come back most in the notes, each explained by the first sentence that has it.
 * @param text the lecture text or notes
 * @param max the most terms (default 12)
 */
export function offlineTerms(text: string, max = 12): StudyTerm[] {
  const sentences = noteSentences(text);
  const out: StudyTerm[] = [];
  const ranked = [...frequency(text, stemmer(text))].filter(([w, n]) => n >= 2 && w.length >= 4).sort((a, b) => b[1] - a[1] || b[0].length - a[0].length);
  for (const [w] of ranked) {
    const re = termRe(w);
    const s = sentences.find((x) => re.test(x));
    if (s) out.push({ term: w, explain: s.slice(0, 400) });
    if (out.length >= max) break;
  }
  return out;
}

/**
 * The stem function for a text's words (Hebrew prefixes off, knowing the whole text); for grading, where the answer, the
 * model answer and the lecture are read together.
 * @param whole all the text the words are read against
 */
export function stemWith(whole: string): (w: string) => string {
  return stemmer(whole);
}

/**
 * The distinct key words of a short text, in order: 4+ letters, no stop words or numbers, Hebrew prefixes off.
 * @param text the text
 * @param max the most words (default 12)
 * @param stem the stemmer to use (default: from the text itself)
 */
export function keyWords(text: string, max = 12, stem: (w: string) => string = stemmer(text)): string[] {
  const out = new Set<string>();
  for (const w of words(text, stem)) {
    if (w.length >= 4) out.add(w);
    if (out.size >= max) break;
  }
  return [...out];
}

/** Escapes a word for a regular expression. */
function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A small seeded random generator, so a quiz can be repeated and tested. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A lecture as far as the quiz maker needs it. */
export interface OfflineLecture { id: string; title?: string; text: string; summary?: string }

/**
 * A fill-in-the-blank multiple-choice quiz from the notes, no model: a sentence with one key term blanked, four options
 * (the term and three other terms from the course), the sentence as the explanation. Graded by code like any quiz.
 * @param lectures the lectures to take sentences from
 * @param count how many questions at most (default 5)
 * @param seed makes the pick and the option order repeatable
 */
export function clozeQuestions(lectures: OfflineLecture[], count = 5, seed = 1): StudyQuestion[] {
  const rand = rng(seed);
  const per = lectures.map((l) => ({ l, terms: offlineTerms(`${l.text}\n${l.summary ?? ""}`, 20).map((t) => t.term), sentences: noteSentences(l.summary ? `${l.text}\n${l.summary}` : l.text) }));
  const pool = [...new Set(per.flatMap((p) => p.terms))];
  const shuffle = <T,>(a: T[]): T[] => {
    const b = [...a];
    for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [b[i], b[j]] = [b[j]!, b[i]!]; }
    return b;
  };
  const cands: Array<{ id: string; sentence: string; term: string }> = [];
  for (const p of per) for (const s of p.sentences) {
    const term = p.terms.find((t) => termRe(t).test(s));
    if (term) cands.push({ id: p.l.id, sentence: s, term });
  }
  const out: StudyQuestion[] = [];
  const usedTerms = new Set<string>();
  for (const c of shuffle(cands)) {
    if (out.length >= count) break;
    if (usedTerms.has(c.term)) continue;
    const wrong = shuffle(pool.filter((t) => t !== c.term)).slice(0, 3);
    if (wrong.length < 3) continue;
    const options = shuffle([c.term, ...wrong]);
    const q = c.sentence.replace(termRe(c.term), (_m, pre: string, prefix: string) => `${pre}${prefix}_____`);
    usedTerms.add(c.term);
    out.push({ q, options, answer: options.indexOf(c.term), explain: c.sentence, lectureId: c.id });
  }
  return out;
}

/** Most characters of one lecture's part in the offline course summary, and of the whole summary. */
const OFFLINE_PART_MAX = 2500;
const OFFLINE_TOTAL_MAX = 120_000;

/**
 * The course summary with no model: one `## <lecture title>` topic per lecture that is not in it yet, holding that
 * lecture's own summary lines (or, with none, the extractive summary of its text), added after what is already
 * written. The model version stays the better one (it merges lectures by topic); this keeps a student with no model
 * from having nothing. Pure; the caller stores the result.
 * @param d the course's lectures and its summary so far
 * @param t the time to stamp (default now)
 * @returns the new summary, or null when no lecture has anything new to add
 */
export function offlineCourseSummary(d: Pick<StudyCourseData, "lectures" | "courseSummary">, t = Date.now()): StudyCourseSummary | null {
  const have = new Set(d.courseSummary?.lectureIds ?? []);
  const parts: string[] = [];
  const ids: string[] = [];
  for (const l of d.lectures) {
    if (have.has(l.id)) continue;
    const body = (l.summary?.trim() || extractiveSummary(l.text ?? "")).slice(0, OFFLINE_PART_MAX).trim();
    if (!body) continue;
    parts.push(`## ${l.title.trim() || "?"}\n${body}\n[${l.title.trim() || "?"}]`);
    ids.push(l.id);
  }
  if (!parts.length) return null;
  const text = [d.courseSummary?.text?.trim(), ...parts].filter(Boolean).join("\n\n").slice(0, OFFLINE_TOTAL_MAX);
  return { text, lectureIds: [...new Set([...(d.courseSummary?.lectureIds ?? []), ...ids])], t, offline: true };
}

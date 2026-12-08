/**
 * Grading of written answers (open and case questions) against a rubric: which key points of the model answer she
 * covered and which are missing, a 0 to 100 score and a short line of feedback. Pure functions, the same on the
 * computer and the phone. The model's rubric is parsed in study.ts (`parseRubric`); this file has the shared shape and
 * the rule-based fallback that runs when no chat model is available (or its reply cannot be read). The fallback only
 * counts key terms, so it is always labelled as such and never presented as a model's judgement.
 */
import type { StudyQuestion } from "./study.js";
import { keyWords, stemWith } from "./study-offline.js";

/** A graded written answer. */
export interface OpenGrade {
  /** 0 to 100: the share of the model answer's key points she covered. */
  score: number;
  /** Key points she covered (short texts). */
  covered: string[];
  /** Key points she missed or got wrong. */
  missing: string[];
  /** One or two short sentences to her, in the question's language. */
  feedback: string;
  /** Who graded: the chat model, or plain key-term rules (no model); the screen labels the second one. */
  source: "model" | "rules";
}

/** The most key points and the longest text of one point that a grade keeps (a model can run on). */
export const RUBRIC_MAX_POINTS = 8;
const POINT_MAX = 200;

/** Keeps a score in 0..100, as a whole number; anything that is not a number is 0. */
export function clampScore(n: unknown): number {
  const v = typeof n === "number" ? n : parseFloat(String(n ?? ""));
  return Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : 0;
}

/**
 * The mark of a score for the quiz total: 1 from 70, 0.5 from 35, else 0 (same scale as the older right/partly/wrong).
 * @param score 0 to 100
 */
export function gradeMark(score: number): 0 | 0.5 | 1 {
  return score >= 70 ? 1 : score >= 35 ? 0.5 : 0;
}

/**
 * The line shown under an answer: a mark, the score, the points covered and missing, the feedback, and for the rule
 * check a clear label.
 * @param g the grade
 * @param he Hebrew or English
 */
export function rubricLine(g: OpenGrade, he: boolean): string {
  const m = gradeMark(g.score);
  const head = m === 1 ? (he ? "✓ נכון" : "✓ Right") : m === 0.5 ? (he ? "◐ נכון בחלקו" : "◐ Partly right") : he ? "✗ לא בדיוק" : "✗ Not quite";
  const parts = [`${head} (${g.score}/100).`];
  if (g.feedback) parts.push(g.feedback);
  if (g.source === "rules") parts.push(he ? "בדיקה לפי מילות מפתח, בלי מודל." : "Key-term check, no model.");
  return parts.join(" ");
}

/** True when a word of the answer matches a key word: same stem, or a long shared start (plural, suffix, tense). */
function matches(word: string, key: string): boolean {
  if (word === key) return true;
  const n = Math.min(word.length, key.length);
  if (n < 5) return false;
  let i = 0;
  while (i < n && word[i] === key[i]) i++;
  return i >= Math.max(4, n - 2);
}

/** The pieces of a model answer to check one by one: its sentences, else its single key terms. */
function pointsOf(answer: string): string[] {
  const sentences = answer.split(/[.;!?\n]+/u).map((s) => s.trim()).filter((s) => keyWords(s).length > 0);
  return sentences.length >= 2 ? sentences.slice(0, RUBRIC_MAX_POINTS) : keyWords(answer).slice(0, RUBRIC_MAX_POINTS);
}

/**
 * Grades a written answer with no model: the model answer is split into points (its sentences, or its key terms when
 * it is one short sentence); a point counts as covered when at least half of its key words are in her answer
 * (Hebrew prefixes and simple endings tolerated). The lecture text only helps tell Hebrew prefixes from root letters.
 * It checks words, not meaning, so it says so in its feedback.
 * @param o the question (its `explain` is the model answer), her text, the lecture text for stemming, the language
 */
export function rulesGrade(o: { question: Pick<StudyQuestion, "explain">; text: string; lectureText?: string; he: boolean }): OpenGrade {
  const { he } = o;
  const points = pointsOf(o.question.explain);
  if (!points.length) return { score: 0, covered: [], missing: [], feedback: he ? "אין בתשובה לדוגמה מספיק מילות מפתח לבדיקה." : "The model answer has too few key words to check.", source: "rules" };
  const stem = stemWith(`${o.text}\n${o.question.explain}\n${o.lectureText ?? ""}`);
  const mine = keyWords(o.text, 200, stem);
  const covered: string[] = [];
  const missing: string[] = [];
  for (const p of points) {
    const keys = keyWords(p, 200, stem);
    const hit = keys.filter((k) => mine.some((w) => matches(w, k))).length;
    (keys.length && hit * 2 >= keys.length ? covered : missing).push(p.slice(0, POINT_MAX));
  }
  const score = Math.round((covered.length / points.length) * 100);
  const feedback = he
    ? `כיסית ${covered.length} מתוך ${points.length} נקודות. המערכת בודקת מילים, לא משמעות; כדאי להשוות לתשובה לדוגמה.`
    : `You covered ${covered.length} of ${points.length} points. This checks words, not meaning; compare with the model answer.`;
  return { score, covered, missing, feedback, source: "rules" };
}

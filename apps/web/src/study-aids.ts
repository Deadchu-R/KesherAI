/**
 * Visual aids and practical help for one lesson, made from the lesson's own text and terms by plain logic (no model,
 * nothing to download, so they appear at once on the computer, the phone and in the chat card): a concept map, a
 * timeline of dated sentences, formula and definition cards, and a "what to do next" checklist.
 */
import type { StudyTerm } from "@kesher/shared";

/** The most terms drawn on the concept map (more would not fit a 390 px screen). */
const MAX_NODES = 12;
const MAX_ITEMS = 8;
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** Splits lecture text into sentences, dropping the [mm:ss] marks of a transcript. */
export function splitSentences(text: string): string[] {
  return text
    .replace(/\[\d{1,2}:\d{2}(?::\d{2})?\]/g, " ")
    .split(/(?<=[.!?؟])\s+|\n+/)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter((s) => s.length >= 8);
}

/** One term on the concept map with the terms it shares sentences with (the strongest first). */
export interface ConceptNode {
  term: string;
  en?: string;
  /** How many sentences mention it. */
  mentions: number;
  /** Related terms, by the number of sentences that hold both. */
  links: { term: string; weight: number }[];
}

/** Whether a sentence mentions a term (its Hebrew or English name; English ignores case). */
function mentions(sentence: string, t: StudyTerm): boolean {
  const low = sentence.toLowerCase();
  return low.includes(t.term.toLowerCase()) || (!!t.en && t.en.length > 2 && low.includes(t.en.toLowerCase()));
}

/**
 * The concept map: each key term with the terms that appear in the same sentences. Terms never mentioned by the text
 * are left out, and the map is a list of hubs (not a drawing) so it reads the same on a phone and a wide screen.
 */
export function conceptMap(terms: StudyTerm[], text: string): ConceptNode[] {
  const sentences = splitSentences(text);
  const used = terms.filter((t) => t.term.trim()).slice(0, MAX_NODES * 2);
  const hits = used.map((t) => sentences.map((s) => mentions(s, t)));
  const nodes: ConceptNode[] = [];
  used.forEach((t, i) => {
    const count = hits[i]!.filter(Boolean).length;
    if (!count) return;
    const links: { term: string; weight: number }[] = [];
    used.forEach((o, j) => {
      if (j === i) return;
      const w = hits[i]!.reduce((n, h, k) => n + (h && hits[j]![k] ? 1 : 0), 0);
      if (w) links.push({ term: o.term, weight: w });
    });
    links.sort((a, b) => b.weight - a.weight);
    nodes.push({ term: t.term, ...(t.en ? { en: t.en } : {}), mentions: count, links: links.slice(0, 5) });
  });
  return nodes.sort((a, b) => b.links.length - a.links.length || b.mentions - a.mentions).slice(0, MAX_NODES);
}

/** One dated sentence on the timeline. */
export interface TimelineItem { year: number; text: string }

/** The sentences that name a year (1500-2099), oldest first, at most eight. */
export function timeline(text: string): TimelineItem[] {
  const out: TimelineItem[] = [];
  for (const s of splitSentences(text)) {
    const m = /(?<![\d.])(1[5-9]\d\d|20\d\d)(?![\d])/.exec(s);
    if (m) out.push({ year: Number(m[1]), text: cut(s, 160) });
  }
  return out.sort((a, b) => a.year - b.year).slice(0, MAX_ITEMS);
}

/** A formula line or a definition sentence, shown as a card. */
export interface FactCard { kind: "formula" | "definition"; text: string }

const FORMULA = /[\p{L}\d)\]]\s*=\s*[\p{L}\d(\-−]/u;
const DEFINITION = /(?:\s(?:הוא|היא|הם|הן|מוגדר[תים]?|מוגדרת)\s|\s(?:is defined as|is called|refers to|is the)\s)/i;

/**
 * Formula cards (lines with an equation) and definition cards (short "X is Y" sentences), formulas first. A term's
 * own explanation is not repeated here: it already shows in the Terms view.
 */
export function factCards(text: string): FactCard[] {
  const formulas: FactCard[] = [];
  const defs: FactCard[] = [];
  const seen = new Set<string>();
  for (const s of splitSentences(text)) {
    if (seen.has(s)) continue;
    seen.add(s);
    if (s.length <= 120 && FORMULA.test(s) && !/==|=>/.test(s)) formulas.push({ kind: "formula", text: s });
    else if (s.length <= 180 && DEFINITION.test(s)) defs.push({ kind: "definition", text: s });
  }
  return [...formulas.slice(0, MAX_ITEMS), ...defs.slice(0, MAX_ITEMS)].slice(0, MAX_ITEMS * 2);
}

/** The steps of "what to do next", in the order a student should take them. */
export type NextStep = "summarize" | "terms" | "notes" | "listen" | "cards" | "quiz";

/** What the lesson already has (from the lecture record). */
export interface LessonState { summary?: string; terms?: StudyTerm[]; notes?: string; audio?: string; cardCount?: number }

/**
 * The practical checklist for a lesson: each step with whether it is done. The first step not done is `next`, so the
 * page can highlight it; steps that cannot be known (a quiz taken) stay open until the student does them.
 */
export function nextSteps(s: LessonState): { steps: { id: NextStep; done: boolean }[]; next: NextStep | null } {
  const steps: { id: NextStep; done: boolean }[] = [
    { id: "summarize", done: !!s.summary },
    { id: "terms", done: (s.terms?.length ?? 0) > 0 && !!s.summary },
    { id: "notes", done: !!s.notes?.trim() },
    { id: "listen", done: !!s.audio },
    { id: "cards", done: (s.cardCount ?? 0) > 0 },
    { id: "quiz", done: false },
  ];
  return { steps, next: steps.find((x) => !x.done)?.id ?? null };
}

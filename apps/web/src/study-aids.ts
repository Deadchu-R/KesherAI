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

/** A term placed on the drawn concept graph (coordinates in a 0..size square). */
export interface GraphNode { term: string; x: number; y: number; mentions: number }
/** A line between two drawn terms; `weight` is how many sentences hold both (1..n), for the line's thickness. */
export interface GraphEdge { a: number; b: number; weight: number }

/**
 * Places the concept map's terms on a circle (the busiest first, from the top) and lists each link once, for the
 * drawn graph on wide screens. Pure geometry, so it is tested without a browser; the phone keeps the list.
 * @param nodes the map from `conceptMap`
 * @param size side of the square the graph is drawn in
 */
export function graphLayout(nodes: ConceptNode[], size = 600): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const r = size / 2 - Math.max(40, size * 0.1);
  const c = size / 2;
  const placed = nodes.map((n, i) => {
    const ang = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, nodes.length);
    return { term: n.term, x: Math.round(c + r * Math.cos(ang)), y: Math.round(c + r * Math.sin(ang)), mentions: n.mentions };
  });
  const index = new Map(nodes.map((n, i) => [n.term, i]));
  const seen = new Set<string>();
  const edges: GraphEdge[] = [];
  nodes.forEach((n, i) => {
    for (const l of n.links) {
      const j = index.get(l.term);
      if (j === undefined || j === i) continue;
      const key = i < j ? `${i}-${j}` : `${j}-${i}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({ a: Math.min(i, j), b: Math.max(i, j), weight: l.weight });
    }
  });
  return { nodes: placed, edges };
}

/** One term as a small card: its explanation and the first sentence of the lecture that uses it. */
export interface TermMiniCard { term: string; en?: string; explain: string; example?: string; mentions: number; kind: TermKind }

/** What a term is, for its little picture: an equation, a date, a series of steps, or a plain definition. */
export type TermKind = "formula" | "date" | "process" | "definition";

const YEAR = /(?<![\d.])(1[5-9]\d\d|20\d\d)(?!\d)/;
const PROCESS = /(?:תהליך|שלב|שלבים|מחזור|ואז|לאחר מכן|\b(?:process|step|steps|stage|stages|cycle|then|pathway|phase)\b)/i;

/**
 * The kind of a term, from its explanation and the sentence that uses it (plain rules, no model). An equation wins,
 * then a year, then process words; anything else is a definition.
 */
export function termKind(explain: string, example = ""): TermKind {
  const all = `${explain} ${example}`;
  if (FORMULA.test(all) && !/==|=>/.test(all)) return "formula";
  if (YEAR.test(all)) return "date";
  if (PROCESS.test(all)) return "process";
  return "definition";
}

/** Drawing instructions (24 x 24 box, stroke only) for the little picture of each kind of term. */
export const TERM_GLYPHS: Record<TermKind, string> = {
  formula: "M5 9h14M5 15h14",
  date: "M4 6h16v14H4zM4 11h16M8 3v4M16 3v4",
  process: "M3 12h5M10 12h4M16 12h5M7 8l4 4-4 4M17 8l4 4-4 4",
  definition: "M6 4h10l3 3v13H6zM9 11h7M9 15h7",
};

/**
 * A mini card for each key term: its explanation plus a sentence of the lecture where it appears (cut short), so the
 * student sees the term in context. Terms the text never mentions still get a card, without an example.
 */
export function termMiniCards(terms: StudyTerm[], text: string): TermMiniCard[] {
  const sentences = splitSentences(text);
  return terms
    .filter((t) => t.term.trim())
    .slice(0, MAX_NODES * 2)
    .map((t) => {
      const hits = sentences.filter((s) => mentions(s, t));
      return {
        term: t.term,
        ...(t.en ? { en: t.en } : {}),
        explain: cut(t.explain ?? "", 200),
        ...(hits[0] ? { example: cut(hits[0], 160) } : {}),
        mentions: hits.length,
        kind: termKind(t.explain ?? "", hits[0]),
      };
    });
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

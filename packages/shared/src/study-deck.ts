/**
 * A course's flashcard deck as a JSON file WITH its progress (each card's FSRS schedule and the review history), for a
 * backup or a move between the phone and the computer. Different from `shareCourse` (material only, cards start fresh).
 * Pure functions, shared by the phone page and the computer.
 */
import { STUDY_FORMATS, type StudyCard, type StudyReview } from "./study.js";

/** The deck file. */
export interface DeckFile {
  kind: "kesherai-deck";
  version: 1;
  name: string;
  cards: StudyCard[];
  reviews: StudyReview[];
}

const MAX_CARDS = 20_000;
const MAX_REVIEWS = 200_000;

/** A string cut to `n` characters (anything else becomes ""). */
const str = (v: unknown, n: number): string => (typeof v === "string" ? v.slice(0, n) : "");

/**
 * The deck as a file: every card with its schedule, and the reviews of those cards.
 * @param name the course name
 * @param cards the course's cards
 * @param reviews the course's reviews (those of other cards are left out)
 */
export function exportDeck(name: string, cards: StudyCard[], reviews: StudyReview[]): DeckFile {
  const ids = new Set(cards.map((c) => c.id));
  return { kind: "kesherai-deck", version: 1, name, cards, reviews: reviews.filter((r) => ids.has(r.cardId)) };
}

/** Whether a value is a valid date string. */
const okDate = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v));

/**
 * Reads a deck file, keeping only well-formed cards and reviews (sizes capped), or undefined when it is not a deck.
 * @param raw the parsed JSON
 */
export function parseDeck(raw: unknown): DeckFile | undefined {
  const f = raw as Partial<DeckFile> | undefined;
  if (!f || f.kind !== "kesherai-deck" || !Array.isArray(f.cards)) return undefined;
  const cards: StudyCard[] = [];
  for (const c of f.cards.slice(0, MAX_CARDS) as Array<Partial<StudyCard>>) {
    if (!c || typeof c.id !== "string" || !/^[\w-]{1,80}$/.test(c.id) || !str(c.front, 1) || !okDate(c.due)) continue;
    if (!c.fsrs || typeof c.fsrs !== "object" || JSON.stringify(c.fsrs).length > 2000) continue;
    cards.push({
      id: c.id, front: str(c.front, 4000), back: str(c.back, 8000),
      format: STUDY_FORMATS.includes(c.format as never) ? c.format! : "text",
      ...(c.kind ? { kind: str(c.kind, 40) } : {}),
      createdAt: Number(c.createdAt) || Date.now(), due: c.due, fsrs: JSON.parse(JSON.stringify(c.fsrs)) as Record<string, unknown>,
    });
  }
  const have = new Set(cards.map((c) => c.id));
  const reviews: StudyReview[] = [];
  for (const r of (Array.isArray(f.reviews) ? f.reviews : []).slice(0, MAX_REVIEWS) as Array<Partial<StudyReview>>) {
    if (!r || !have.has(r.cardId as string) || !Number.isFinite(r.t)) continue;
    reviews.push({
      cardId: r.cardId!, t: r.t!, rating: Math.min(4, Math.max(1, Math.round(Number(r.rating) || 3))),
      format: STUDY_FORMATS.includes(r.format as never) ? r.format! : "text", elapsedDays: Math.max(0, Number(r.elapsedDays) || 0),
      ...(r.kind ? { kind: str(r.kind, 40) } : {}), ...(typeof r.sure === "boolean" ? { sure: r.sure } : {}),
    });
  }
  return { kind: "kesherai-deck", version: 1, name: str(f.name, 120), cards, reviews };
}

/**
 * Adds a deck's cards (with their progress and reviews) to a course. A card whose front and back are already in the
 * course is skipped, so importing the same file twice, or one made from this course, changes nothing; every added card
 * gets a new id (its reviews follow it). Does not change its inputs.
 * @param cards the course's cards
 * @param reviews the course's reviews
 * @param deck a deck read by `parseDeck`
 * @param newId makes an id
 * @returns the new lists and how many cards were added or skipped
 */
export function mergeDeck(cards: StudyCard[], reviews: StudyReview[], deck: DeckFile, newId: () => string): { cards: StudyCard[]; reviews: StudyReview[]; added: number; skipped: number } {
  const have = new Set(cards.map((c) => `${c.front}\u0000${c.back}`));
  const ids = new Map<string, string>();
  const outCards = [...cards];
  let skipped = 0;
  for (const c of deck.cards) {
    const key = `${c.front}\u0000${c.back}`;
    if (have.has(key)) { skipped++; continue; }
    have.add(key);
    const id = newId();
    ids.set(c.id, id);
    outCards.push({ ...c, id });
  }
  const outReviews = [...reviews, ...deck.reviews.filter((r) => ids.has(r.cardId)).map((r) => ({ ...r, cardId: ids.get(r.cardId)! }))];
  return { cards: outCards, reviews: outReviews, added: ids.size, skipped };
}

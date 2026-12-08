/**
 * A course's flashcard deck as a JSON file WITH its progress (each card's FSRS schedule and the review history), for a
 * backup or a move between the phone and the computer. Different from `shareCourse` (material only, cards start fresh).
 * Pure functions, shared by the phone page and the computer.
 */
import { STUDY_FORMATS, type StudyCard, type StudyReview } from "./study.js";

/** One picture of a term (her own, shrunk), found again by the lecture's title and the term. */
export interface DeckPicture {
  lecture: string;
  /** The term, trimmed and lower-case (as the Aids tab keys it). */
  term: string;
  /** A small `data:image/...;base64,` URL. */
  url: string;
}

/** The deck file. */
export interface DeckFile {
  kind: "kesherai-deck";
  version: 1;
  name: string;
  cards: StudyCard[];
  reviews: StudyReview[];
  /** Her pictures of terms, only when she chose to include them (they are shrunk, so the file stays small). */
  termPictures?: DeckPicture[];
}

const MAX_CARDS = 20_000;
const MAX_REVIEWS = 200_000;
/** Most pictures in a file, and the longest data URL of one (about 60 KB: a picture shrunk to 220 px). */
export const MAX_DECK_PICTURES = 60;
const MAX_PICTURE_CHARS = 80_000;
const PICTURE_URL = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;

/** A string cut to `n` characters (anything else becomes ""). */
const str = (v: unknown, n: number): string => (typeof v === "string" ? v.slice(0, n) : "");

/**
 * Keeps the well-formed pictures of a list: a lecture title, a term, and a small image data URL (anything else, and
 * anything past `MAX_DECK_PICTURES`, is dropped).
 * @param raw the list to check (anything)
 */
export function cleanDeckPictures(raw: unknown): DeckPicture[] {
  if (!Array.isArray(raw)) return [];
  const out: DeckPicture[] = [];
  for (const p of raw as Array<Partial<DeckPicture> | null>) {
    if (out.length >= MAX_DECK_PICTURES) break;
    const term = str(p?.term, 200).trim().toLowerCase();
    const url = p?.url;
    if (term && typeof url === "string" && url.length <= MAX_PICTURE_CHARS && PICTURE_URL.test(url)) out.push({ lecture: str(p?.lecture, 200), term, url });
  }
  return out;
}

/**
 * The deck with her term pictures added (a copy); the same deck when there is none to add.
 * @param deck the deck from `exportDeck`
 * @param pictures her pictures, with the title of the lecture each belongs to
 */
export function withDeckPictures(deck: DeckFile, pictures: DeckPicture[]): DeckFile {
  const termPictures = cleanDeckPictures(pictures);
  return termPictures.length ? { ...deck, termPictures } : deck;
}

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
  const termPictures = cleanDeckPictures(f.termPictures);
  return { kind: "kesherai-deck", version: 1, name: str(f.name, 120), cards, reviews, ...(termPictures.length ? { termPictures } : {}) };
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

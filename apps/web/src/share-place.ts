/**
 * "Share → KesherAI" of a link or a caption: whether to offer "Save place", and the hand-off to the Travel page's Saved
 * places tab. Pure apart from what it is given, so the share handler's choice is tested alone.
 */
import { savePrefill, type PrefillStore, type TravelPrefill } from "./travel-prefill";

/** Apps and sites people share places from. */
const PLACE_HOSTS = /https?:\/\/(?:[\w-]+\.)*(?:instagram\.com|tiktok\.com|youtube\.com|youtu\.be|facebook\.com|fb\.watch|maps\.app\.goo\.gl|goo\.gl\/maps|maps\.google\.com|google\.com\/maps|tripadvisor\.[a-z.]+)/i;

/** The parts of a share this looks at. */
export interface SharedThing {
  text?: string;
  subject?: string;
  files?: readonly unknown[];
  action?: string;
}

/**
 * @returns The text to look for places in, when the share is a place-like link or caption (a social or maps link, or a
 *   caption with a 📍), else "". Files and widget or menu actions never are.
 */
export function placeShareText(s: SharedThing): string {
  if (s.action || s.files?.length || !s.text) return "";
  if (!PLACE_HOSTS.test(s.text) && !s.text.includes("📍")) return "";
  return s.subject && !s.text.includes(s.subject) ? `${s.subject}\n${s.text}` : s.text;
}

/**
 * Offers "Save place" for such a share and, on yes, hands the text to the Saved places tab. Nothing is searched or saved
 * until the person taps there.
 *
 * @param s - The share; `d`: the question, the storage and how to show the Travel page.
 * @returns True when the share was taken (the caller does nothing more with it).
 */
export function offerSavePlace(s: SharedThing, d: { ask: () => boolean; store: PrefillStore; open: () => void; now?: number }): boolean {
  const text = placeShareText(s);
  if (!text || !d.ask()) return false;
  const p: TravelPrefill = { tab: "places", places: { text } };
  savePrefill(p, d.store, d.now);
  d.open();
  return true;
}

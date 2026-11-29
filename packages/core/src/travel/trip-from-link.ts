/**
 * Travel T8: extracts places, dates and prices from a YouTube video or an article link the user pastes in the chat.
 * The model keeps the extracted places in the trip context; this module only reads and parses, never stores.
 *
 * Limits (no login, no cookies):
 * - YouTube transcript ≤ 200 KB, fetched from the public timed-text track (no API key).
 * - Article page ≤ 2 MB, plain text only.
 * - Timeout 15 s for either.
 * - http(s) only; other schemes are refused.
 */

import type { HttpFetch } from "./types.js";

/** One place found in the link. */
export interface TripPlace {
  name: string;
  city?: string;
  country?: string;
}

/** The structured result the travel surface can show. */
export interface TripFromLinkResult {
  url: string;
  kind: "youtube" | "article";
  summary: string;
  places: TripPlace[];
  dates: string[];
  prices: Array<{ amount: number; currency: string }>;
  order?: string[];
}

/** What the caller provides: a fetch function (fake in tests) and an optional clock. */
export interface TripFromLinkDeps {
  http: HttpFetch;
  now?: () => number;
}

const TIMEOUT_MS = 15_000;
const MAX_TRANSCRIPT_BYTES = 200 * 1024;
const MAX_PAGE_BYTES = 2 * 1024 * 1024;

/** @returns Whether a URL is http or https (no file:, ftp:, javascript:, etc.). */
function isHttp(url: string): boolean {
  try {
    const p = new URL(url).protocol;
    return p === "http:" || p === "https:";
  } catch {
    return false;
  }
}

/** @returns The YouTube video id from a watch, short or embed URL, or undefined. */
function youtubeId(url: string): string | undefined {
  try {
    const u = new URL(url);
    if (u.hostname === "youtu.be") return u.pathname.slice(1) || undefined;
    if (!/(^|\.)youtube\.com$/.test(u.hostname)) return undefined;
    if (u.pathname === "/watch") return u.searchParams.get("v") || undefined;
    if (u.pathname.startsWith("/shorts/")) return u.pathname.split("/")[2] || undefined;
    if (u.pathname.startsWith("/embed/")) return u.pathname.split("/")[2] || undefined;
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * Fetches the public English timed-text track of a YouTube video (no login, no API key).
 * Returns the plain text of the transcript, or undefined when there is none.
 */
async function youtubeTranscript(id: string, http: HttpFetch, signal: AbortSignal): Promise<string | undefined> {
  const infoUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;
  const info = await http(infoUrl, { signal });
  if (!info.ok) return undefined;
  const html = await info.text();
  // The player response JSON is embedded in the watch page as `var ytInitialPlayerResponse = {...};`.
  const m = /var\s+ytInitialPlayerResponse\s*=\s*(\{.+?\});\s*(?:var|<\/script>)/s.exec(html);
  if (!m) return undefined;
  let json: { captions?: { playerCaptionsTracklistRenderer?: { captionTracks?: Array<{ baseUrl: string; languageCode?: string }> } } };
  try {
    json = JSON.parse(m[1]!);
  } catch {
    return undefined;
  }
  const tracks = json.captions?.playerCaptionsTracklistRenderer?.captionTracks;
  if (!tracks?.length) return undefined;
  // Prefer English; fall back to the first track.
  const track = tracks.find((t) => t.languageCode === "en") ?? tracks[0]!;
  const res = await http(track.baseUrl, { signal });
  if (!res.ok) return undefined;
  const xml = await res.text();
  // Each <text> element holds one caption; strip tags and decode entities.
  const lines: string[] = [];
  for (const t of xml.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/gi)) {
    const raw = t[1]!.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
    const clean = raw.replace(/<[^>]+>/g, "").trim();
    if (clean) lines.push(clean);
  }
  return lines.join(" ");
}

/** Strips HTML tags and collapses whitespace to single spaces. */
function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** ISO dates (YYYY-MM-DD) found in text. */
function findDates(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/\b(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/g)) {
    out.add(`${m[1]}-${m[2]}-${m[3]}`);
  }
  return [...out].sort();
}

/** Currency amounts found in text (reuses the site-read pattern without importing it, to keep this module standalone). */
function findPrices(text: string): Array<{ amount: number; currency: string }> {
  const SIGNS: Record<string, string> = { "$": "USD", "US$": "USD", "€": "EUR", "£": "GBP", "₪": "ILS", NIS: "ILS", USD: "USD", EUR: "EUR", GBP: "GBP", ILS: "ILS" };
  const AMOUNT = String.raw`\d{1,3}(?:[,.\s]\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?`;
  const RE = new RegExp(String.raw`(US\$|\$|€|£|₪|USD|EUR|GBP|ILS|NIS)\s?(${AMOUNT})|(${AMOUNT})\s?(US\$|\$|€|£|₪|USD|EUR|GBP|ILS|NIS)`, "g");
  const out: Array<{ amount: number; currency: string }> = [];
  for (const m of text.matchAll(RE)) {
    const raw = (m[2] ?? m[3])!.replace(/[\u202f\s]/g, "");
    const dot = raw.lastIndexOf(".");
    const comma = raw.lastIndexOf(",");
    let n: string;
    if (dot >= 0 && comma >= 0) n = dot > comma ? raw.replace(/,/g, "") : raw.replace(/\./g, "").replace(",", ".");
    else if (comma >= 0) n = /^\d{1,3}(,\d{3})+$/.test(raw) ? raw.replace(/,/g, "") : raw.replace(",", ".");
    else if (dot >= 0) n = /^\d{1,3}(\.\d{3})+$/.test(raw) ? raw.replace(/\./g, "") : raw;
    else n = raw;
    const amount = Number(n);
    const currency = SIGNS[(m[1] ?? m[4])!];
    if (Number.isFinite(amount) && amount > 0 && currency) out.push({ amount, currency });
  }
  return out;
}

/**
 * A very small place extractor: capitalised two-to-four-word phrases that look like landmarks, cities or countries.
 * This is intentionally simple; the model refines the list when it keeps the places in the trip context.
 */
function findPlaces(text: string): TripPlace[] {
  const seen = new Set<string>();
  const out: TripPlace[] = [];
  // Match sequences of 2-4 capitalised words (at least 2 chars each), skipping common stop words.
  const STOP = new Set(["The", "And", "For", "With", "From", "Into", "Over", "Upon", "After", "Before", "Between", "During", "About", "This", "That", "These", "Those", "Your", "Their", "Our", "Its", "His", "Her", "New", "Old", "First", "Last", "Next", "Early", "Late", "High", "Low", "North", "South", "East", "West", "Central", "Grand", "Great", "Saint", "San", "Santa", "De", "La", "Le", "Les", "El", "Los", "Las", "Del", "Von", "Van", "Den", "Der"]);
  for (const m of text.matchAll(/\b([A-Z][a-z]{1,}(?:\s+[A-Z][a-z]{1,}){0,3})\b/g)) {
    const phrase = m[1]!.trim();
    const words = phrase.split(/\s+/);
    if (words.some((w) => STOP.has(w))) continue;
    if (phrase.length < 4 || phrase.length > 60) continue;
    const key = phrase.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name: phrase });
    if (out.length >= 12) break;
  }
  return out;
}

/** @returns A one-line summary of the text (first sentence or first 160 chars). */
function summarize(text: string): string {
  const s = text.trim();
  const end = s.search(/[.!?](\s|$)/);
  if (end > 0 && end < 200) return s.slice(0, end + 1);
  return s.slice(0, 160).trim() + (s.length > 160 ? "…" : "");
}

/**
 * Reads a YouTube video or an article link and extracts places, dates and prices.
 *
 * @param url - The link the user pasted.
 * @param deps - The fetch function (and optional clock).
 * @param signal - Cancellation.
 * @returns The structured result, or throws on invalid input or timeout.
 */
export async function tripFromLink(url: string, deps: TripFromLinkDeps, signal?: AbortSignal): Promise<TripFromLinkResult> {
  if (!isHttp(url)) throw new Error("Only http and https links are allowed.");
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const id = youtubeId(url);
  if (id) {
    const transcript = await youtubeTranscript(id, deps.http, combined);
    if (!transcript) throw new Error("Could not read the video's transcript (no captions or the page refused).");
    if (transcript.length > MAX_TRANSCRIPT_BYTES) throw new Error(`Transcript too large (${Math.round(transcript.length / 1024)} KB; limit ${MAX_TRANSCRIPT_BYTES / 1024} KB).`);
    const places = findPlaces(transcript);
    const dates = findDates(transcript);
    const prices = findPrices(transcript);
    return {
      url,
      kind: "youtube",
      summary: summarize(transcript),
      places,
      dates,
      prices,
      order: places.map((p) => p.name),
    };
  }
  const res = await deps.http(url, { signal: combined });
  if (!res.ok) throw new Error(`The page refused (HTTP ${res.status}).`);
  const body = await res.text();
  if (body.length > MAX_PAGE_BYTES) throw new Error(`Page too large (${Math.round(body.length / 1024)} KB; limit ${MAX_PAGE_BYTES / 1024} KB).`);
  const text = stripHtml(body);
  const places = findPlaces(text);
  const dates = findDates(text);
  const prices = findPrices(text);
  return {
    url,
    kind: "article",
    summary: summarize(text),
    places,
    dates,
    prices,
    order: places.map((p) => p.name),
  };
}

/** The short text the model reads after a successful extraction. */
export function tripFromLinkText(r: TripFromLinkResult): string {
  const lines: string[] = [];
  lines.push(`Read ${r.kind === "youtube" ? "YouTube video" : "article"}: ${r.url}`);
  lines.push(`Summary: ${r.summary}`);
  if (r.places.length) lines.push(`Places (${r.places.length}): ${r.places.map((p) => p.name + (p.city ? `, ${p.city}` : "") + (p.country ? `, ${p.country}` : "")).join("; ")}.`);
  else lines.push("No clear places found.");
  if (r.dates.length) lines.push(`Dates mentioned: ${r.dates.join(", ")}.`);
  if (r.prices.length) lines.push(`Prices mentioned: ${r.prices.map((p) => `${p.amount} ${p.currency}`).join(", ")}.`);
  if (r.order?.length) lines.push(`Suggested order: ${r.order.join(" → ")}.`);
  lines.push("Keep these places in the trip context; the user sees them in the travel card.");
  return lines.join("\n");
}
/**
 * Travel T8: read a YouTube video or an article from a link and pull out the places, dates and prices
 * the user mentioned, so the model can keep them in the trip context. No cookies, no login, http(s) only.
 */

/** A place pulled out of the link. */
export interface TripPlace {
  name: string;
  city?: string;
  country?: string;
}

/** What the tool returns to the chat surface and the model. */
export interface TripFromLinkResult {
  url: string;
  kind: "youtube" | "article";
  summary: string;
  places: TripPlace[];
  dates: string[];
  prices: string[];
  days?: string[];
}

/** Limits for the fetcher: transcript ≤ 200 KB, page ≤ 2 MB, timeout 15 s. */
export const TRIP_LINK_TIMEOUT_MS = 15_000;
export const TRIP_LINK_MAX_TRANSCRIPT_BYTES = 200 * 1024;
export const TRIP_LINK_MAX_PAGE_BYTES = 2 * 1024 * 1024;

/** What the tool needs from its host (the agent's fetch, or a fake in tests). */
export interface TripLinkFetcher {
  /** Fetch a URL with the given timeout; returns status, content-type and body as text. */
  fetch(url: string, timeoutMs: number): Promise<{ status: number; type: string; body: string }>;
}

const YOUTUBE_HOSTS = ["www.youtube.com", "youtube.com", "m.youtube.com", "youtu.be"];

/** @returns true when the URL is a YouTube video link. */
export function isYouTubeUrl(url: URL): boolean {
  return YOUTUBE_HOSTS.includes(url.hostname.toLowerCase());
}

/** Pulls the video id from a YouTube URL, or undefined when it does not look like one. */
export function youtubeVideoId(url: URL): string | undefined {
  if (url.hostname === "youtu.be") {
    const id = url.pathname.slice(1).split("/")[0].split("?")[0];
    return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : undefined;
  }
  const v = url.searchParams.get("v");
  if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return v;
  const parts = url.pathname.split("/");
  const embedIdx = parts.indexOf("embed");
  if (embedIdx >= 0 && parts[embedIdx + 1]) {
    const id = parts[embedIdx + 1].split("?")[0];
    if (/^[A-Za-z0-9_-]{11}$/.test(id)) return id;
  }
  return undefined;
}

/**
 * Reads YouTube's public timed-text track (no login, no cookies). The English track is preferred;
 * when there is none the first available language is used. Returns the plain text of the captions.
 *
 * @param videoId - The YouTube video id.
 * @param fetcher - The host's fetcher (real or fake).
 * @param signal - An abort signal.
 * @returns The transcript text, or undefined when no captions are available.
 */
export async function fetchYouTubeTranscript(videoId: string, fetcher: TripLinkFetcher, signal?: AbortSignal): Promise<string | undefined> {
  // The info page lists the caption tracks; it is public and small.
  const info = await fetcher.fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, TRIP_LINK_TIMEOUT_MS);
  if (signal?.aborted) throw new Error("Aborted.");
  if (info.status !== 200) return undefined;
  // Look for "captionTracks":[...] in the player response embedded in the page.
  const m = /"captionTracks"\s*:\s*(\[[^\]]+\])/.exec(info.body);
  if (!m) return undefined;
  let tracks: Array<{ baseUrl?: string; languageCode?: string }> = [];
  try {
    tracks = JSON.parse(m[1]);
  } catch {
    return undefined;
  }
  if (!tracks.length) return undefined;
  const en = tracks.find((t) => t.languageCode === "en") ?? tracks[0];
  if (!en.baseUrl) return undefined;
  const caps = await fetcher.fetch(en.baseUrl, TRIP_LINK_TIMEOUT_MS);
  if (signal?.aborted) throw new Error("Aborted.");
  if (caps.status !== 200) return undefined;
  if (Buffer.byteLength(caps.body, "utf8") > TRIP_LINK_MAX_TRANSCRIPT_BYTES) {
    throw new Error(`The transcript is too big (${Math.round(Buffer.byteLength(caps.body, "utf8") / 1024)} KB; limit ${TRIP_LINK_MAX_TRANSCRIPT_BYTES / 1024} KB).`);
  }
  // Timed text XML: <text start="...">...</text>. Strip tags and decode entities.
  const text = caps.body
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  return text || undefined;
}

/** Strips HTML to plain text, keeping only the main content when it is long enough. */
export function articleText(body: string, type: string): string {
  if (!/html/i.test(type)) return body.replace(/\s+/g, " ").trim();
  const core = /<(main|article)\b[^>]*>([\s\S]*?)<\/\1>/i.exec(body)?.[2];
  const clean = (s: string) => s.replace(/<(script|style|aside|form|button|select)[\s\S]*?<\/\1>/gi, " ");
  const main = core ? clean(core) : "";
  const text = main.length >= 400 ? main : clean(body);
  return text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

/** Very small extractor: finds place-like phrases ("X in Y", "X, Y") and date/price mentions. */
export function extractTripSignals(text: string): { places: TripPlace[]; dates: string[]; prices: string[]; days: string[] } {
  const places: TripPlace[] = [];
  const seen = new Set<string>();
  // "X in Y" or "X, Y" where both parts start with a capital letter (a rough heuristic for proper nouns).
  const placeRe = /\b([A-Z][A-Za-z'’\-]+(?:\s+[A-Z][A-Za-z'’\-]+)*)\s+(?:in|,)\s+([A-Z][A-Za-z'’\-]+(?:\s+[A-Z][A-Za-z'’\-]+)*)\b/g;
  for (const m of text.matchAll(placeRe)) {
    const name = m[1].trim();
    const loc = m[2].trim();
    if (name.length < 2 || loc.length < 2) continue;
    const key = `${name}|${loc}`;
    if (seen.has(key)) continue;
    seen.add(key);
    places.push({ name, city: loc });
    if (places.length >= 12) break;
  }
  // Dates: YYYY-MM-DD or DD/MM/YYYY or "Month DD".
  const iso = [...text.matchAll(/\b\d{4}-\d{2}-\d{2}\b/g)].map((m) => m[0]);
  const dmy = [...text.matchAll(/\b\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}\b/g)].map((m) => m[0]);
  const named = [...text.matchAll(/\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2}(?:st|nd|rd|th)?\b/gi)].map((m) => m[0]);
  const dates = [...new Set([...iso, ...dmy, ...named])].slice(0, 12);
  // Prices: $NNN, €NNN, ₪NNN, NNN USD/EUR/ILS.
  const priceRe = /(?:[$€£₪]\s?\d[\d.,]*|\d[\d.,]*\s?(?:USD|EUR|ILS|NIS))\b/gi;
  const prices = [...new Set([...text.matchAll(priceRe)].map((m) => m[0].trim()))].slice(0, 12);
  // Suggested days: "day 1", "first day", etc.
  const dayRe = /\b(?:day\s*\d+|first\s+day|second\s+day|third\s+day|יום\s*\d+)\b/gi;
  const days = [...new Set([...text.matchAll(dayRe)].map((m) => m[0].trim()))].slice(0, 8);
  return { places, dates, prices, days };
}

/** Builds the model-facing summary line from the extracted signals. */
export function tripSummary(kind: "youtube" | "article", places: TripPlace[], dates: string[], prices: string[]): string {
  const p = places.length ? `${places.length} place(s): ${places.slice(0, 3).map((x) => x.name + (x.city ? `, ${x.city}` : "")).join("; ")}${places.length > 3 ? "…" : ""}` : "no places found";
  const d = dates.length ? `dates: ${dates.slice(0, 3).join(", ")}` : "no dates";
  const pr = prices.length ? `prices: ${prices.slice(0, 3).join(", ")}` : "no prices";
  return `${kind === "youtube" ? "YouTube" : "Article"} → ${p}; ${d}; ${pr}.`;
}

/**
 * Runs the tool: validates the URL, fetches the transcript or page, extracts signals and returns
 * the surface data and the short text the model reads.
 *
 * @param rawUrl - The user-supplied URL.
 * @param fetcher - The host's fetcher.
 * @param signal - An abort signal.
 * @returns The result, or throws on bad input / network errors.
 */
export async function tripFromLink(rawUrl: string, fetcher: TripLinkFetcher, signal?: AbortSignal): Promise<TripFromLinkResult> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("That is not a valid URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Only http and https links are allowed.");
  }
  if (isYouTubeUrl(url)) {
    const id = youtubeVideoId(url);
    if (!id) throw new Error("Could not find a YouTube video id in that link.");
    const text = await fetchYouTubeTranscript(id, fetcher, signal);
    if (!text) throw new Error("No captions were found for this YouTube video (or they are private).");
    const sig = extractTripSignals(text);
    return {
      url: url.href,
      kind: "youtube",
      summary: tripSummary("youtube", sig.places, sig.dates, sig.prices),
      places: sig.places,
      dates: sig.dates,
      prices: sig.prices,
      days: sig.days,
    };
  }
  const res = await fetcher.fetch(url.href, TRIP_LINK_TIMEOUT_MS);
  if (signal?.aborted) throw new Error("Aborted.");
  if (res.status < 200 || res.status >= 300) throw new Error(`The page answered ${res.status}.`);
  if (Buffer.byteLength(res.body, "utf8") > TRIP_LINK_MAX_PAGE_BYTES) {
    throw new Error(`The page is too big (${Math.round(Buffer.byteLength(res.body, "utf8") / 1024)} KB; limit ${TRIP_LINK_MAX_PAGE_BYTES / 1024} KB).`);
  }
  const text = articleText(res.body, res.type);
  if (!text) throw new Error("The page has no readable text.");
  const sig = extractTripSignals(text);
  return {
    url: url.href,
    kind: "article",
    summary: tripSummary("article", sig.places, sig.dates, sig.prices),
    places: sig.places,
    dates: sig.dates,
    prices: sig.prices,
    days: sig.days,
  };
}
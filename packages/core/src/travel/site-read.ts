/**
 * Shared parts of the stays and tours searches (stays.ts, tours.ts): what a page read looks like, how the one page of a
 * results site is read at most once in a while, and the small parsers both extractors use. No network and no browser
 * here: the page comes from a `PrivateReader` the caller gives (the desktop app's private browser tab), so all of this
 * runs in tests on small fixtures.
 *
 * Rules kept here: one page per site per search, no login, no clicking, no follow-up pages; the same address is not
 * read again within {@link READ_COOLDOWN_MS}; an address on any other site than the expected one is never read or shown.
 */

/** A page as KesherAI's browser pane reads it (`readPage()` in apps/browser-extension/page.js). */
export interface PageRead {
  url: string;
  title: string;
  /** The visible text. */
  text: string;
  /** Links and buttons, one per line: `12: link "label" → https://…`. */
  elements: string[];
}

/** Reads one address in a fresh private browser session and closes it; undefined when that is not possible now. */
export type PrivateReader = (url: string, signal?: AbortSignal) => Promise<PageRead | undefined>;

/** The same address is not read again within this time (10 minutes): the answer of the last read is reused. */
export const READ_COOLDOWN_MS = 10 * 60_000;

/** A link of a page read. */
export interface PageLink {
  label: string;
  href: string;
}

/** @returns The links of a page read (`n: link "label" → href`), in page order. */
export function pageLinks(read: PageRead): PageLink[] {
  const out: PageLink[] = [];
  for (const line of read.elements) {
    const m = /^\d+: link "(.*)" → (\S+)$/.exec(line);
    if (m) out.push({ label: m[1]!, href: m[2]! });
  }
  return out;
}

/** @returns The non-empty trimmed lines of the page text. */
export function pageLines(text: string): string[] {
  return text.split(/\r?\n/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
}

/**
 * Whether an address is on one of the given sites (the site itself or a sub-domain, over https).
 *
 * @param url - The address.
 * @param hosts - Allowed registrable names, e.g. `["booking.com"]`.
 * @returns The normalized address, or undefined.
 */
export function onSite(url: string, hosts: readonly string[]): string | undefined {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" || u.username || u.password) return undefined;
    return hosts.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`)) ? u.href : undefined;
  } catch {
    return undefined;
  }
}

/** Currency signs and codes a page may show, as ISO codes. */
const SIGNS: Record<string, string> = { "$": "USD", "US$": "USD", "€": "EUR", "£": "GBP", "₪": "ILS", "NIS": "ILS", "USD": "USD", "EUR": "EUR", "GBP": "GBP", "ILS": "ILS" };
const AMOUNT = String.raw`\d{1,3}(?:[,.\s]\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?`;
/** Matches one amount with its sign or code (the same pattern {@link moneyIn} uses; global). */
export const PRICE_TEXT = new RegExp(String.raw`(US\$|\$|€|£|₪|USD|EUR|GBP|ILS|NIS)\s?(${AMOUNT})|(${AMOUNT})\s?(US\$|\$|€|£|₪|USD|EUR|GBP|ILS|NIS)`, "g");

/** One amount found in a line. */
export interface Money {
  amount: number;
  currency: string;
}

/**
 * @param s - Number text such as "1,234.50", "1.234,50", "1,234", "12,5" or "118".
 * @returns The number. With one kind of separator, exactly three digits after it (and 1-3 before) mean thousands.
 */
export function toNumber(s: string): number | undefined {
  const t = s.replace(/[\u202f\s]/g, "");
  const dot = t.lastIndexOf(".");
  const comma = t.lastIndexOf(",");
  let n: string;
  if (dot >= 0 && comma >= 0) n = dot > comma ? t.replace(/,/g, "") : t.replace(/\./g, "").replace(",", ".");
  else if (comma >= 0) n = /^\d{1,3}(,\d{3})+$/.test(t) ? t.replace(/,/g, "") : t.replace(",", ".");
  else if (dot >= 0) n = /^\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, "") : t;
  else n = t;
  const v = Number(n);
  return Number.isFinite(v) ? v : undefined;
}

/** @returns Every amount with a currency sign or code in a line, in order. */
export function moneyIn(line: string): Money[] {
  const out: Money[] = [];
  for (const m of line.matchAll(PRICE_TEXT)) {
    const amount = toNumber((m[2] ?? m[3])!);
    const currency = SIGNS[(m[1] ?? m[4])!];
    if (amount !== undefined && currency && amount > 0) out.push({ amount, currency });
  }
  return out;
}

/** @returns A rating 0-10 from a line like "Scored 8.9", "8,9" or "Rated 4.7 out of 5" (5-point ratings are doubled), else undefined. */
export function ratingIn(line: string): number | undefined {
  const five = /(\d(?:[.,]\d)?)\s*(?:\/|out of)\s*5\b/i.exec(line);
  if (five) return Math.round(Number(five[1]!.replace(",", ".")) * 20) / 10;
  const m = /^(?:(?:Scored|Rated|Rating|דירוג)\s*:?\s*)?(10|\d(?:[.,]\d)?)(?:\s*(?:\/\s*10)?)$/i.exec(line.trim());
  return m ? Number(m[1]!.replace(",", ".")) : undefined;
}

/** @returns The number of reviews from "(2,310 reviews)" / "2,310 ביקורות", else undefined. */
export function reviewsIn(line: string): number | undefined {
  const m = /([\d,.]+)\s*(?:reviews?|ratings?|ביקורות|חוות דעת)/i.exec(line);
  return m ? toNumber(m[1]!) : undefined;
}

/** @returns A distance in metres from "350 m from centre", "1.4 km from Colosseum" or "0.9 mi", else undefined. */
export function distanceIn(line: string): number | undefined {
  const m = /(\d+(?:[.,]\d+)?)\s?(km|m|mi|miles|ק"מ|ק״מ|מ'|מ׳)\b/i.exec(line);
  if (!m || !/(from|away|centre|center|מ)/i.test(line)) return undefined;
  const n = Number(m[1]!.replace(",", "."));
  const u = m[2]!.toLowerCase();
  return Math.round(u === "km" || u.startsWith("ק") ? n * 1000 : u === "mi" || u === "miles" ? n * 1609.34 : n);
}

/** @returns Whether a line says the stay or tour can be cancelled for free. */
export function freeCancelIn(line: string): boolean | undefined {
  if (/(no|non)[- ]?(free )?refundable|no free cancell?ation|ללא ביטול חינם/i.test(line)) return false;
  return /free cancell?ation|cancel(?:lation)? for free|ביטול חינם/i.test(line) ? true : undefined;
}

/**
 * Cuts the page text into one block of lines per item: from the line that holds an item's name up to the line before
 * the next item's name (at most `max` lines).
 *
 * @param lines - The page's lines.
 * @param names - The items' names (from their links), in page order.
 * @param max - The longest block.
 * @returns One entry per name that was found: its name, its own line and the block's lines after it.
 */
export function blocksFor(lines: readonly string[], names: readonly string[], max = 16): Array<{ name: string; block: string[] }> {
  const starts: Array<{ name: string; at: number }> = [];
  let from = 0;
  for (const raw of names) {
    const key = raw.slice(0, 40).toLowerCase();
    if (key.length < 3) continue;
    const at = lines.findIndex((l, i) => i >= from && l.toLowerCase().includes(key));
    if (at < 0) continue;
    starts.push({ name: raw, at });
    from = at + 1;
  }
  return starts.map((s, i) => ({ name: s.name, block: lines.slice(s.at + 1, Math.min(starts[i + 1]?.at ?? lines.length, s.at + 1 + max)) }));
}

/** Keeps the last answer per address for {@link READ_COOLDOWN_MS}, so a repeated ask does not read the site again. */
export class ReadCache<T> {
  private readonly map = new Map<string, { at: number; value: T }>();

  /** @param now - The clock, ms (tests). */
  constructor(private readonly now: () => number = Date.now) {}

  /** @returns The kept answer of an address, or undefined when there is none or it is older than the cooldown. */
  get(url: string): T | undefined {
    const e = this.map.get(url);
    return e && this.now() - e.at < READ_COOLDOWN_MS ? e.value : undefined;
  }

  /** Keeps an answer (at most 50 addresses). */
  set(url: string, value: T): void {
    if (this.map.size >= 50) this.map.delete(this.map.keys().next().value as string);
    this.map.set(url, { at: this.now(), value });
  }
}

/** @returns A short stable id from text (for card keys). */
export function shortId(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

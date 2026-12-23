/**
 * Price text and safe page addresses shared by every travel surface. Kept apart from flights-surface.ts so the stays,
 * tours, compare and best-option cards do not load the whole flights logic (surfaces-budget.test.ts).
 */
import type { SecondCurrency } from "./flights-surface";

/** How prices show: USD only, USD with the second currency small beside it, or only the second currency. */
export type CurrencyMode = "usd" | "both" | "second";

/**
 * One amount in a currency, per locale, without cents (compact "$12K" from 10,000 when `compact`).
 *
 * @param n - The amount.
 * @param currency - Its ISO code.
 * @param locale - "he" or "en".
 * @param compact - Shorten big amounts (the phone's calendar cells).
 * @returns The formatted amount.
 */
export function money(n: number, currency: string, locale: string, compact = false): string {
  const short = compact && Math.abs(n) >= 10_000;
  return new Intl.NumberFormat(locale === "he" ? "he-IL" : "en-US", { style: "currency", currency, currencyDisplay: "narrowSymbol", maximumFractionDigits: short ? 1 : 0, ...(short ? { notation: "compact" } : {}) }).format(n);
}

/**
 * A USD price as the currency toggle shows it: the main amount, and the second currency (small, beside it) in "both".
 * With no second currency (not asked, or no rate) it is always USD alone.
 *
 * @param usd - The price in USD.
 * @param mode - The toggle.
 * @param second - The second currency and its rate.
 * @param locale - "he" or "en".
 * @param compact - Shorten big amounts.
 * @returns `main`, and `sub` when the second currency shows beside it.
 */
export function priceText(usd: number, mode: CurrencyMode, second: SecondCurrency | null | undefined, locale: string, compact = false): { main: string; sub?: string } {
  if (!second || mode === "usd") return { main: money(usd, "USD", locale, compact) };
  const other = money(usd * second.rate, second.currency, locale, compact);
  return mode === "second" ? { main: other } : { main: money(usd, "USD", locale, compact), sub: other };
}

/** The only fare site whose pages the surface opens. */
export const AVIASALES = "https://www.aviasales.com/";

/** @returns The address when it is an https page on Aviasales, else undefined (an address from elsewhere never opens). */
export function safeFareUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.origin === "https://www.aviasales.com" ? u.href : undefined;
  } catch {
    return undefined;
  }
}

/** @returns The address when it is an https page on one of the flight sites KesherAI reads or on Aviasales, else undefined. */
export function safeFlightUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  const fare = safeFareUrl(url);
  if (fare) return fare;
  try {
    const u = new URL(url);
    const ok = ["google.com", "skyscanner.com", "skyscanner.net", "kayak.com"].some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
    return u.protocol === "https:" && ok && !u.username && !u.password ? u.href : undefined;
  } catch {
    return undefined;
  }
}

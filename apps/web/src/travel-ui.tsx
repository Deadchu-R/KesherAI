import { getLocale, he$ } from "./i18n";
import type { SecondCurrency } from "./flights-surface";
import { priceText, type CurrencyMode } from "./travel-price";
import { toast } from "./library";
import { openInBrowser, privateChoice } from "./open-in-browser";
import { openSurface } from "./ArtifactPanel";
import { PREFILL_EVENT, savePrefill, travelOpenTarget, type TravelPrefill } from "./travel-prefill";

/**
 * Small parts the stays and tours surfaces share (StaysSurface.tsx, ToursSurface.tsx): words in the interface language,
 * the "open the page" button text and action (private tab of KesherAI's browser on the computer, the site itself on the
 * phone and in remote), times and prices.
 */

/** @returns The Hebrew or the English text for the interface language. */
export const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** @returns The button text that opens a page: "Open in KesherAI's browser (private)" only where that is real; "Open on the site" on the phone and in remote. */
export const openLabel = () => (privateChoice() === "private" ? L("פתח בדפדפן של קשר (פרטי)", "Open in KesherAI's browser (private)") : L("פתח באתר", "Open on the site"));

/**
 * Opens a stay's, a tour's or a search page for the user to book himself (KesherAI never books or pays).
 *
 * @param url - An address the surface already checked (https, on the right site) or a maps search.
 */
export function openPage(url: string | undefined): void {
  if (!url) return void toast(L("אין קישור לדף הזה.", "This page has no link."));
  openInBrowser(url, { private: true }).then(
    (how) => how === undefined && toast(L("אין קישור לדף הזה.", "This page has no link.")),
    (e: Error) => toast(e.message),
  );
}

/**
 * The "Open in the Travel page" button of the flights, stays and tours panels: hands the search to the Travel page
 * (travel-prefill.ts), which opens on the same tab with the form filled; inside a chat it opens in the side panel,
 * elsewhere as the page. An icon only, so the panel's top bar never overflows on a 390 px phone. Not shown on the
 * Travel page itself (its own tabs already hold the search).
 *
 * @param props - `prefill`: the search to hand over.
 */
export function TravelPageButton({ prefill }: { prefill: TravelPrefill }) {
  if (location.hash === "#/travel") return null;
  const label = L("פתח בעמוד הטיולים, עם החיפוש הזה", "Open in the Travel page, with this search");
  return <button type="button" className="ghost" title={label} aria-label={label} onClick={() => openTravelPage(prefill)}>✈↗</button>;
}

/**
 * The "full compare view" button of the flights and stays panels: the Travel page's compare tab, with what this panel
 * knows filled in. An icon only, like {@link TravelPageButton}; not shown on the Travel page itself.
 *
 * @param props - `prefill`: the trip to hand over.
 */
export function TravelFullButton({ prefill }: { prefill: TravelPrefill }) {
  if (location.hash === "#/travel") return null;
  const label = L("השוואה מלאה: טיסות, תאריכים ולינה", "Full compare view: flights, dates and stays");
  return <button type="button" className="ghost" title={label} aria-label={label} onClick={() => openTravelPage(prefill)}>⇄</button>;
}

/**
 * Opens the Travel page with its form filled: in the chat's side panel inside a chat, else as the page itself.
 *
 * @param prefill - The tab and the fields to fill.
 */
export function openTravelPage(prefill: TravelPrefill): void {
  savePrefill(prefill, sessionStorage);
  const to = travelOpenTarget(location.hash);
  if ("panel" in to) openSurface(to.panel);
  else location.hash = to.hash;
  // A Travel page already open (in the panel) takes the new search too.
  window.dispatchEvent(new Event(PREFILL_EVENT));
}

/** @returns "12 min ago" in the interface language. */
export function agoText(ms: number): string {
  const min = Math.max(0, Math.round((Date.now() - ms) / 60_000));
  const rt = new Intl.RelativeTimeFormat(getLocale() === "he" ? "he" : "en", { numeric: "auto" });
  return min < 60 ? rt.format(-min, "minute") : min < 48 * 60 ? rt.format(-Math.round(min / 60), "hour") : rt.format(-Math.round(min / 1440), "day");
}

/** @returns "10 Mar" / "10 במרץ" for "YYYY-MM-DD". */
export function dayText(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? date : d.toLocaleDateString(getLocale() === "he" ? "he-IL" : "en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
}

/** A price with its second currency small beside it, each isolated for right-to-left text. */
export function Price({ usd, second }: { usd: number; second?: SecondCurrency | null }) {
  const mode: CurrencyMode = second ? "both" : "usd";
  const p = priceText(usd, mode, second, getLocale());
  return <><b><bdi>{p.main}</bdi></b>{p.sub && <small className="fl-sub"><bdi>{p.sub}</bdi></small>}</>;
}

/** The words that say why nothing was read, by the tool's `readNote`. */
export function readNoteText(note: string): string {
  switch (note) {
    case "no-browser": return L("הדפדפן הפרטי של קשר לא זמין כאן (רק במחשב), אז יש רק קישורי חיפוש. פתחו אותם בעצמכם.", "KesherAI's private browser is not available here (only on the computer), so there are search links only. Open them yourself.");
    case "blocked": return L("האתר לא הציג את תוצאות החיפוש לדפדפן הפרטי (בדיקת רובוט או שגיאה). יש קישורי חיפוש.", "The site would not show its results to the private browser (a robot check or an error). There are search links.");
    case "stopped": return L("החיפוש נעצר.", "The search was stopped.");
    case "error": return L("קריאת דף התוצאות נכשלה. יש קישורי חיפוש.", "Reading the results page failed. There are search links.");
    default: return L("לא נקראו תוצאות מהדף. יש קישורי חיפוש.", "No results could be read from the page. There are search links.");
  }
}

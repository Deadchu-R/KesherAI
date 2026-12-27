import { Suspense, lazy, useMemo, useState } from "react";
import { closePanel, openSurface } from "./ArtifactPanel";
import { durationParts, filterTours, mapsUrl, parseToursData, type TourCardData, type TourFilters, type ToursData } from "./tours-surface";
import { safeSiteUrl } from "./stays-surface";
import { getLocale } from "./i18n";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";
import { L, Price, TravelPageButton, agoText, dayText, openLabel, openPage, readNoteText } from "./travel-ui";
import { prefillFromTours } from "./travel-prefill";
import "./flights.css";
import "./travel-sites.css";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";

/** "☆ Save" (loaded on first use, like the stays panel's). */
const SaveTour = lazy(() => import("./SaveButton").then((m) => ({ default: m.SaveTour })));

/**
 * The tours chat surface (design boards TravelTours desktop + phone): a card in the message (city, number of tours, the
 * lowest price) and the panel with the organized tours (price per person, duration, meeting point, cancellation), the
 * list of places the model gave (free ones marked, each with a map link) and the sites' search links. The logic is in
 * tours-surface.ts. KesherAI never books.
 */

const SITE_NAME = { getyourguide: "GetYourGuide", viator: "Viator" } as const;

/** @returns The tours data an item keeps, parsed and checked once (undefined: not tours data). */
function useData(data: string | undefined): ToursData | undefined {
  return useMemo(() => {
    try {
      return data ? parseToursData(JSON.parse(data)) : undefined;
    } catch {
      return undefined;
    }
  }, [data]);
}

/** @returns "3 h" / "45 min" in the interface language. */
function hoursText(h: number): string {
  const p = durationParts(h);
  return p.minutes ? L(`${p.n} דק׳`, `${p.n} min`) : L(`${p.n} שעות`, `${p.n} h`);
}

/**
 * The card in the message: the city, how many tours and places, the lowest price.
 *
 * @param props - `item`: the tours item.
 */
export function ToursCard({ item }: SurfaceCardProps) {
  const d = useData(item.data);
  if (!d) return null;
  const low = d.tours.reduce<number | undefined>((a, t) => (t.price !== undefined && (a === undefined || t.price < a) ? t.price : a), undefined);
  return (
    <Card as="button" variant="bare" type="button" className="item-card fl-card" onClick={() => openSurface(item)} aria-label={`${L("פתיחה", "Open")}: ${L("סיורים", "Tours")} ${d.query.city}`}>
      <span className="item-card-icon" aria-hidden="true">🏛</span>
      <span className="item-card-text" dir="auto">
        <strong><bdi>{d.query.city}</bdi>{d.query.date ? <> · <bdi>{dayText(d.query.date)}</bdi></> : null}</strong>
        <small>
          {d.tours.length ? <>{L(`${d.tours.length} סיורים`, `${d.tours.length} tours`)}{low !== undefined && <> · {L("מ-", "from ")}<Price usd={low} second={d.second} /></>}</> : d.places.length ? L(`${d.places.length} מקומות`, `${d.places.length} places`) : L("קישורי חיפוש בלבד", "Search links only")}
        </small>
      </span>
      <span className="item-card-open">{L("פתיחה", "Open")} ›</span>
    </Card>
  );
}

/** One tour: name, stars, duration, meeting point, price per person, cancellation and the button that opens its page. */
function TourRow({ t, d }: { t: TourCardData; d: ToursData }) {
  return (
    <div className="fl-opt ts-stay">
      <div className="fl-row">
        <div className="fl-grow" dir="auto">
          <b><bdi>{t.name}</bdi></b>
          <div className="small muted">
            {t.rating !== undefined && <>★ <bdi>{t.rating}</bdi>{t.reviews !== undefined && <> (<bdi>{t.reviews.toLocaleString(getLocale() === "he" ? "he-IL" : "en-US")}</bdi>)</>}</>}
            {t.durationH !== undefined && <>{t.rating !== undefined ? " · " : ""}⏱ <bdi>{hoursText(t.durationH)}</bdi></>}
          </div>
          {t.meeting && <div className="small muted">📍 {L("נקודת מפגש", "Meeting point")}: <bdi>{t.meeting}</bdi></div>}
        </div>
        <div className="fl-pr">
          {t.price !== undefined ? <><Price usd={t.price} second={d.second} /><small className="fl-sub">{L("לאדם", "per person")}</small></> : <span className="muted small">{L("מחיר באתר", "price on the site")}</span>}
        </div>
      </div>
      <div className="fl-row">
        {t.freeCancel === true && <span className="fl-chip good">{L("ביטול חינם", "Free cancellation")}</span>}
        {t.freeCancel === false && <span className="fl-chip">{L("ללא ביטול חינם", "No free cancellation")}</span>}
      </div>
      <div className="fl-row">
        <Button className="fl-grow" onClick={() => openPage(safeSiteUrl(t.url, t.site))}>{openLabel()}</Button>
        <Suspense fallback={null}><SaveTour t={t} d={d} /></Suspense>
        <span className="small muted">{L("מקור", "Source")}: <bdi>{SITE_NAME[t.site]}</bdi></span>
      </div>
    </div>
  );
}

/**
 * The panel: the filter chips, the tours (cheapest first), the places list with map links, the sites' search links and
 * the notes.
 *
 * @param props - `item`: the tours item; `full` / `onFull`: full screen.
 */
export function ToursPanel({ item, full, onFull }: SurfacePanelProps) {
  const d = useData(item.data);
  const [f, setF] = useState<TourFilters>({ freeCancel: false });
  const list = useMemo(() => (d ? filterTours(d.tours, f) : []), [d, f]);
  if (!d) return <p className="muted small fl-body">{L("אין נתוני סיורים להצגה.", "No tours data to show.")}</p>;
  const limits = [undefined, 30, 60, 100] as const;
  return (
    <div className="fl-sf">
      <div className="artifact-bar">
        <button type="button" className="ghost artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</button>
        <strong className="grow" dir="auto">🏛 {L("סיורים ומקומות", "Tours and places")} · <bdi>{d.query.city}</bdi></strong>
        <TravelPageButton prefill={prefillFromTours(d.query)} />
        <button type="button" className="ghost artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</button>
        <button type="button" className="ghost artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</button>
      </div>
      <div className="fl-body" dir="auto">
        <h2><bdi>{d.query.city}</bdi>{d.query.interests.length > 0 && <> · <bdi>{d.query.interests.join(", ")}</bdi></>}</h2>
        {!d.read && <p className="fl-note small">{readNoteText(d.readNote)}</p>}
        {d.tours.length > 0 && (
          <>
            <h3>{L("סיורים מאורגנים", "Organized tours")}</h3>
            <div className="fl-row" role="group" aria-label={L("סינון", "Filter")}>
              <button type="button" className={`fl-chip${f.maxPrice !== undefined ? " on" : ""}`} onClick={() => setF((x) => ({ ...x, maxPrice: limits[(limits.indexOf(x.maxPrice as 30) + 1) % limits.length] }))}>{L("מחיר עד", "Price up to")} <bdi>{f.maxPrice !== undefined ? `$${f.maxPrice}` : L("הכל", "any")}</bdi></button>
              <button type="button" className={`fl-chip${f.freeCancel ? " on" : ""}`} aria-pressed={f.freeCancel} onClick={() => setF((x) => ({ ...x, freeCancel: !x.freeCancel }))}>{L("ביטול חינם", "Free cancellation")}</button>
              <button type="button" className={`fl-chip${f.maxHours !== undefined ? " on" : ""}`} aria-pressed={f.maxHours !== undefined} onClick={() => setF((x) => ({ ...x, maxHours: x.maxHours === undefined ? 3 : undefined }))}>{L("עד", "Up to")} <bdi>{L("3 שעות", "3 h")}</bdi></button>
            </div>
            {list.length ? list.map((t) => <TourRow key={t.id} t={t} d={d} />) : <p className="muted small">{L("אין סיורים שמתאימים לסינון הזה.", "No tours match this filter.")}</p>}
          </>
        )}
        {d.places.length > 0 && (
          <>
            <h3>{L("מקומות שכדאי להיות בהם", "Places worth being in")}</h3>
            {d.places.map((p, i) => (
              <div key={i} className="fl-leg" dir="auto">
                <div className="fl-grow">
                  <b><bdi>{p.name}</bdi></b> {p.free && <span className="fl-chip good">{L("חינם", "Free")}</span>}
                  {p.note && <div className="small muted"><bdi>{p.note}</bdi></div>}
                </div>
                <Button onClick={() => openPage(mapsUrl(p.name, d.query.city))}>{L("מפה", "Map")}</Button>
              </div>
            ))}
          </>
        )}
        <h3>{L("חיפוש באתרים", "Search on the sites")}</h3>
        <div className="fl-row">
          {d.links.map((l) => <button key={l.site} type="button" className="fl-grow" onClick={() => openPage(safeSiteUrl(l.url, l.site))}>{openLabel()} · <bdi>{SITE_NAME[l.site]}</bdi></button>)}
        </div>
        <p className="fl-note small">{L("KesherAI לא מזמין ולא מקליד פרטי תשלום. ההזמנה אצלכם, באתר עצמו.", "KesherAI never books or types payment details. The booking is yours, on the site.")}</p>
        <div className="fl-src small muted">
          {d.read && <span>{L("נקרא מהדף הראשון של כל אתר", "Read from the first page of each site")}{d.fetchedAt ? <> · <bdi>{agoText(d.fetchedAt)}</bdi></> : null}</span>}
          {d.second && <span><bdi dir="ltr">1 USD = {d.second.rate.toFixed(2)} {d.second.currency}</bdi> · ECB <bdi dir="ltr">{d.second.date}</bdi></span>}
          <span>{L("המחירים נקראו מרשימת האתר ועשויים להיות שונים בדף עצמו. השעות והמקומות הם הצעה, לא הזמנה.", "Prices are read from the site's list and may differ on its page. Places are suggestions, not bookings.")}</span>
        </div>
      </div>
    </div>
  );
}

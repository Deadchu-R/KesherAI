import { Suspense, lazy, useMemo, useState } from "react";
import { closePanel, openSurface } from "./ArtifactPanel";
import { distanceLabel, filterStays, lowestNight, parseStaysData, safeSiteUrl, stayMap, type StayCardData, type StayFilters, type StaysData } from "./stays-surface";
import { getLocale } from "./i18n";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";
import { L, Price, TravelFullButton, TravelPageButton, agoText, dayText, openLabel, openPage, readNoteText } from "./travel-ui";
import { prefillFromStays, prefillFull } from "./travel-prefill";
import "./flights.css";
import "./travel-sites.css";
import { Card } from "./ui/Look";

/**
 * The stays chat surface (design boards TravelStays desktop + phone): a card in the message (city, dates, cheapest night)
 * and the panel with filter chips (price, rating, private / dorm, free cancellation, near), the stay cards (hotel, hostel,
 * dorm: nearest / balanced / cheapest marked) and the search links. The logic is in stays-surface.ts. KesherAI never books:
 * the buttons open the site's page, in a private tab of KesherAI's browser on the computer, plainly on the phone.
 */

const SITE_NAME = { booking: "Booking", hostelworld: "Hostelworld", airbnb: "Airbnb", agoda: "Agoda", hotels: "Hotels.com" } as const;

/** "☆ Save", loaded on first use so this surface stays one lazy chunk (the Travel page shares the button). */
const SaveStay = lazy(() => import("./SaveButton").then((m) => ({ default: m.SaveStay })));

/** @returns The stays data an item keeps, parsed and checked once (undefined: not stays data). */
function useData(data: string | undefined): StaysData | undefined {
  return useMemo(() => {
    try {
      return data ? parseStaysData(JSON.parse(data)) : undefined;
    } catch {
      return undefined;
    }
  }, [data]);
}

/** @returns The words for a stay's kind. */
const kindText = (s: StayCardData) => (s.room === "dorm" ? L("מעונות", "Dorm") : s.kind === "hostel" ? L("הוסטל", "Hostel") : s.kind === "apartment" ? L("דירה", "Apartment") : L("מלון", "Hotel"));

/**
 * The card in the message: where, when, how many stays and the cheapest night (or "links only").
 *
 * @param props - `item`: the stays item.
 */
export function StaysCard({ item }: SurfaceCardProps) {
  const d = useData(item.data);
  if (!d) return null;
  const low = lowestNight(d.stays);
  return (
    <Card as="button" variant="bare" type="button" className="item-card fl-card" onClick={() => openSurface(item)} aria-label={`${L("פתיחה", "Open")}: ${L("לינה", "Stays")} ${d.query.city}`}>
      <span className="item-card-icon" aria-hidden="true">🛏</span>
      <span className="item-card-text" dir="auto">
        <strong><bdi>{d.query.city}</bdi> · <bdi>{dayText(d.query.checkin)} – {dayText(d.query.checkout)}</bdi></strong>
        <small>
          {d.stays.length ? <>{L(`${d.stays.length} אפשרויות`, `${d.stays.length} options`)}{low !== undefined && <> · {L("הכי זול", "cheapest")} <Price usd={low} second={d.second} /> {L("ללילה", "per night")}</>}</> : L("קישורי חיפוש בלבד", "Search links only")}
        </small>
      </span>
      <span className="item-card-open">{L("פתיחה", "Open")} ›</span>
    </Card>
  );
}

/** One stay: name and kind, rating, distance, price per night and total, cancellation, and the button that opens its page. */
export function StayRow({ s, d, pick }: { s: StayCardData; d: StaysData; pick?: "near" | "balanced" | "cheap" }) {
  const pickText = pick === "near" ? L("הכי קרוב", "Nearest") : pick === "balanced" ? L("איזון מחיר ומרחק", "Balance of price and distance") : pick === "cheap" ? L("הכי זול", "Cheapest") : "";
  return (
    <div className={`fl-opt ts-stay${pick ? " ts-pick" : ""}`}>
      {pickText && <span className="fl-chip acc ts-tag">{pickText}</span>}
      <div className="fl-row">
        <div className="fl-grow" dir="auto">
          <b><bdi>{s.name}</bdi></b> <span className="fl-chip">{kindText(s)}</span>
          <div className="small muted">
            {s.rating !== undefined && <>★ <bdi>{s.rating}</bdi>{s.reviews !== undefined && <> (<bdi>{s.reviews.toLocaleString(getLocale() === "he" ? "he-IL" : "en-US")}</bdi>)</>} · </>}
            {s.distanceM !== undefined ? <>📍 <bdi>{distanceLabel(s.distanceM)}</bdi>{d.query.near ? <> {L("מ", "from ")}<bdi>{d.query.near}</bdi></> : null}</> : s.distanceText ? <bdi>{s.distanceText}</bdi> : null}
          </div>
        </div>
        <div className="fl-pr">
          {s.perNight !== undefined ? <><Price usd={s.perNight} second={d.second} /><small className="fl-sub">{L("ללילה", "per night")}</small></> : <span className="muted small">{L("מחיר באתר", "price on the site")}</span>}
        </div>
      </div>
      <div className="fl-row">
        {s.total !== undefined && <span className="fl-chip">{L("סה״כ", "total")} <Price usd={s.total} second={d.second} /></span>}
        {s.freeCancel === true && <span className="fl-chip good">{L("ביטול חינם", "Free cancellation")}</span>}
        {s.freeCancel === false && <span className="fl-chip">{L("ללא ביטול חינם", "No free cancellation")}</span>}
        {s.room === "dorm" && <span className="fl-chip">{L("מעונות", "Dorm")}</span>}
        {s.room === "private" && <span className="fl-chip">{L("חדר פרטי", "Private room")}</span>}
      </div>
      <div className="fl-row">
        <button type="button" className="fl-grow" onClick={() => openPage(safeSiteUrl(s.url, s.site))}>{openLabel()}</button>
        <Suspense fallback={null}><SaveStay s={s} d={d} /></Suspense>
        <span className="small muted">{L("מקור", "Source")}: <bdi>{SITE_NAME[s.site]}</bdi></span>
      </div>
    </div>
  );
}

/**
 * The price-by-distance map: one dot per stay (distance from the named place across, price per night up; no street map,
 * because the sites' lists carry no coordinates). Tap a dot to see the stay under it and open its page. Plain SVG that
 * scales to the panel width, so it fits 390 px; the dots are buttons for keyboard and screen readers.
 *
 * @param props - `list`: the filtered stays; `d`: the data; `pickOf`: the marked pick of a stay.
 */
export function StayMap({ list, d, pickOf }: { list: StayCardData[]; d: StaysData; pickOf: (s: StayCardData) => string | undefined }) {
  const m = useMemo(() => stayMap(list), [list]);
  const [sel, setSel] = useState<string>();
  const W = 320, H = 200, L0 = 34, B0 = 22, T0 = 8, R0 = 10;
  const px = (x: number) => L0 + x * (W - L0 - R0);
  const py = (y: number) => H - B0 - y * (H - B0 - T0);
  const chosen = list.find((s) => s.id === sel && m.points.some((p) => p.id === s.id));
  return (
    <div className="ts-map">
      {m.points.length === 0 ? <p className="muted small">{L("אין לינה עם מחיר ומרחק להצגה במפה.", "No stay with both a price and a distance to put on the map.")}</p> : (
        <svg viewBox={`0 0 ${W} ${H}`} role="group" aria-label={L("מפת מחיר ומרחק", "Price and distance map")} className="ts-map-svg">
          <line x1={L0} y1={H - B0} x2={W - R0} y2={H - B0} className="ts-map-axis" />
          <line x1={L0} y1={T0} x2={L0} y2={H - B0} className="ts-map-axis" />
          <text x={L0} y={H - 6} className="ts-map-tick">0</text>
          <text x={W - R0} y={H - 6} textAnchor="end" className="ts-map-tick">{distanceLabel(m.maxM)}</text>
          <text x={L0 - 4} y={H - B0} textAnchor="end" className="ts-map-tick">$0</text>
          <text x={L0 - 4} y={T0 + 8} textAnchor="end" className="ts-map-tick">${m.maxUsd}</text>
          {m.points.map((p) => {
            const s = list.find((x) => x.id === p.id) as StayCardData;
            return (
              <circle key={p.id} cx={px(p.x)} cy={py(p.y)} r={sel === p.id ? 8 : 6} className={`ts-map-dot${pickOf(s) ? " pick" : ""}${sel === p.id ? " on" : ""}`} tabIndex={0} role="button"
                aria-label={`${s.name}, $${s.perNight}, ${distanceLabel(s.distanceM as number)}`} onClick={() => setSel(p.id)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setSel(p.id); } }} />
            );
          })}
        </svg>
      )}
      <p className="small muted">{L("קרוב וזול: בפינה השמאלית התחתונה.", "Near and cheap: the bottom-left corner.")}{d.query.near ? <> {L("המרחק מ", "Distance from ")}<bdi>{d.query.near}</bdi>.</> : null}{m.skipped > 0 && <> {L(`${m.skipped} בלי מחיר או מרחק: ברשימה.`, `${m.skipped} without a price or distance: in the list.`)}</>}</p>
      {chosen && <StayRow s={chosen} d={d} pick={pickOf(chosen) as "near" | "balanced" | "cheap" | undefined} />}
    </div>
  );
}

/**
 * The panel: filter chips, the stay cards in the ranked order (nearest, balance and cheapest marked), the sites' search
 * links and the notes (what was read, how long ago, the rate, "KesherAI never books").
 *
 * @param props - `item`: the stays item; `full` / `onFull`: full screen.
 */
export function StaysPanel({ item, full, onFull }: SurfacePanelProps) {
  const d = useData(item.data);
  const [f, setF] = useState<StayFilters>({ room: "all", freeCancel: false, nearOnly: false });
  const [asMap, setAsMap] = useState(false);
  const list = useMemo(() => (d ? filterStays(d.stays, f) : []), [d, f]);
  if (!d) return <p className="muted small fl-body">{L("אין נתוני לינה להצגה.", "No stays data to show.")}</p>;
  const set = (p: Partial<StayFilters>) => setF((x) => ({ ...x, ...p }));
  const pickOf = (s: StayCardData): "near" | "balanced" | "cheap" | undefined => {
    const i = d.stays.indexOf(s);
    return d.picks.near === i ? "near" : d.picks.balanced === i ? "balanced" : d.picks.cheap === i ? "cheap" : undefined;
  };
  const q = d.query;
  const limits = [undefined, 50, 100, 200] as const;
  return (
    <div className="fl-sf">
      <div className="artifact-bar">
        <button type="button" className="ghost artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</button>
        <strong className="grow" dir="auto">🛏 {L("לינה", "Stays")} · <bdi>{q.city}</bdi></strong>
        <TravelPageButton prefill={prefillFromStays(q)} />
        <TravelFullButton prefill={prefillFull({ city: q.city, depart: q.checkin, back: q.checkout, adults: q.guests })} />
        <button type="button" className="ghost artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</button>
        <button type="button" className="ghost artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</button>
      </div>
      <div className="fl-body" dir="auto">
        <h2><bdi>{q.city}</bdi>{q.near ? <> · {L("ליד", "near")} <bdi>{q.near}</bdi></> : q.area ? <> · <bdi>{q.area}</bdi></> : null}</h2>
        <p className="small muted"><bdi>{q.nights}</bdi> {L("לילות", "nights")} · <bdi>{dayText(q.checkin)} – {dayText(q.checkout)}</bdi> · <bdi>{q.guests}</bdi> {L("אורחים", "guests")}</p>
        {!d.read && <p className="fl-note small">{readNoteText(d.readNote)}</p>}
        {d.stays.length > 0 && (
          <div className="fl-row" role="group" aria-label={L("סינון", "Filter")}>
            <button type="button" className={`fl-chip${f.maxPrice !== undefined ? " on" : ""}`} onClick={() => set({ maxPrice: limits[(limits.indexOf(f.maxPrice as 50) + 1) % limits.length] })} aria-label={L("מחיר מרבי ללילה", "Highest price per night")}>{L("מחיר עד", "Price up to")} <bdi>{f.maxPrice !== undefined ? `$${f.maxPrice}` : L("הכל", "any")}</bdi></button>
            <button type="button" className={`fl-chip${f.minRating ? " on" : ""}`} aria-pressed={!!f.minRating} onClick={() => set({ minRating: f.minRating ? undefined : 8 })}>{L("דירוג", "Rating")} <bdi>8+</bdi></button>
            <button type="button" className={`fl-chip${f.room === "private" ? " on" : ""}`} aria-pressed={f.room === "private"} onClick={() => set({ room: f.room === "private" ? "all" : "private" })}>{L("חדר פרטי", "Private room")}</button>
            <button type="button" className={`fl-chip${f.room === "dorm" ? " on" : ""}`} aria-pressed={f.room === "dorm"} onClick={() => set({ room: f.room === "dorm" ? "all" : "dorm" })}>{L("מעונות", "Dorm")}</button>
            <button type="button" className={`fl-chip${f.freeCancel ? " on" : ""}`} aria-pressed={f.freeCancel} onClick={() => set({ freeCancel: !f.freeCancel })}>{L("ביטול חינם", "Free cancellation")}</button>
            <button type="button" className={`fl-chip${f.nearOnly ? " on" : ""}`} aria-pressed={f.nearOnly} onClick={() => set({ nearOnly: !f.nearOnly })}>{L("קרוב", "Near")} <bdi>≤ 1.5 km</bdi></button>
            <button type="button" className={`fl-chip${asMap ? " on" : ""}`} aria-pressed={asMap} onClick={() => setAsMap((v) => !v)}>🗺 {L("מפה", "Map")}</button>
          </div>
        )}
        {d.stays.length > 0 && asMap && <StayMap list={list} d={d} pickOf={pickOf} />}
        {d.stays.length > 0 && !asMap && (list.length ? list.map((s) => <StayRow key={s.id} s={s} d={d} pick={pickOf(s)} />) : <p className="muted small">{L("אין לינה שמתאימה לסינון הזה.", "No stays match this filter.")}</p>)}
        <h3>{L("חיפוש באתרים", "Search on the sites")}</h3>
        <div className="fl-row">
          {d.links.map((l) => <button key={l.site} type="button" className="fl-grow" onClick={() => openPage(safeSiteUrl(l.url, l.site))}>{openLabel()} · <bdi>{SITE_NAME[l.site]}</bdi></button>)}
        </div>
        <p className="fl-note small">{L("KesherAI לא מזמין ולא מקליד פרטי תשלום. הכפתור פותח את הדף באתר, וההזמנה אצלכם.", "KesherAI never books or types payment details. The button opens the page on the site; the booking is yours.")}</p>
        <div className="fl-src small muted">
          {d.read && <span>{L("נקרא מהדף הראשון של כל אתר", "Read from the first page of each site")}{d.fetchedAt ? <> · <bdi>{agoText(d.fetchedAt)}</bdi></> : null}</span>}
          {d.second && <span><bdi dir="ltr">1 USD = {d.second.rate.toFixed(2)} {d.second.currency}</bdi> · ECB <bdi dir="ltr">{d.second.date}</bdi>{d.second.stale ? ` · ${L("שער ישן", "old rate")}` : ""}</span>}
          {d.second === null && <span>{L("אין שער למטבע השני כרגע: רק דולרים.", "No rate for the second currency now: USD only.")}</span>}
          <span>{L("המחירים נקראו מרשימת האתר ועשויים להיות שונים בדף עצמו.", "Prices are read from the site's list and may differ on its page.")}</span>
        </div>
      </div>
    </div>
  );
}

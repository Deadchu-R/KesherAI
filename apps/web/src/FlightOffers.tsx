import { useEffect, useMemo, useRef, useState } from "react";
import { getLocale } from "./i18n";
import type { SecondCurrency } from "./flights-surface";
import {
  DAY_PARTS, SOURCE_NAMES, airlinesOf, alliancesOf, layoverCitiesOf, amountText, applyFilters, cardOf, detailsOf, filtersOn, longestHours, noFilters, sortRows,
  type DayPart, type FlightCard, type FlightFilters, type FlightRowData, type FlightRowsData, type SortBy,
  seatsOf,
} from "./flight-filters";
import { ALLIANCE_NAMES } from "./airline-alliances";
import { L, dayText, openLabel, openPage } from "./travel-ui";
import { SaveFlight } from "./SaveButton";
import { Segmented } from "./ui/Segmented";
import "./flights.css";
import "./flight-offers.css";
import { Button } from "./ui/Button.js";

/**
 * The flights found for set days, as cards with filters (design boards TravelFlightsFilters and TravelFlightCardDetails,
 * desktop + phone): chips and a slider that work with a thumb (direct only, up to N connections, longest total time,
 * parts of the day, airlines in and out, alliance, source, checked bag, layover length and city, the "adventurer" long-stopover
 * mode), an order (best, cheapest, fastest, fewest connections), and for each
 * option a card (airline, times, connections, flying time, price per person and for the group, source) that opens a
 * details sheet (legs, what the source does not say, where to open it). All of it runs on the rows already fetched, so
 * nothing needs the chat or the server again. KesherAI never books: the sheet's buttons open the source's page.
 * The logic is in flight-filters.ts.
 */

const PART_TEXT: Record<DayPart, () => string> = {
  morning: () => L("בוקר", "Morning"),
  afternoon: () => L("צהריים", "Afternoon"),
  evening: () => L("ערב", "Evening"),
  night: () => L("לילה", "Night"),
};
const SORT_TEXT: Record<SortBy, () => string> = {
  best: () => L("הכי משתלם", "Best"),
  cheapest: () => L("הכי זול", "Cheapest"),
  fastest: () => L("הכי מהיר", "Fastest"),
  fewest: () => L("הכי פחות עצירות", "Fewest stops"),
};

/** @returns "Direct" / "1 stop" in the interface language. */
const stopsText = (n: number): string => (n === 0 ? L("ישירה", "Direct") : n === 1 ? L("עצירה אחת", "1 stop") : L(`${n} עצירות`, `${n} stops`));

/** A price in the interface language with the second amount small beside it. */
function Amt({ a, second }: { a: FlightCard["person"]; second?: SecondCurrency | null }) {
  const t = amountText(a, second, getLocale());
  return <><b><bdi>{t.main}</bdi></b>{t.sub && <small className="fl-sub"><bdi>{t.sub}</bdi></small>}</>;
}

/** One card. */
function Card({ r, adults, second, tag, onOpen }: { r: FlightRowData; adults: number; second?: SecondCurrency | null; tag?: string; onOpen: () => void }) {
  const c = cardOf(r, adults);
  return (
    <button type="button" className="fo-card" onClick={onOpen} aria-haspopup="dialog">
      <span className="fo-top">
        <b className="fo-air" dir="auto"><bdi>{c.airline || L("חברה לא ידועה", "Airline not shown")}</bdi>{c.israeli ? " ★" : ""}</b>
        {tag && <span className="fl-chip acc fo-tag">{tag}</span>}
        <span className="fo-src small muted"><bdi>{SOURCE_NAMES[c.source] ?? c.source}</bdi></span>
      </span>
      <span className="fo-mid">
        <span className="fo-times" dir="ltr">{c.times || "—"}</span>
        <span className="small muted"><bdi>{stopsText(c.stops)}</bdi>{c.duration ? <> · <bdi dir="ltr">{c.duration}</bdi></> : null}</span>
        {c.backTimes && <span className="small muted">{L("חזרה", "Back")} <bdi dir="ltr">{c.backTimes}</bdi></span>}
        {c.via && <span className="small muted">{L("חיבור", "Via")} <bdi dir="ltr">{c.via}</bdi></span>}
      </span>
      {(c.stopover || c.bags !== undefined) && (
        <span className="fl-row fo-badges">
          {c.stopover && <span className="fl-chip acc">🏙 {L(`בונוס: ${c.stopover.hours} שעות ב-`, `Bonus: ${c.stopover.hours} h in `)}<bdi dir="ltr">{c.stopover.at}</bdi></span>}
          {c.bags !== undefined && <span className={`fl-chip${c.bags ? "" : " fo-out"}`}>🧳 {c.bags ? L("מזוודה כלולה", "Checked bag") : L("בלי מזוודה", "No checked bag")}</span>}
        </span>
      )}
      <span className="fo-price">
        <span><Amt a={c.person} second={second} /> <small className="muted">{L("לנוסע", "per person")}</small></span>
        {adults > 1 && <span className="small muted">{L(`ל-${adults} נוסעים`, `for ${adults} passengers`)}: <Amt a={c.group} second={second} /></span>}
      </span>
    </button>
  );
}

/** The details sheet of one option. */
function Sheet({ r, data, second, onClose }: { r: FlightRowData; data: FlightRowsData; second?: SecondCurrency | null; onClose: () => void }) {
  const d = detailsOf(r, data);
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onCloseRef.current();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const adults = seatsOf(data.query);
  const NOTE = {
    "layover-unknown": L("המקור לא מציג את אורך ההמתנה בחיבור ואת העיר: בדקו באתר.", "The source does not show how long the layover is or in which city: check on the site."),
    "bags-unknown": L("המקור לא אומר מה כלול במזוודות: בדקו באתר.", "The source does not say what bags are included: check on the site."),
    "per-person": L("המחיר הוא לנוסע, כפי שהמקור מציג.", "The price is per passenger, as the source shows it."),
    "group-total": L("המחיר הוא לכל הנוסעים יחד, כפי שהמקור נותן.", "The price is for all passengers together, as the source gives it."),
    "never-books": L("KesherAI לא מזמין ולא מקליד פרטי תשלום: הכפתורים פותחים את הדף באתר, וההזמנה אצלכם.", "KesherAI never books or types payment details: the buttons open the page on the site; the booking is yours."),
  } as const;
  return (
    <div className="fl-sheet-bg" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="fl-sheet" role="dialog" aria-modal="true" aria-labelledby="fo-sheet-title" dir="auto">
        <div className="fl-grab" aria-hidden="true" />
        <div className="fl-row">
          <h2 id="fo-sheet-title" className="fl-grow"><bdi>{d.card.airline || L("הטיסה", "The flight")}</bdi> · <bdi dir="ltr">{data.query.from} → {data.query.to}</bdi></h2>
          <Button ref={closeRef} type="button" className="ghost" aria-label={L("סגור", "Close")} onClick={onClose}>✕</Button>
        </div>
        {d.legs.map((l) => (
          <div key={l.label} className="fo-leg">
            <span className="fl-chip">{l.label === "out" ? L("הלוך", "Out") : L("חזור", "Back")}</span>
            <div className="fl-grow">
              <b dir="ltr">{l.depart ? (l.arrive ? `${l.depart} → ${l.arrive}` : l.depart) : "—"}</b>
              <div className="small muted"><bdi>{dayText(l.label === "out" ? data.query.depart : data.query.return ?? data.query.depart)}</bdi> · <bdi>{stopsText(l.stops)}</bdi>{l.duration ? <> · <bdi dir="ltr">{l.duration}</bdi></> : null}</div>
              {l.via.length > 0 && <div className="small muted">{L("המתנה ב-", "Waits in")} <bdi dir="ltr">{l.via.join(" · ")}</bdi></div>}
            </div>
          </div>
        ))}
        <div className="fo-prices">
          <span><Amt a={d.card.person} second={second} /> <small className="muted">{L("לנוסע", "per person")}</small></span>
          {adults > 1 && <span><Amt a={d.card.group} second={second} /> <small className="muted">{L(`ל-${adults} נוסעים`, `for ${adults} passengers`)}</small></span>}
          <span className="small muted">{L("מקור", "Source")}: <bdi>{SOURCE_NAMES[d.card.source] ?? d.card.source}</bdi></span>
          {d.card.bags !== undefined && <span className="small">🧳 {d.card.bags ? L("מזוודה לבטן כלולה לכל נוסע", "A checked bag is included for each passenger") : L("מזוודה לבטן לא כלולה", "No checked bag included")}</span>}
          {d.card.stopover && <span className="small">🏙 {L(`עצירה ארוכה: ${d.card.stopover.hours} שעות ב-`, `Long stopover: ${d.card.stopover.hours} h in `)}<bdi dir="ltr">{d.card.stopover.at}</bdi>{L(" — אפשר לצאת לעיר (בדקו ויזה).", " — time to see the city (check the visa).")}</span>}
        </div>
        <ul className="fo-notes small muted">{d.notes.map((n) => <li key={n}>{NOTE[n]}</li>)}</ul>
        <div className="fl-row">
          {d.links.map((l) => <button key={l.url} type="button" className="fl-grow" onClick={() => openPage(l.url)}>{openLabel()} · <bdi>{l.label}</bdi></button>)}
          <SaveFlight r={r} data={data} />
        </div>
      </div>
    </div>
  );
}

/**
 * The cards, their filters and their order.
 *
 * @param props - `data`: the search's data (parsed by `parseFlightRows`); `second`: the second currency, when asked.
 */
export function FlightOffers({ data, second }: { data: FlightRowsData; second?: SecondCurrency | null }) {
  const [f, setF] = useState<FlightFilters>(noFilters);
  const [by, setBy] = useState<SortBy>("best");
  const [open, setOpen] = useState<string>();
  const [more, setMore] = useState(false);
  const adults = seatsOf(data.query);
  const airlines = useMemo(() => airlinesOf(data.rows), [data.rows]);
  const alliances = useMemo(() => alliancesOf(data.rows), [data.rows]);
  const top = useMemo(() => longestHours(data.rows), [data.rows]);
  const cities = useMemo(() => layoverCitiesOf(data.rows), [data.rows]);
  const hasBags = data.rows.some((r) => r.bags !== undefined);
  const shown = useMemo(() => sortRows(applyFilters(data.rows, f), by), [data.rows, f, by]);
  const cheapest = useMemo(() => sortRows(shown, "cheapest")[0]?.id, [shown]);
  const set = (p: Partial<FlightFilters>) => setF((x) => ({ ...x, ...p }));
  const toggle = <T,>(list: T[], v: T): T[] => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  /** An airline chip has three states: off, only this one, leave this one out. */
  const airlineState = (name: string) => (f.include.includes(name) ? "in" : f.exclude.includes(name) ? "out" : "off");
  const cycle = (name: string) => {
    const s = airlineState(name);
    set({ include: s === "off" ? [...f.include, name] : f.include.filter((x) => x !== name), exclude: s === "in" ? [...f.exclude, name] : f.exclude.filter((x) => x !== name) });
  };
  /** A layover-city chip: off, connect only here, never here. */
  const viaState = (at: string) => (f.viaIn?.includes(at) ? "in" : f.viaOut?.includes(at) ? "out" : "off");
  const cycleVia = (at: string) => {
    const s = viaState(at);
    const inn = f.viaIn ?? [];
    const out = f.viaOut ?? [];
    set({ viaIn: s === "off" ? [...inn, at] : inn.filter((x) => x !== at), viaOut: s === "in" ? [...out, at] : out.filter((x) => x !== at) });
  };
  const hours = (v: string) => (v === "" ? undefined : Number(v));
  const sources = [...new Set(data.rows.map((r) => r.source))];
  const n = filtersOn(f);
  const sel = data.rows.find((r) => r.id === open);

  if (!data.rows.length) return <p className="muted small" dir="auto">{L("לא נמצאו טיסות בתאריכים האלה.", "No flights were found for these days.")}</p>;
  return (
    <section className="fo" aria-label={L("טיסות לתאריכים שבחרת", "Flights for your days")}>
      <div className="fl-row fo-sort">
        <Segmented kind="pressed" className="inline" aria-label={L("מיון", "Order")} value={by} onChange={setBy}
          options={(Object.keys(SORT_TEXT) as SortBy[]).map((k) => ({ id: k, label: SORT_TEXT[k]() }))} />
      </div>
      <div className="fl-row" role="group" aria-label={L("סינון", "Filters")}>
        <button type="button" className={`fl-chip${f.direct ? " on" : ""}`} aria-pressed={f.direct} onClick={() => set({ direct: !f.direct })}>{L("ישירות בלבד", "Direct only")}</button>
        {([1, 2] as const).map((k) => <button key={k} type="button" className={`fl-chip${!f.direct && f.maxStops === k ? " on" : ""}`} aria-pressed={!f.direct && f.maxStops === k} disabled={f.direct} onClick={() => set({ maxStops: f.maxStops === k ? undefined : k })}>{L(`עד ${k} עצירות`, `Up to ${k} stop${k > 1 ? "s" : ""}`)}</button>)}
        <button type="button" className={`fl-chip${f.adventurer ? " on" : ""}`} aria-pressed={!!f.adventurer} title={L("עצירה של 12–72 שעות בעיר אחת: ביקור בונוס", "A 12–72 h stopover in one city: a bonus visit")} onClick={() => set({ adventurer: !f.adventurer })}>🏙 {L("הרפתקן", "Adventurer")}</button>
        <button type="button" className={`fl-chip${f.bags ? " on" : ""}`} aria-pressed={!!f.bags} title={hasBags ? undefined : L("המקורות כאן לא אומרים מה כלול", "These sources do not say what is included")} onClick={() => set({ bags: !f.bags })}>🧳 {L("מזוודה כלולה", "Checked bag")}</button>
        <button type="button" className={`fl-chip${more ? " on" : ""}`} aria-expanded={more} onClick={() => setMore(!more)}>{L("עוד סינונים", "More filters")}{n ? <> · <bdi>{n}</bdi></> : null}</button>
        {n > 0 && <Button type="button" className="ghost" onClick={() => setF(noFilters())}>{L("נקה", "Clear")}</Button>}
      </div>
      {more && (
        <div className="fo-more">
          {top > 0 && (
            <label className="fo-slider">
              <span>{L("זמן טיסה כולל עד", "Total flying time up to")}: <b><bdi>{f.maxHours === undefined ? L("ללא הגבלה", "any") : `${f.maxHours} ${L("שעות", "h")}`}</bdi></b></span>
              <input type="range" min={1} max={top} step={1} value={f.maxHours ?? top} onChange={(e) => set({ maxHours: Number(e.target.value) >= top ? undefined : Number(e.target.value) })} aria-label={L("זמן טיסה מרבי בשעות", "Longest flying time in hours")} />
            </label>
          )}
          <div className="fl-row" role="group" aria-label={L("שעת יציאה", "Departure time")}>
            <span className="small muted fo-lab">{L("יציאה", "Leaves")}</span>
            {DAY_PARTS.map((p) => <button key={p} type="button" className={`fl-chip${f.departParts.includes(p) ? " on" : ""}`} aria-pressed={f.departParts.includes(p)} onClick={() => set({ departParts: toggle(f.departParts, p) })}>{PART_TEXT[p]()}</button>)}
          </div>
          <div className="fl-row" role="group" aria-label={L("שעת נחיתה", "Arrival time")}>
            <span className="small muted fo-lab">{L("נוחתת", "Arrives")}</span>
            {DAY_PARTS.map((p) => <button key={p} type="button" className={`fl-chip${f.arriveParts.includes(p) ? " on" : ""}`} aria-pressed={f.arriveParts.includes(p)} onClick={() => set({ arriveParts: toggle(f.arriveParts, p) })}>{PART_TEXT[p]()}</button>)}
          </div>
          <div className="fl-row" role="group" aria-label={L("אורך ההמתנה בחיבור", "Layover length")}>
            <span className="small muted fo-lab">{L("המתנה", "Layover")}</span>
            <label className="small">{L("לפחות", "at least")} <select value={f.layoverMin ?? ""} onChange={(e) => set({ layoverMin: hours(e.target.value) })}><option value="">—</option>{[1, 2, 3, 6, 12].map((h) => <option key={h} value={h}>{h} {L("ש׳", "h")}</option>)}</select></label>
            <label className="small">{L("לכל היותר", "at most")} <select value={f.layoverMax ?? ""} onChange={(e) => set({ layoverMax: hours(e.target.value) })}><option value="">—</option>{[2, 3, 4, 6, 12, 24].map((h) => <option key={h} value={h}>{h} {L("ש׳", "h")}</option>)}</select></label>
          </div>
          {cities.length > 0 && (
            <div className="fl-row" role="group" aria-label={L("עיר החיבור", "Layover city")}>
              <span className="small muted fo-lab">{L("דרך", "Via")}</span>
              {cities.map((c) => {
                const s = viaState(c.at);
                return <button key={c.at} type="button" className={`fl-chip${s === "in" ? " on" : ""}${s === "out" ? " fo-out" : ""}`} aria-pressed={s !== "off"} title={L("הקשה: רק דרך העיר הזו, שוב: לא דרכה", "Tap: only via this city, again: never via it")} onClick={() => cycleVia(c.at)}>{s === "out" ? "⊘ " : ""}<bdi dir="ltr">{c.at}</bdi> <bdi>{c.count}</bdi></button>;
              })}
            </div>
          )}
          {airlines.length > 1 && (
            <div className="fl-row" role="group" aria-label={L("חברות תעופה", "Airlines")}>
              <span className="small muted fo-lab">{L("חברות", "Airlines")}</span>
              {airlines.map((a) => {
                const s = airlineState(a.name);
                return <button key={a.name} type="button" className={`fl-chip${s === "in" ? " on" : ""}${s === "out" ? " fo-out" : ""}`} aria-pressed={s !== "off"} title={L("הקשה: רק החברה הזו, שוב: בלי החברה הזו", "Tap: only this airline, again: leave it out")} onClick={() => cycle(a.name)}>{s === "out" ? "⊘ " : ""}<bdi>{a.name}</bdi> <bdi>{a.count}</bdi></button>;
              })}
            </div>
          )}
          {alliances.length > 0 && (
            <div className="fl-row" role="group" aria-label={L("ברית תעופה", "Airline alliance")}>
              <span className="small muted fo-lab">{L("ברית", "Alliance")}</span>
              {alliances.map((a) => {
                const on = !!f.alliances?.includes(a.alliance);
                return <button key={a.alliance} type="button" className={`fl-chip${on ? " on" : ""}`} aria-pressed={on} title={L("רק טיסות שכל החברות בהן באותה ברית (נקודות ומעמד)", "Only trips where every airline is in this alliance (miles and status)")} onClick={() => set({ alliances: toggle(f.alliances ?? [], a.alliance) })}><bdi dir="ltr">{ALLIANCE_NAMES[a.alliance]}</bdi> <bdi>{a.count}</bdi></button>;
              })}
            </div>
          )}
          {sources.length > 1 && (
            <div className="fl-row" role="group" aria-label={L("מקורות", "Sources")}>
              <span className="small muted fo-lab">{L("מקור", "Source")}</span>
              {sources.map((s) => <button key={s} type="button" className={`fl-chip${f.sources.includes(s) ? " on" : ""}`} aria-pressed={f.sources.includes(s)} onClick={() => set({ sources: toggle(f.sources, s) })}><bdi>{SOURCE_NAMES[s] ?? s}</bdi></button>)}
            </div>
          )}
        </div>
      )}
      {f.adventurer && <p className="small muted">{L("מצב הרפתקן: רק טיסות שהמקור אומר שיש בהן עצירה של 12–72 שעות בעיר אחת. עוד אפשרויות כאלה ב\"כרטיסים נפרדים\" למטה.", "Adventurer mode: only flights whose source says they stop 12–72 h in one city. More of these under \"Split tickets\" below.")}</p>}
      <p className="small muted" role="status" aria-live="polite"><bdi>{shown.length}</bdi> {L("מתוך", "of")} <bdi>{data.rows.length}</bdi> {L("אפשרויות", "options")}</p>
      {shown.length ? (
        <div className="fo-list">{shown.map((r, i) => <div key={r.id} className="fo-item"><Card r={r} adults={adults} second={second} tag={by === "best" && i === 0 ? L("הכי משתלם", "Best") : r.id === cheapest && by !== "cheapest" ? L("הכי זול", "Cheapest") : by === "cheapest" && i === 0 ? L("הכי זול", "Cheapest") : undefined} onOpen={() => setOpen(r.id)} /><SaveFlight r={r} data={data} /></div>)}</div>
      ) : (
        <p className="muted small">{L("אין אפשרות שמתאימה לסינון הזה.", "No option matches these filters.")}</p>
      )}
      <p className="small muted">{L("מחירי האתרים הם כפי שהאתר מציג (בדרך כלל לנוסע); מחירי חברות התעופה הם לכל הנוסעים. המחיר האמיתי באתר.", "Site prices are as the site shows them (usually per passenger); airline API prices are for all passengers. The site has the real price.")}</p>
      {sel && <Sheet r={sel} data={data} second={second} onClose={() => setOpen(undefined)} />}
    </section>
  );
}

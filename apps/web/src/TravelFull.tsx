import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, ApiError } from "./api";
import { FlightGridView } from "./FlightGridView";
import { FlightOffers } from "./FlightOffers";
import { parseFlightRows, secondFrom } from "./flight-filters";
import { parseGrid } from "./flights-surface";
import { StayMap, StayRow } from "./StaysSurface";
import { filterStays, parseStaysData, safeSiteUrl, type StayCardData, type StaysData } from "./stays-surface";
import { buildFull, fullFiltersOn, fullFlightRows, fullStayFilters, noFullFilters, type FullFilters, type FullForm } from "./travel-full";
import { today } from "./travel-page";
import { L, openPage, readNoteText } from "./travel-ui";
import "./flights.css";
import "./travel-sites.css";

/**
 * The full compare view (Travel page, tab "full"): the flight list, the date grid and the stay list of one trip behind
 * one filter bar. Columns on the computer; List / Dates / Map tabs and a filter bottom sheet on the phone. The Map is
 * today's price-by-distance chart (no street map yet). It uses the chat's own searches, and booking opens the site.
 */

type View = "list" | "dates" | "map";
interface Found { surface?: { data: unknown }; output: string }
type Part<T> = { s: "idle" | "busy" } | { s: "done"; data: T | undefined; text: string } | { s: "error"; message: string };

const VIEWS: Array<[View, () => string]> = [["list", () => L("רשימה", "List")], ["dates", () => L("תאריכים", "Dates")], ["map", () => L("מפה", "Map")]];

/** The filter bar's controls (inline on the computer, inside the sheet on the phone). */
function Filters({ f, set }: { f: FullFilters; set: (p: Partial<FullFilters>) => void }) {
  const chip = (on: boolean, label: string, toggle: () => void) => <button type="button" className={`fl-chip${on ? " on" : ""}`} aria-pressed={on} onClick={toggle}>{label}</button>;
  return (
    <div className="fl-row" role="group" aria-label={L("סינון", "Filter")}>
      {chip(f.directOnly, L("טיסות ישירות", "Direct flights"), () => set({ directOnly: !f.directOnly }))}
      {[50, 100, 200].map((n) => <button key={n} type="button" className={`fl-chip${f.maxNight === n ? " on" : ""}`} aria-pressed={f.maxNight === n} onClick={() => set({ maxNight: f.maxNight === n ? undefined : n })}>{L("לילה עד", "Night up to")} <bdi>${n}</bdi></button>)}
      {chip(f.goodRating, L("דירוג 8+", "Rating 8+"), () => set({ goodRating: !f.goodRating }))}
      {chip(f.freeCancel, L("ביטול חינם", "Free cancellation"), () => set({ freeCancel: !f.freeCancel }))}
    </div>
  );
}

/**
 * The view.
 *
 * @param props - `origin`: the home airport; `init`: a form handed over from a flights or stays panel.
 */
export function TravelFull({ origin, init }: { origin: string; init?: Partial<FullForm> }) {
  const [form, setForm] = useState<FullForm>({ from: "", to: "", depart: "", back: "", city: "", adults: 2, ...init });
  const [filters, setFilters] = useState<FullFilters>(noFullFilters);
  const [view, setView] = useState<View>("list");
  const [sheet, setSheet] = useState(false);
  const [err, setErr] = useState("");
  const [flights, setFlights] = useState<Part<ReturnType<typeof parseFlightRows>>>({ s: "idle" });
  const [stays, setStays] = useState<Part<StaysData>>({ s: "idle" });
  const seq = useRef(0);
  const set = (p: Partial<FullForm>) => setForm((x) => ({ ...x, ...p }));
  const setF = (p: Partial<FullFilters>) => setFilters((x) => ({ ...x, ...p }));
  useEffect(() => {
    if (!sheet) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setSheet(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sheet]);
  /** One search; an older answer that arrives late is dropped. */
  const ask = async <T,>(tab: string, body: unknown, mine: number, parse: (raw: unknown) => T | undefined, put: (p: Part<T>) => void) => {
    put({ s: "busy" });
    try {
      const r = await api<Found>(`/api/travel/search/${tab}`, { method: "POST", body });
      if (mine === seq.current) put({ s: "done", data: parse(r.surface?.data), text: r.output });
    } catch (e) {
      if (mine === seq.current) put({ s: "error", message: e instanceof ApiError && e.code === "no-key" ? L("חסר מפתח: הגדרות › נסיעות.", "A key is missing: Settings › Travel.") : (e as Error).message });
    }
  };
  const run = (trip: FullForm) => {
    const b = buildFull(trip, origin);
    setErr(b.ok ? "" : L("בדקו את שדות התעופה (3 אותיות) ואת התאריכים.", "Check the airport codes (3 letters) and the dates."));
    if (!b.ok) return;
    const mine = ++seq.current;
    void ask("flights", b.body.flights, mine, parseFlightRows, setFlights);
    if (b.body.stays) void ask("stays", b.body.stays, mine, parseStaysData, setStays);
    else setStays({ s: "idle" });
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    run(form);
  };
  const rows = flights.s === "done" ? flights.data : undefined;
  const second = rows ? secondFrom(rows.rows) : undefined;
  const grid = rows ? parseGrid(rows.grid) : undefined;
  const stayData = stays.s === "done" ? stays.data : undefined;
  const list: StayCardData[] = stayData ? filterStays(stayData.stays, fullStayFilters(filters)) : [];
  const pickOf = (s: StayCardData): "near" | "balanced" | "cheap" | undefined => {
    const i = stayData?.stays.indexOf(s);
    return stayData?.picks.near === i ? "near" : stayData?.picks.balanced === i ? "balanced" : stayData?.picks.cheap === i ? "cheap" : undefined;
  };
  const status = <T,>(p: Part<T>) => (p.s === "busy" ? <p className="muted small" role="status">{L("מחפש…", "Searching…")}</p> : p.s === "error" ? <p className="travel-err small" role="alert" dir="auto">{p.message}</p> : null);
  const started = flights.s !== "idle";
  const field = (label: string, key: "from" | "to" | "depart" | "back" | "city", type = "text", placeholder = "") => (
    <label className="travel-field"><span>{label}</span><input type={type} dir={key === "city" ? "auto" : "ltr"} value={form[key]} placeholder={placeholder} maxLength={key === "from" || key === "to" ? 3 : 60} min={type === "date" ? (key === "back" && form.depart) || today() : undefined} onChange={(e) => set({ [key]: e.target.value })} /></label>
  );
  return (
    <div className="travel-form tfull" data-view={view}>
      <form className="travel-form" onSubmit={submit} noValidate>
        <div className="travel-grid">
          {field(L("מ-", "From"), "from", "text", origin || "TLV")}
          {field(L("אל", "To"), "to", "text", "ROM")}
          {field(L("יציאה", "Depart"), "depart", "date")}
          {field(L("חזרה", "Return"), "back", "date")}
          {field(L("עיר לינה", "City to stay in"), "city")}
          <label className="travel-field"><span>{L("מבוגרים", "Adults")}</span><input type="number" min={1} max={9} inputMode="numeric" value={form.adults} onChange={(e) => set({ adults: Number(e.target.value) })} /></label>
        </div>
        {err && <p className="travel-err small" role="alert">{err}</p>}
        <button type="submit" className="primary travel-go" disabled={flights.s === "busy" || stays.s === "busy"}>⇄ {L("השווה", "Compare")}</button>
      </form>
      {started && (
        <>
          <div className="tfull-wide"><Filters f={filters} set={setF} /></div>
          <div className="tfull-narrow fl-row">
            <span className="fl-seg fl-grow" role="group" aria-label={L("תצוגה", "View")}>
              {VIEWS.map(([v, label]) => <button key={v} type="button" className={view === v ? "on" : ""} aria-pressed={view === v} onClick={() => setView(v)}>{label()}</button>)}
            </span>
            <button type="button" aria-haspopup="dialog" onClick={() => setSheet(true)}>{L("סינון", "Filters")}{fullFiltersOn(filters) ? ` · ${fullFiltersOn(filters)}` : ""}</button>
          </div>
          <div className="tfull-body">
            <section className="tfull-dates" data-part="dates">
              <h3>{L("טבלת תאריכים", "Date grid")}</h3>
              {status(flights)}
              {grid && rows ? <FlightGridView grid={grid} from={rows.query.from} to={rows.query.to} second={second} onPick={(depart, back) => { const next = { ...form, depart, back }; setForm(next); run(next); }} /> : flights.s === "done" && <p className="muted small">{L("טבלת תאריכים יש לטיסת הלוך-חזור עם מחירים.", "A date grid needs a return trip with prices.")}</p>}
            </section>
            <section data-part="list">
              <h3>✈ {L("טיסות", "Flights")}</h3>
              {status(flights)}
              {rows ? <FlightOffers data={{ ...rows, rows: fullFlightRows(rows.rows, filters) }} second={second} /> : flights.s === "done" && <pre className="travel-plain" dir="auto">{flights.text}</pre>}
            </section>
            <section data-part="list">
              <h3>🛏 {L("לינה", "Stays")}</h3>
              {status(stays)}
              {stays.s === "idle" && <p className="muted small">{L("לחיפוש לינה צריך עיר ותאריך חזרה.", "Stays need a city and a return date.")}</p>}
              {stayData && !stayData.read && <p className="fl-note small">{readNoteText(stayData.readNote)}</p>}
              {stayData && stayData.stays.length > 0 && !list.length && <p className="muted small">{L("אין לינה שמתאימה לסינון הזה.", "No stays match this filter.")}</p>}
              {stayData && list.map((s) => <StayRow key={s.id} s={s} d={stayData} pick={pickOf(s)} />)}
              {stayData && <div className="fl-row">{stayData.links.map((l) => <button key={l.site} type="button" className="fl-grow" onClick={() => openPage(safeSiteUrl(l.url, l.site))}><bdi>{l.site}</bdi></button>)}</div>}
            </section>
            <section className="tfull-map" data-part="map">
              <h3>{L("מפה: מחיר ומרחק", "Map: price and distance")}</h3>
              {stayData && stayData.stays.length > 0 ? <StayMap list={list} d={stayData} pickOf={pickOf} /> : <p className="muted small">{L("המפה מופיעה אחרי שיש תוצאות לינה.", "The map appears once there are stays.")}</p>}
            </section>
          </div>
          <p className="fl-note small">{L("KesherAI לא מזמין ולא מקליד פרטי תשלום. ההזמנה באתר עצמו.", "KesherAI never books or types payment details. Booking happens on the site itself.")}</p>
        </>
      )}
      {sheet && (
        <div className="fl-sheet-bg" onClick={(e) => e.target === e.currentTarget && setSheet(false)}>
          <div className="fl-sheet" role="dialog" aria-modal="true" aria-label={L("סינון", "Filters")} dir="auto">
            <h2>{L("סינון", "Filters")}</h2>
            <Filters f={filters} set={setF} />
            <div className="fl-row">
              <button type="button" className="primary fl-grow" autoFocus onClick={() => setSheet(false)}>{L("הצג תוצאות", "Show results")}</button>
              <button type="button" className="ghost" onClick={() => setFilters(noFullFilters())}>{L("נקה", "Clear")}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

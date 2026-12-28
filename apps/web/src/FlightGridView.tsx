import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import { setBounded } from "./bounded-cache";
import {
  cheaperNearby, gridLayout, gridKey, gridRange, gridRequest, heatStep, parseGrid, priceText, safeFlightUrl, searchUrl, shiftView, tripDays, viewOf, withAdults, withSpread, withTripLength,
  type CurrencyMode, type FlightGridData, type GridCellData, type GridView, type SecondCurrency, type DateLimits,
} from "./flights-surface";
import { getLocale } from "./i18n";
import { L, dayText, openLabel, openPage } from "./travel-ui";
import "./flights.css";
import "./flight-grid.css";
import { Segmented } from "./ui/Segmented";
import { Button } from "./ui/Button.js";
import { IconButton } from "./ui/IconButton";

/**
 * The date grid of a return trip (design board TravelFlightsGrid, desktop + phone), like Skyscanner's and Google Flights':
 * rows are departure days, columns are return days, each cell the cheapest round trip for that pair, coloured from
 * cheapest (green) to dearest (red); a pair nobody priced shows "—". Tap a cell for that pair's details and a button to
 * its flights. The headers stay in view while the grid scrolls sideways on a 390 px phone (logic in flights-surface.ts).
 *
 * The grid keeps its own query (route, months or days, spread, passengers) and asks the server itself when the user
 * moves ‹ ›, changes the trip length, the spread or the passengers: `GET /api/travel/flights/grid`, with a small loading
 * state and a cache. It never sends a message to the chat and never makes a model turn, so it works the same in the chat's
 * panel, on the Travel page and on the phone.
 */

/** What `GET /api/travel/flights/grid` answers. */
interface GridAnswer {
  grid: unknown;
  second?: SecondCurrency | null;
  errors?: string[];
}

/** How long a grid already fetched is reused (ms): moving back to a month shows it at once. */
const KEEP_MS = 10 * 60_000;
/** The most grids kept at once (each is a whole month of prices); older ones are dropped (bounded-cache.ts). */
const MAX_CACHED = 30;
const cache = new Map<string, { at: number; value: { grid: FlightGridData; second?: SecondCurrency | null; errors: string[] } }>();

/** @returns The name of a source for people. */
const SOURCE: Record<string, string> = { travelpayouts: "Travelpayouts", google: "Google Flights", skyscanner: "Skyscanner", kayak: "Kayak", amadeus: "Amadeus", duffel: "Duffel" };

/** @returns "March 2027" in the interface language. */
const monthLabel = (m: string): string => new Date(`${m}-01T00:00:00Z`).toLocaleDateString(getLocale() === "he" ? "he-IL" : "en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

/** @returns The short weekday of a day ("Wed", "ד׳"). */
const weekday = (date: string): string => new Date(`${date}T00:00:00Z`).toLocaleDateString(getLocale() === "he" ? "he-IL" : "en-GB", { weekday: "short", timeZone: "UTC" });

/** A small − / + stepper. */
function Stepper({ label, value, min, max, onChange, unit }: { label: string; value: number; min: number; max: number; onChange: (n: number) => void; unit?: string }) {
  return (
    <span className="fg-step" role="group" aria-label={label}>
      <span className="fg-step-l">{label}</span>
      <Button type="button" disabled={value <= min} aria-label={L("פחות", "Less")} onClick={() => onChange(value - 1)}>−</Button>
      <b><bdi>{value}{unit ? ` ${unit}` : ""}</bdi></b>
      <Button type="button" disabled={value >= max} aria-label={L("יותר", "More")} onClick={() => onChange(value + 1)}>+</Button>
    </span>
  );
}

/**
 * The grid with its header.
 *
 * @param props - `grid`: the grid the surface was given; `from` / `to`: the route; `second`: the second currency;
 *   `onPick`: what "flights for these dates" does (the Travel page searches them; the chat panel may leave it out).
 */
export function FlightGridView({ grid, from, to, second, limits, onPick }: { grid: FlightGridData; from: string; to: string; second?: SecondCurrency | null; limits?: DateLimits; onPick?: (depart: string, back: string) => void }) {
  const [view, setView] = useState<GridView>(() => viewOf(grid, from, to, { ...(second ? { currency2: second.currency } : {}), ...(limits ? { limits } : {}) }));
  const [data, setData] = useState({ grid, second });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState<{ depart: string; back: string }>();
  const [mode, setMode] = useState<CurrencyMode>(second ? "second" : "usd");
  const [width, setWidth] = useState(390);
  const wrap = useRef<HTMLDivElement>(null);
  const seq = useRef(0);

  // The width the grid has decides the cell width and whether it scrolls sideways.
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const read = () => setWidth(el.clientWidth || 390);
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /** Moves to a view: from the cache when it is there, else from the server (a small loading state, never the chat). */
  const go = useCallback(async (v: GridView) => {
    setView(v);
    setPicked(undefined);
    const path = gridRequest(v);
    const hit = cache.get(path);
    if (hit && Date.now() - hit.at < KEEP_MS) {
      setError("");
      setData({ grid: hit.value.grid, second: hit.value.second });
      return;
    }
    const mine = ++seq.current;
    setBusy(true);
    setError("");
    try {
      const r = await api<GridAnswer>(path);
      const g = parseGrid(r.grid);
      if (!g) throw new Error(L("התשובה לא הייתה לוח מחירים.", "The answer was not a price grid."));
      if (mine !== seq.current) return;
      setBounded(cache, path, { at: Date.now(), value: { grid: g, second: r.second, errors: r.errors ?? [] } }, MAX_CACHED, KEEP_MS);
      setData({ grid: g, second: r.second });
    } catch (e) {
      if (mine === seq.current) setError((e as Error).message);
    } finally {
      if (mine === seq.current) setBusy(false);
    }
  }, []);

  const g = data.grid;
  const sec = data.second;
  const adults = view.adults;
  const { lo, hi, cheapest } = gridRange(g, adults);
  const layout = gridLayout(g.returnDates.length, width);
  const price = (c: GridCellData, m: CurrencyMode = mode) => priceText(c.price * adults, m, sec, getLocale(), true);
  const cell = picked ? g.cells[gridKey(picked.depart, picked.back)] : undefined;
  const nearby = view.mode === "around" ? cheaperNearby(g, adults) : [];
  const label = view.mode === "around" && view.depart && view.back ? `${dayText(view.depart)} – ${dayText(view.back)}` : monthLabel(view.month ?? "");

  return (
    <section className="fg" aria-label={L("לוח מחירים לפי תאריכים", "Price grid by dates")}>
      <div className="fl-row fg-head">
        <span className="fl-seg">
          <IconButton type="button" disabled={busy} onClick={() => void go(shiftView(view, -1))} aria-label={view.mode === "month" ? L("החודש הקודם", "Previous month") : L("שבוע קודם", "Previous week")}>‹</IconButton>
          <span className="on"><bdi>{label}</bdi></span>
          <IconButton type="button" disabled={busy} onClick={() => void go(shiftView(view, 1))} aria-label={view.mode === "month" ? L("החודש הבא", "Next month") : L("שבוע הבא", "Next week")}>›</IconButton>
        </span>
        {busy && <span className="muted small fg-busy" role="status" aria-live="polite">{L("טוען…", "Loading…")}</span>}
        <span className="fl-grow" />
        {sec && (
          <Segmented kind="pressed" className="inline" aria-label={L("מטבע", "Currency")} value={mode} onChange={setMode}
            options={(["usd", "second"] as const).map((m) => ({ id: m, label: <bdi>{m === "usd" ? "USD" : sec.currency}</bdi> }))} />
        )}
      </div>
      <div className="fl-row fg-head">
        {view.mode === "around" && view.depart && view.back && (
          <Stepper label={L("אורך הטיול", "Trip length")} value={tripDays(view.depart, view.back)} min={1} max={60} unit={L("ימים", "days")} onChange={(n) => void go(withTripLength(view, n))} />
        )}
        <Stepper label={L("נוסעים", "Passengers")} value={adults} min={1} max={9} onChange={(n) => setView(withAdults(view, n))} />
        {view.mode === "around" && (
          <Segmented kind="pressed" className="inline" repick aria-label={L("טווח סביב התאריכים", "Days around")} value={String(view.spread)} onChange={(n) => void go(withSpread(view, Number(n)))}
            options={[3, 5, 7].map((n) => ({ id: String(n), label: <>±<bdi>{n}</bdi></>, disabled: busy }))} />
        )}
      </div>
      {error && <p className="travel-err small" role="alert" dir="auto">{error}</p>}
      <div ref={wrap} className={`fg-wrap${layout.scroll ? " scroll" : ""}${busy ? " busy" : ""}`} style={{ ["--fg-cell" as string]: `${layout.cell}px` }}>
        <div className="fg-scroll" tabIndex={0} role="region" aria-label={L("טבלת מחירים: שורות הן ימי יציאה, עמודות ימי חזרה", "Price table: rows are departure days, columns are return days")}>
          <table className="fg-table">
            <thead>
              <tr>
                <th className="fg-corner" scope="col"><small>{L("יציאה ↓ · חזרה →", "Out ↓ · Back →")}</small></th>
                {g.returnDates.map((r) => <th key={r} className="fg-colh" scope="col"><bdi>{dayText(r)}</bdi><small>{weekday(r)}</small></th>)}
              </tr>
            </thead>
            <tbody>
              {g.departDates.map((d) => (
                <tr key={d}>
                  <th className="fg-rowh" scope="row"><bdi>{dayText(d)}</bdi><small>{weekday(d)}</small></th>
                  {g.returnDates.map((r) => {
                    const c = g.cells[gridKey(d, r)];
                    if (!c) return <td key={r} className="fg-cell none" aria-label={L("אין מחיר", "no price")}>—</td>;
                    const p = price(c);
                    const isMin = cheapest?.depart === d && cheapest.back === r;
                    const on = picked?.depart === d && picked.back === r;
                    const chosen = g.chosen?.depart === d && g.chosen.back === r;
                    return (
                      <td key={r} className="fg-cell">
                        <Button type="button" className={`fg-b fl-h${heatStep(c.price * adults, lo, hi)}${isMin ? " min" : ""}${on ? " on" : ""}${chosen ? " chosen" : ""}`} aria-pressed={on} onClick={() => setPicked(on ? undefined : { depart: d, back: r })} aria-label={`${dayText(d)} → ${dayText(r)}: ${p.main}${isMin ? `, ${L("הכי זול", "cheapest")}` : ""}`}>
                          <bdi>{p.main}</bdi>
                        </Button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {nearby.length > 0 && (
        <div className="fl-row fg-near" role="group" aria-label={L("זול יותר בתאריכים קרובים", "Cheaper on nearby days")}>
          <span className="small muted">💡 {L("זול יותר בתאריכים קרובים", "Cheaper nearby")}</span>
          {nearby.map((n) => <Button key={`${n.depart}${n.back}`} type="button" className="fl-chip acc" onClick={() => setPicked({ depart: n.depart, back: n.back })}><bdi>{dayText(n.depart)}</bdi>→<bdi>{dayText(n.back)}</bdi> · −<bdi>{priceText(n.saving, mode, sec, getLocale(), true).main}</bdi></Button>)}
        </div>
      )}
      <div className="fl-legend" aria-hidden="true"><span>{L("זול", "cheap")}</span><i /><span>{L("יקר", "expensive")}</span></div>
      <p className="small muted">{L("כל תא הוא הלוך-חזור הזול ביותר לזוג תאריכים. ★ = הזול ביותר, מסגרת = התאריכים שבחרת, — = אין מחיר. הקשה על תא מציגה אותו.", "Each cell is the cheapest round trip for a pair of days. ★ = cheapest, outline = the days you chose, — = no price. Tap a cell to see it.")}</p>
      {picked && cell && (
        <div className="fg-detail" role="status">
          <b dir="auto"><bdi>{dayText(picked.depart)}</bdi> → <bdi>{dayText(picked.back)}</bdi> · <bdi>{tripDays(picked.depart, picked.back)}</bdi> {L("ימים", "days")}</b>
          <span><b><bdi>{price(cell, sec ? "both" : "usd").main}</bdi></b>{price(cell, sec ? "both" : "usd").sub && <small className="fl-sub"><bdi>{price(cell, "both").sub}</bdi></small>}{adults > 1 ? <small className="fl-sub">{L(`ל-${adults} נוסעים`, `for ${adults} passengers`)}</small> : null}</span>
          <span className="small muted" dir="auto">
            {cell.airline ? <><bdi>{cell.airline}</bdi> · </> : null}{cell.transfers === undefined ? "" : cell.transfers === 0 ? L("ישירה", "Direct") : L(`${cell.transfers} עצירות`, `${cell.transfers} stop(s)`)} · {L("מקור", "source")}: <bdi>{SOURCE[cell.source] ?? cell.source}</bdi>
          </span>
          <div className="fl-row">
            {onPick && <Button variant="primary" type="button" onClick={() => onPick(picked.depart, picked.back)}>✈ {L("הטיסות לתאריכים האלה", "Flights for these dates")}</Button>}
            <Button type="button" onClick={() => openPage(safeFlightUrl(cell.url) ?? searchUrl(view.from, view.to, picked.depart, picked.back))}>{openLabel()}</Button>
          </div>
        </div>
      )}
      <div className="fl-src small muted">
        <span>{L("מחירים", "Prices")}: <bdi dir="ltr">{g.sources.map((s) => SOURCE[s] ?? s).join(", ") || "—"}</bdi> · {L("מחיר לנוסע אחד, כפי שהמקור מציג; המחיר האמיתי באתר.", "per passenger as the source shows it; the site has the real price.")}</span>
      </div>
    </section>
  );
}

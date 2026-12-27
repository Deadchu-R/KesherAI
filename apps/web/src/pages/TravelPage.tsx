import { Suspense, lazy, useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api, ApiError } from "../api";
import { FlightGridView } from "../FlightGridView";
import { FlightOffers } from "../FlightOffers";
import { parseFlightRows, secondFrom } from "../flight-filters";
import { parseFlightData, parseGrid } from "../flights-surface";
import { BestOption, SplitTickets } from "../TravelBest";
import { MultiCityResultView } from "../MultiCity";
import { MAX_LEGS, MIN_LEGS, addLeg, buildMulti, parseMulti, removeLeg, startLegs, type LegForm, type MultiFormError } from "../multi-city-surface";
import { SavedTab } from "../TravelSaved";
import { StaysPanel } from "../StaysSurface";
import { ToursPanel } from "../ToursSurface";
import { createConversation, toast } from "../library";
import { getLocale } from "../i18n";
import { L } from "../travel-ui";
import {
  DEFAULT_HUBS, FLIGHT_SOURCES, TRAVEL_TABS, buildFlights, buildLink, buildStays, buildTours, chatContext, panelItem, watchBody,
  today, type Built, type FlightsForm, type FlightsExactBody, type StaysForm, type ToursForm, type TravelFormError, type TravelTab,
} from "../travel-page";
import { PREFILL_EVENT, takePrefill } from "../travel-prefill";
import "../flights.css";
import "../travel-sites.css";
import "../travel-page.css";

/** The chat's month-calendar panel, loaded on first use so the surface stays its own lazy chunk (surfaces-budget test). */
const FlightsPanel = lazy(() => import("../FlightsSurface").then((m) => ({ default: m.FlightsPanel })));
/** The full compare view, its own chunk. */
const TravelFull = lazy(() => import("../TravelFull").then((m) => ({ default: m.TravelFull })));
/** The saved places, their own chunk. */
const PlacesTab = lazy(() => import("../PlacesTab").then((m) => ({ default: m.PlacesTab })));
/** The personal place map, its own chunk (its tile reader and canvas drawing load only when the tab opens). */
const PlaceMap = lazy(() => import("../PlaceMap").then((m) => ({ default: m.PlaceMap })));

/** What `GET /api/travel` gives the page: which keys are set (never the keys), the home airport and the watches. */
interface TravelState {
  keys: { amadeus: boolean; duffel: boolean; travelpayouts?: boolean };
  origin: string;
  maxWatches: number;
  watches: WatchRow[];
}

/** One price watch as `/api/travel` lists it (the fields this page shows). */
interface WatchRow { id: string; kind: "flight" | "stay"; label: string; maxIls: number | null; paused: boolean; expired: boolean; lastIls: number | null; carrier: string; lastError: string | null }

/** What `POST /api/travel/search/<tab>` answers. */
interface Found { output: string; surface?: { kind: string; data: unknown } }

/** The state of one search: nothing yet, running, a result, a refusal (the line to show) or a missing key. */
type Run = { s: "idle" } | { s: "busy" } | { s: "done"; found: Found } | { s: "error"; message: string } | { s: "no-key" };

/** What is wrong with a form, in words. */
const FORM_ERRORS: Record<TravelFormError, [string, string]> = {
  "from-to": ["יש לכתוב קוד שדה תעופה של שלוש אותיות (TLV, ROM, ATH).", "Use a three-letter airport code (TLV, ROM, ATH)."],
  "same-airport": ["שדה היציאה והיעד זהים.", "From and to are the same airport."],
  "date-needed": ["חסר תאריך.", "A date is missing."],
  "month-needed": ["חסר חודש.", "A month is missing."],
  "date-order": ["תאריך החזרה לפני היציאה.", "The return is before the departure."],
  "kids-ages": ["גילי הילדים: מספרים 0-17 (למשל 8, 1), עד 9 נוסעים, תינוק אחד לכל מבוגר.", "Children's ages: numbers 0-17 (e.g. 8, 1), up to 9 travellers, one infant per adult."],
  "date-past": ["התאריך כבר עבר.", "That date is in the past."],
  "city-needed": ["חסרה עיר.", "A city is missing."],
  "url-invalid": ["צריך קישור שמתחיל ב-https://", "A link that starts with https:// is needed."],
  "hubs-many": ["עד שלוש ערי מעבר.", "At most three hub cities."],
};
const formError = (e: TravelFormError) => L(...FORM_ERRORS[e]);

/**
 * Runs one search on the server, which runs the chat's own tool, and keeps its state. A newer search replaces an older
 * one that is still running (its answer is dropped).
 *
 * @returns The state, and `go(tab, body)`.
 */
function useSearch(): [Run, (tab: string, body: unknown) => Promise<Found | undefined>, () => void] {
  const [run, setRun] = useState<Run>({ s: "idle" });
  const seq = useRef(0);
  const go = useCallback(async (tab: string, body: unknown) => {
    const mine = ++seq.current;
    setRun({ s: "busy" });
    try {
      const found = await api<Found>(`/api/travel/search/${tab}`, { method: "POST", body });
      if (mine === seq.current) setRun({ s: "done", found });
      return found;
    } catch (e) {
      if (mine === seq.current) setRun(e instanceof ApiError && e.code === "no-key" ? { s: "no-key" } : { s: "error", message: (e as Error).message });
    }
    return undefined;
  }, []);
  return [run, go, () => { seq.current++; setRun({ s: "idle" }); }];
}

/** The line for a missing key: what to add and where (Settings › Travel; the keys are changed on the computer). */
function NoKey({ what }: { what: string }) {
  return (
    <p className="fl-note small travel-nokey" dir="auto" role="status">
      {L(`חסר מפתח ${what}. `, `A ${what} key is missing. `)}
      <a href="#/settings/travel">{L("הגדרות › נסיעות", "Settings › Travel")}</a>
    </p>
  );
}

/** A labelled field. */
function Field({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return <label className={`travel-field${wide ? " wide" : ""}`}><span>{label}</span>{children}</label>;
}

/** The search button with its busy state. */
function Go({ busy, children }: { busy: boolean; children: ReactNode }) {
  return <button type="submit" className="primary travel-go" disabled={busy}>{busy ? L("מחפש…", "Searching…") : children}</button>;
}

/** What a finished search shows besides its panel: "Send to a chat" with the result. */
function SendToChat({ tab, found }: { tab: TravelTab; found: Found }) {
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true);
    try {
      const id = await createConversation({ kind: "chat" }, { open: false });
      if (!id) return;
      await api(`/api/conversations/${encodeURIComponent(id)}/messages`, { method: "POST", body: { text: chatContext(tab, found.output, getLocale() === "he") } });
      location.hash = `#/c/${id}`;
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return <button type="button" className="travel-chat" disabled={busy} onClick={() => void send()}>💬 {L("שלח לצ'אט", "Send to a chat")}</button>;
}

/** The result area of a tab: running, a refusal, a missing key, or the result drawn by `children`. */
function Result({ run, keyName, children }: { run: Run; keyName: string; children: (f: Found) => ReactNode }) {
  if (run.s === "busy") return <p className="muted small" role="status" aria-live="polite">{L("מחפש… זה יכול לקחת כמה שניות.", "Searching… this can take a few seconds.")}</p>;
  if (run.s === "no-key") return <NoKey what={keyName} />;
  if (run.s === "error") return <p className="travel-err small" role="alert" dir="auto">{run.message}</p>;
  if (run.s === "done") return <div className="travel-result">{children(run.found)}</div>;
  return null;
}

/** The text result (a table the chat's model would read), for what has no panel. */
const Plain = ({ text }: { text: string }) => <pre className="travel-plain" dir="auto">{text}</pre>;

const todayDate = () => new Date().toISOString().slice(0, 10);

/** The set-day flights: the date grid (return trips), the filters and the option cards; the text result when the data are not there. */
function ExactResult({ found, onPick }: { found: Found; onPick: (depart: string, back: string) => void }) {
  const data = parseFlightRows(found.surface?.data);
  const grid = parseGrid(data?.grid);
  const second = data ? secondFrom(data.rows) : undefined;
  return (
    <>
      {grid && data && <FlightGridView key={`${data.query.from}${data.query.to}${data.query.depart}${data.query.return ?? ""}`} grid={grid} from={data.query.from} to={data.query.to} second={second} onPick={onPick} />}
      {data ? <FlightOffers data={data} second={second} /> : <Plain text={found.output} />}
      {data && data.readNote === "no-browser" && <p className="small muted">{L("הדפדפן הפרטי של KesherAI לא זמין במחשב הזה, ולכן האתרים לא נקראו.", "KesherAI's private browser is not available on this computer, so the sites were not read.")}</p>}
      {data && data.errors.length > 0 && <p className="small muted" dir="auto">{data.errors.join("; ")}</p>}
      <SendToChat tab="flights" found={found} />
    </>
  );
}

/** Tab 1: flights. Set dates give the airlines' offers (Amadeus or Duffel) and the month calendar (Travelpayouts). */
function FlightsTab({ st, reload, init }: { st: TravelState; reload: () => void; init?: Partial<FlightsForm> }) {
  const [f, setF] = useState<FlightsForm>({ from: "", to: "", depart: "", back: "", flexible: false, adults: 1, hubs: "", sources: [], split: false, flex: 0, ...init });
  const [month, goMonth, resetMonth] = useSearch();
  const [exact, goExact, resetExact] = useSearch();
  const [asked, setAsked] = useState<FlightsExactBody>();
  const [formErr, setFormErr] = useState<TravelFormError>();
  const [limit, setLimit] = useState("");
  const [watch, goWatch] = useSearch();
  const SOURCE_LABEL: Record<string, string> = { providers: L("API של חברות", "Airline APIs"), travelpayouts: "Travelpayouts", google: "Google Flights", skyscanner: "Skyscanner", kayak: "Kayak" };
  const set = (p: Partial<FlightsForm>) => setF((x) => ({ ...x, ...p }));
  const [multi, setMulti] = useState(false);
  const hasOffers = st.keys.amadeus || st.keys.duffel;
  const hasCalendar = !!st.keys.travelpayouts;
  const shown = month.s !== "idle" || exact.s !== "idle";
  /** Runs the searches for a form (also for a date pair picked in the grid). */
  const run = (form: FlightsForm) => {
    const b = buildFlights(form, st.origin);
    setFormErr(b.ok ? undefined : b.error);
    resetMonth();
    resetExact();
    if (!b.ok) return;
    setAsked(b.body.exact);
    // The calendar and the offers are separate searches; each tells by itself when its key is missing.
    void goMonth("flight-prices", b.body.month);
    if (b.body.exact) void goExact("flights", b.body.exact);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    run(f);
  };
  /** A cell of the grid: those two days, searched at once (no chat, no model). */
  const pick = (depart: string, back: string) => {
    const next = { ...f, flexible: false, depart, back };
    setF(next);
    run(next);
  };
  /** A trip from "best option": its destination and days, searched at once (no chat, no model). */
  const pickTrip = (to: string, depart: string, back?: string) => {
    const next = { ...f, flexible: false, to, depart, back: back ?? "" };
    setF(next);
    run(next);
  };
  const addWatch = async () => {
    if (!asked) return;
    const found = await goWatch("watch", watchBody(asked, Number(limit)));
    if (found) { toast(found.output.split("\n")[0] ?? ""); reload(); }
  };
  const multiToggle = <label className="travel-check"><input type="checkbox" checked={multi} onChange={(e) => setMulti(e.target.checked)} /> {L("כמה ערים (2 עד 5 טיסות)", "Multi-city (2 to 5 flights)")}</label>;
  if (multi) return <div className="travel-form">{multiToggle}<MultiCityForm origin={st.origin} from={f.from} to={f.to} /></div>;
  return (
    <form className="travel-form" onSubmit={submit} noValidate>
      {multiToggle}
      <div className="travel-grid">
        <Field label={L("מ-", "From")}><input dir="ltr" value={f.from} maxLength={3} placeholder={st.origin || "TLV"} autoCapitalize="characters" onChange={(e) => set({ from: e.target.value })} /></Field>
        <Field label={L("אל", "To")}><input dir="ltr" value={f.anywhere ? "" : f.to} disabled={!!f.anywhere} maxLength={3} placeholder={f.anywhere ? L("לכל מקום", "Anywhere") : "ROM"} autoCapitalize="characters" onChange={(e) => set({ to: e.target.value })} /></Field>
        <Field label={f.flexible ? L("חודש יציאה", "Departure month") : L("יציאה", "Depart")}><input type={f.flexible ? "month" : "date"} min={f.flexible ? todayDate().slice(0, 7) : todayDate()} value={f.depart} onChange={(e) => set({ depart: e.target.value })} /></Field>
        <Field label={f.flexible ? L("חודש חזרה (לא חובה)", "Return month (optional)") : L("חזרה (לא חובה)", "Return (optional)")}><input type={f.flexible ? "month" : "date"} min={f.depart || undefined} value={f.back} onChange={(e) => set({ back: e.target.value })} /></Field>
        {!f.flexible && <Field label={L("מבוגרים", "Adults")}><input type="number" min={1} max={9} inputMode="numeric" value={f.adults} onChange={(e) => set({ adults: Number(e.target.value) })} /></Field>}
        {!f.flexible && <Field label={L("גילי ילדים (לא חובה)", "Children's ages (optional)")}><input dir="ltr" value={f.kids ?? ""} maxLength={30} inputMode="numeric" placeholder={L("למשל 8, 1", "e.g. 8, 1")} title={L("גיל כל ילד ביום הטיסה; מתחת ל-2 = תינוק על הברכיים", "Each child's age on the travel day; under 2 = lap infant")} onChange={(e) => set({ kids: e.target.value })} /></Field>}
        {!f.flexible && f.back && (
          <Field label={L("גמישות בתאריכים", "Flexible dates")}>
            <select value={f.flex ?? 0} onChange={(e) => set({ flex: Number(e.target.value) })}>
              <option value={0}>{L("בדיוק", "Exact")}</option>
              {[1, 2, 3, 5, 7].map((n) => <option key={n} value={n}>±{n} {L("ימים", "days")}</option>)}
            </select>
          </Field>
        )}
        {(f.flexible || f.split) && <Field label={L("דרך ערים (חיבור עצמי, לא חובה)", "Via cities (self-transfer, optional)")} wide><input dir="ltr" value={f.hubs} placeholder={f.flexible ? "ATH, IST" : DEFAULT_HUBS.join(", ")} onChange={(e) => set({ hubs: e.target.value })} /></Field>}
      </div>
      <label className="travel-check"><input type="checkbox" checked={!!f.anywhere} onChange={(e) => set({ anywhere: e.target.checked, flexible: e.target.checked, depart: "", back: "" })} /> {L("לכל מקום: הערים הכי זולות (אפשר לבחור חודש)", "Anywhere: the cheapest cities (a month is optional)")}</label>
      <label className="travel-check"><input type="checkbox" checked={f.flexible} disabled={!!f.anywhere} onChange={(e) => set({ flexible: e.target.checked, depart: "", back: "" })} /> {L("גמיש: כל החודש, עם לוח מחירים", "Flexible: the whole month, with a price calendar")}</label>
      {!f.flexible && <label className="travel-check"><input type="checkbox" checked={!!f.split} onChange={(e) => set({ split: e.target.checked })} /> {L("חפש גם כרטיסים נפרדים זולים יותר דרך עיר ביניים (עם הסיכון)", "Also look for cheaper split tickets via a hub (with the risk)")}</label>}
      {!f.flexible && <label className="travel-check"><input type="checkbox" checked={!!f.nearby} onChange={(e) => set({ nearby: e.target.checked })} /> {L("גם שדות תעופה קרובים (למשל כל שדות לונדון)", "Nearby airports too (e.g. every London airport)")}</label>}
      {!f.flexible && (
        <div className="fl-row" role="group" aria-label={L("מקורות", "Sources")}>
          <span className="small muted">{L("מקורות", "Sources")}</span>
          {FLIGHT_SOURCES.map((x) => {
            const on = (f.sources ?? []).includes(x);
            return <button key={x} type="button" className={`fl-chip${on ? " on" : ""}`} aria-pressed={on} onClick={() => set({ sources: on ? (f.sources ?? []).filter((y) => y !== x) : [...(f.sources ?? []), x] })}><bdi>{SOURCE_LABEL[x]}</bdi></button>;
          })}
        </div>
      )}
      {formErr && <p className="travel-err small" role="alert">{formError(formErr)}</p>}
      <Go busy={month.s === "busy" || exact.s === "busy"}>✈ {L("חפש טיסות", "Search flights")}</Go>
      {!hasCalendar && !shown && <NoKey what="Travelpayouts" />}
      {shown && (
        <div className="travel-results">
          <Result run={month} keyName="Travelpayouts">{(r) => (r.surface ? <div className="travel-panel"><Suspense fallback={null}><FlightsPanel item={panelItem("flights", "flights", r.surface.data)} full={false} onFull={() => undefined} /></Suspense><SendToChat tab="flights" found={r} /></div> : <Plain text={r.output} />)}</Result>
          {!f.flexible && (
            <>
              <h3>{L("הצעות לתאריכים שבחרת", "Offers for your dates")}</h3>
              <Result run={exact} keyName="Travelpayouts">{(r) => <ExactResult found={r} onPick={pick} />}</Result>
              {asked && f.split && month.s === "done" && (() => {
                const d = parseFlightData(month.found.surface?.data);
                return d ? <SplitTickets data={d} depart={asked.depart} back={asked.return} flex={asked.spread_days ?? 0} /> : null;
              })()}
              {asked && <BestOption key={`${asked.to}${asked.depart}${asked.return ?? ""}`} from={asked.from} to={asked.to} depart={asked.depart} back={asked.return} adults={asked.adults} sources={asked.sources} onPick={pickTrip} />}
              {asked && hasOffers && (
                <div className="fl-row travel-watch-add">
                  <Field label={L("להתריע גם כשהמחיר עד (₪)", "Also tell me at or under (₪)")}><input type="number" min={0} inputMode="numeric" dir="ltr" value={limit} onChange={(e) => setLimit(e.target.value)} /></Field>
                  <button type="button" disabled={watch.s === "busy" || st.watches.length >= st.maxWatches} onClick={() => void addWatch()}>🔔 {L("עקוב אחרי המחיר", "Watch this price")}</button>
                  {watch.s === "error" && <span className="travel-err small">{watch.message}</span>}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </form>
  );
}

/** What is wrong with a multi-city form, in words. */
const MULTI_ERRORS: Record<MultiFormError, [string, string]> = {
  "from-to": FORM_ERRORS["from-to"],
  "same-airport": FORM_ERRORS["same-airport"],
  "date-needed": FORM_ERRORS["date-needed"],
  "date-past": FORM_ERRORS["date-past"],
  "date-order": ["הטיסות צריכות להיות לפי סדר התאריכים.", "The flights must be in date order."],
};

/** The multi-city form: add and remove legs; the same tool as the other flight search. */
function MultiCityForm({ origin, from, to }: { origin: string; from: string; to: string }) {
  const [legs, setLegs] = useState(() => startLegs(from, to));
  const [adults, setAdults] = useState(1);
  const [run, go] = useSearch();
  const [err, setErr] = useState<MultiFormError>();
  const set = (i: number, p: Partial<LegForm>) => setLegs((all) => all.map((l, k) => (k === i ? { ...l, ...p } : l)));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const b = buildMulti(legs, adults, origin, today());
    setErr(b.ok ? undefined : b.error);
    if (b.ok) void go("flights", b.body);
  };
  return (
    <form className="travel-form" onSubmit={submit} noValidate>
      {legs.map((l, i) => (
        <div key={i} className="travel-leg" role="group" aria-label={`${L("טיסה", "Flight")} ${i + 1}`}>
          <Field label={L("מ-", "From")}><input dir="ltr" value={l.from} maxLength={3} placeholder={i === 0 ? origin || "TLV" : ""} autoCapitalize="characters" onChange={(e) => set(i, { from: e.target.value })} /></Field>
          <Field label={L("אל", "To")}><input dir="ltr" value={l.to} maxLength={3} autoCapitalize="characters" onChange={(e) => set(i, { to: e.target.value })} /></Field>
          <Field label={L("תאריך", "Date")}><input type="date" min={legs[i - 1]?.date || todayDate()} value={l.date} onChange={(e) => set(i, { date: e.target.value })} /></Field>
          <button type="button" className="ghost travel-leg-x" disabled={legs.length <= MIN_LEGS} title={L("הסר טיסה", "Remove flight")} aria-label={`${L("הסר טיסה", "Remove flight")} ${i + 1}`} onClick={() => setLegs((all) => removeLeg(all, i))}>✕</button>
        </div>
      ))}
      <div className="fl-row">
        <button type="button" disabled={legs.length >= MAX_LEGS} onClick={() => setLegs(addLeg)}>+ {L("עוד טיסה", "Add a flight")}</button>
        <Field label={L("מבוגרים", "Adults")}><input type="number" min={1} max={9} inputMode="numeric" value={adults} onChange={(e) => setAdults(Number(e.target.value))} /></Field>
      </div>
      {err && <p className="travel-err small" role="alert">{L(...MULTI_ERRORS[err])}</p>}
      <Go busy={run.s === "busy"}>✈ {L("חפש טיסות", "Search flights")}</Go>
      <Result run={run} keyName="Travelpayouts">{(r) => { const d = parseMulti(r.surface?.data); return <>{d ? <MultiCityResultView data={d} /> : <Plain text={r.output} />}<SendToChat tab="flights" found={r} /></>; }}</Result>
    </form>
  );
}

/** Tab 2: stays (hotel, hostel, dorm, apartment), the chat's `stay_search`. */
function StaysTab({ init }: { init?: Partial<StaysForm> }) {
  const [f, setF] = useState<StaysForm>({ city: "", area: "", near: "", checkin: "", checkout: "", guests: 2, type: "any", maxPrice: "", ...init });
  const [run, go] = useSearch();
  const [err, setErr] = useState<TravelFormError>();
  const set = (p: Partial<StaysForm>) => setF((x) => ({ ...x, ...p }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const b = buildStays(f);
    setErr(b.ok ? undefined : b.error);
    if (b.ok) void go("stays", b.body);
  };
  return (
    <form className="travel-form" onSubmit={submit} noValidate>
      <div className="travel-grid">
        <Field label={L("עיר", "City")}><input dir="auto" value={f.city} onChange={(e) => set({ city: e.target.value })} /></Field>
        <Field label={L("אזור (לא חובה)", "Area (optional)")}><input dir="auto" value={f.area} onChange={(e) => set({ area: e.target.value })} /></Field>
        <Field label={L("קרוב ל… (לא חובה)", "Near… (optional)")}><input dir="auto" value={f.near} placeholder={L("הקולוסיאום", "the Colosseum")} onChange={(e) => set({ near: e.target.value })} /></Field>
        <Field label={L("כניסה", "Check-in")}><input type="date" min={todayDate()} value={f.checkin} onChange={(e) => set({ checkin: e.target.value })} /></Field>
        <Field label={L("יציאה", "Check-out")}><input type="date" min={f.checkin || todayDate()} value={f.checkout} onChange={(e) => set({ checkout: e.target.value })} /></Field>
        <Field label={L("אורחים", "Guests")}><input type="number" min={1} max={9} inputMode="numeric" value={f.guests} onChange={(e) => set({ guests: Number(e.target.value) })} /></Field>
        <Field label={L("סוג", "Type")}>
          <select value={f.type} onChange={(e) => set({ type: e.target.value as StaysForm["type"] })}>
            <option value="any">{L("הכל", "Any")}</option><option value="hotel">{L("מלון", "Hotel")}</option><option value="hostel">{L("הוסטל / מעונות", "Hostel / dorm")}</option><option value="apartment">{L("דירה", "Apartment")}</option>
          </select>
        </Field>
        <Field label={L("מחיר מרבי ללילה ($)", "Max per night ($)")}><input type="number" min={0} inputMode="numeric" dir="ltr" value={f.maxPrice} onChange={(e) => set({ maxPrice: e.target.value })} /></Field>
      </div>
      {err && <p className="travel-err small" role="alert">{formError(err)}</p>}
      <Go busy={run.s === "busy"}>🛏 {L("חפש לינה", "Search stays")}</Go>
      <Result run={run} keyName="">{(r) => (r.surface ? <div className="travel-panel"><StaysPanel item={panelItem("stays", "stays", r.surface.data)} full={false} onFull={() => undefined} /><SendToChat tab="stays" found={r} /></div> : <Plain text={r.output} />)}</Result>
    </form>
  );
}

/** Tab 3: tours and places, the chat's `tour_search`. */
function ToursTab({ init }: { init?: Partial<ToursForm> }) {
  const [f, setF] = useState<ToursForm>({ city: "", date: "", interests: "", maxPrice: "", ...init });
  const [run, go] = useSearch();
  const [err, setErr] = useState<TravelFormError>();
  const set = (p: Partial<ToursForm>) => setF((x) => ({ ...x, ...p }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const b = buildTours(f);
    setErr(b.ok ? undefined : b.error);
    if (b.ok) void go("tours", b.body);
  };
  return (
    <form className="travel-form" onSubmit={submit} noValidate>
      <div className="travel-grid">
        <Field label={L("עיר", "City")}><input dir="auto" value={f.city} onChange={(e) => set({ city: e.target.value })} /></Field>
        <Field label={L("תאריך (לא חובה)", "Date (optional)")}><input type="date" min={todayDate()} value={f.date} onChange={(e) => set({ date: e.target.value })} /></Field>
        <Field label={L("מה מעניין (מופרד בפסיקים)", "Interests (comma-separated)")} wide><input dir="auto" value={f.interests} placeholder={L("אוכל, היסטוריה", "food, history")} onChange={(e) => set({ interests: e.target.value })} /></Field>
        <Field label={L("מחיר מרבי לאדם ($)", "Max per person ($)")}><input type="number" min={0} inputMode="numeric" dir="ltr" value={f.maxPrice} onChange={(e) => set({ maxPrice: e.target.value })} /></Field>
      </div>
      {err && <p className="travel-err small" role="alert">{formError(err)}</p>}
      <Go busy={run.s === "busy"}>🏛 {L("חפש סיורים", "Search tours")}</Go>
      <Result run={run} keyName="">{(r) => (r.surface ? <div className="travel-panel"><ToursPanel item={panelItem("tours", "tours", r.surface.data)} full={false} onFull={() => undefined} /><SendToChat tab="tours" found={r} /></div> : <Plain text={r.output} />)}</Result>
    </form>
  );
}

/** Tab 4: a trip from a video or article link (places, dates and prices read by the local model). */
function LinkTab() {
  const [url, setUrl] = useState("");
  const [run, go] = useSearch();
  const [err, setErr] = useState<TravelFormError>();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const b: Built<{ url: string }> = buildLink(url);
    setErr(b.ok ? undefined : b.error);
    if (b.ok) void go("link", b.body);
  };
  return (
    <form className="travel-form" onSubmit={submit} noValidate>
      <Field label={L("קישור ליוטיוב, טיקטוק, ריל או מאמר", "A YouTube, TikTok, Reel or article link")} wide><input type="url" dir="ltr" value={url} placeholder="https://" onChange={(e) => setUrl(e.target.value)} /></Field>
      <p className="muted small">{L("הקישור נקרא פעם אחת, בלי התחברות ובלי עוגיות; המודל המקומי מוציא ממנו מקומות, תאריכים ומחירים. בסרטון קצר נקראים גם הדיבור או הכתוביות (זה לוקח קצת יותר).", "The link is read once, with no sign-in and no cookies; the local model lists the places, dates and prices in it. In a short video the speech or subtitles are read too (it takes a little longer).")}</p>
      {err && <p className="travel-err small" role="alert">{formError(err)}</p>}
      <Go busy={run.s === "busy"}>🔗 {L("קרא את הטיול", "Read the trip")}</Go>
      <Result run={run} keyName="">{(r) => <><Plain text={r.output} /><SendToChat tab="link" found={r} /></>}</Result>
    </form>
  );
}

/** The price watches (the chat's `travel_watches`), with Pause / Resume / Delete; the same endpoints as Settings › Travel. */
function Watches({ st, reload }: { st: TravelState; reload: () => void }) {
  const [sure, setSure] = useState<string>();
  const act = (id: string, action: "pause" | "resume" | "delete") =>
    void (action === "delete" ? api(`/api/travel/watches/${encodeURIComponent(id)}`, { method: "DELETE" }) : api(`/api/travel/watches/${encodeURIComponent(id)}/${action}`, { method: "POST" })).then(reload, (e: Error) => toast(e.message));
  const ils = (n: number | null) => (n === null ? "-" : `₪${Math.round(n).toLocaleString("en-US")}`);
  return (
    <section className="travel-watches">
      <h2>🔔 {L("מעקבי מחיר", "Price watches")} · <bdi>{st.watches.length}/{st.maxWatches}</bdi></h2>
      {!st.watches.length && <p className="muted small">{L("אין מעקבים. אחרי חיפוש טיסה בתאריכים קבועים אפשר לעקוב אחרי המחיר.", "No watches yet. After a flight search on set dates you can watch the price.")}</p>}
      {st.watches.map((w) => (
        <div key={w.id} className="scheduled-row travel-watch" data-paused={w.paused || w.expired ? "1" : undefined}>
          <div className="scheduled-main">
            <b dir="auto">{w.kind === "flight" ? "✈" : "🏨"} <bdi dir="ltr">{w.label}</bdi></b>
            <div className="small" dir="auto"><b><bdi>{ils(w.lastIls)}</bdi></b>{w.carrier ? <> · <bdi>{w.carrier}</bdi></> : null}{w.maxIls ? <> · {L("עד", "under")} <bdi>{ils(w.maxIls)}</bdi></> : null} · {w.paused ? L("מושהה", "paused") : w.expired ? L("הטיול עבר", "trip over") : L("פעיל", "active")}</div>
            {w.lastError && <div className="small travel-err" dir="auto">{w.lastError}</div>}
          </div>
          <div className="scheduled-actions">
            {!w.expired && <button type="button" onClick={() => act(w.id, w.paused ? "resume" : "pause")}>{w.paused ? L("המשך", "Resume") : L("השהיה", "Pause")}</button>}
            <button type="button" className="danger" onClick={() => (sure === w.id ? (setSure(undefined), act(w.id, "delete")) : setSure(w.id))}>{sure === w.id ? L("בטוח? מחיקה", "Sure? Delete") : L("מחיקה", "Delete")}</button>
          </div>
        </div>
      ))}
    </section>
  );
}

/** The tab names. */
const TAB_LABEL: Record<TravelTab, () => string> = {
  flights: () => `✈ ${L("טיסות", "Flights")}`,
  full: () => `⇄ ${L("השוואה מלאה", "Compare view")}`,
  places: () => `📌 ${L("מקומות ששמרתי", "Saved places")}`,
  stays: () => `🛏 ${L("לינה", "Stays")}`,
  tours: () => `🏛 ${L("סיורים", "Tours")}`,
  link: () => `🔗 ${L("מקישור", "From a link")}`,
  saved: () => `☆ ${L("שמורים", "Saved")}`,
  map: () => `📍 ${L("המפה שלי", "My map")}`,
};

/**
 * The Travel page (`#/travel`, Roee 2026-11-29): flights, stays, tours and a trip from a link as four forms that need
 * no chat. Each calls the same tool the chat uses (`POST /api/travel/search/<tab>`) and shows the result with the chat's
 * own panels (FlightsPanel, StaysPanel, ToursPanel), so the two never differ. Search only: no booking and no payment;
 * "open" buttons use KesherAI's private browser on the computer and the site itself on the phone. A missing key shows
 * one line with a link to Settings › Travel. The page also opens inside a chat (page-surface.ts) and works over remote.
 */
export function TravelPage() {
  // A search handed over from a chat's flights, stays or tours panel (travel-prefill.ts): its tab opens with the form
  // filled. `seed` remounts the tabs when a new hand-off comes while the page is already open (in the chat's panel).
  const [pre, setPre] = useState(() => takePrefill(sessionStorage));
  const [seed, setSeed] = useState(0);
  const [tab, setTab] = useState<TravelTab>(pre?.tab ?? "flights");
  const [st, setSt] = useState<TravelState | null>(null);
  const load = useCallback(() => void api<TravelState>("/api/travel").then(setSt, (e: Error) => toast(e.message)), []);
  useEffect(load, [load]);
  useEffect(() => {
    const take = () => {
      const p = takePrefill(sessionStorage);
      if (!p) return;
      setPre(p);
      setTab(p.tab);
      setSeed((n) => n + 1);
    };
    window.addEventListener(PREFILL_EVENT, take);
    return () => window.removeEventListener(PREFILL_EVENT, take);
  }, []);
  return (
    <div className="page travel-page">
      <div className="page-head">
        <h1>✈ {L("טיולים", "Travel")}</h1>
        <p className="muted">{L("חיפוש טיסות, לינה וסיורים בלי צ'אט. רק חיפוש: בלי הזמנה ובלי תשלום.", "Search flights, stays and tours without a chat. Search only: no booking and no payment.")}</p>
      </div>
      <div className="tabs" role="tablist" aria-label={L("סוג החיפוש", "Kind of search")}>
        {TRAVEL_TABS.map((t) => <button key={t} type="button" role="tab" aria-selected={tab === t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>{TAB_LABEL[t]()}</button>)}
      </div>
      {!st ? <p className="muted">{L("טוען…", "Loading…")}</p> : (
        <>
          {tab === "flights" && <FlightsTab key={seed} st={st} reload={load} init={pre?.tab === "flights" ? pre.flights : undefined} />}
          {tab === "full" && <Suspense fallback={null}><TravelFull key={seed} origin={st.origin} init={pre?.tab === "full" ? pre.full : undefined} /></Suspense>}
          {tab === "places" && <Suspense fallback={null}><PlacesTab key={seed} initialText={pre?.tab === "places" ? pre.places.text : undefined} /></Suspense>}
          {tab === "stays" && <StaysTab key={seed} init={pre?.tab === "stays" ? pre.stays : undefined} />}
          {tab === "tours" && <ToursTab key={seed} init={pre?.tab === "tours" ? pre.tours : undefined} />}
          {tab === "link" && <LinkTab />}
          {tab === "saved" && <SavedTab />}
          {tab === "map" && <Suspense fallback={null}><PlaceMap /></Suspense>}
          <Watches st={st} reload={load} />
        </>
      )}
    </div>
  );
}

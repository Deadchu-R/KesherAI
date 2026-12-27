import { Suspense, lazy, useMemo, useState } from "react";
import { closePanel, openSurface } from "./ArtifactPanel";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";
import { prefillFromBest } from "./travel-prefill";
import { api } from "./api";
import { getLocale } from "./i18n";
import { amountText, durationText } from "./flight-filters";
import type { FlightData, FlightOption, SecondCurrency } from "./flights-surface";
import { priceText } from "./travel-price";
import { L, dayText, openPage, openTravelPage } from "./travel-ui";
import { BEST_MAX, bestCandidates, parseBest, parseDestinations, splitDeals, type BestData, type BestReason, type DatePair } from "./travel-best";
// The cards use the flights styles (fl-row, fl-chip, fl-sf, fo-out): loaded here too, so the chat's best-option card
// and panel are laid out even when the Travel page (which also loads them) was never opened.
import "./flights.css";
import "./flight-offers.css";
import "./travel-best.css";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";

/**
 * Two parts of the Travel page's flights tab (design boards TravelBestOption and TravelSplitTickets, desktop + phone):
 * "Best option", which compares several destinations and/or date pairs through its own call (`POST /api/travel/best`,
 * never the chat), and "Split tickets", which shows the cheaper self-transfer combinations from the month search the
 * page already ran, each clearly marked with its risk and opened only through the self-transfer warning sheet.
 * The logic is in travel-best.ts.
 */

/** The warning sheet of the flights surface, loaded on first use (it stays in the surface's own lazy chunk). */
const WarningSheet = lazy(() => import("./FlightsSurface").then((m) => ({ default: m.WarningSheet })));

const REASON_TEXT: Record<BestReason, () => string> = {
  cheapest: () => L("הכי זול", "Cheapest"),
  fastest: () => L("זמן טיסה קצר", "Shortest flight"),
  "fewest-stops": () => L("הכי פחות עצירות", "Fewest stops"),
  "best-weather": () => L("מזג האוויר הכי טוב", "Best weather"),
  rainy: () => L("צפויים ימי גשם", "Rainy days likely"),
  "no-price": () => L("לא נמצא מחיר", "No price found"),
  "weather-unknown": () => L("מזג אוויר לא ידוע", "Weather unknown"),
};

/** @returns "1 → 7 Mar" style dates of a trip. */
const tripText = (depart: string, back?: string) => (back ? `${dayText(depart)} → ${dayText(back)}` : dayText(depart));

/**
 * Best option: destinations and date pairs to tick, the comparison, and the ranked cards with a short reason each.
 *
 * @param props - `from`: the origin; `to`, `depart`, `back`: the form's current trip (the first destination and pair);
 *   `adults`, `sources`: as in the form; `onPick`: searches one trip in the form (no chat).
 */
export function BestOption({ from, to, depart, back, adults, sources, onPick }: { from: string; to: string; depart: string; back?: string; adults: number; sources?: string[]; onPick: (to: string, depart: string, back?: string) => void }) {
  const [open, setOpen] = useState(false);
  const [dests, setDests] = useState(to);
  const [pairs, setPairs] = useState<Array<DatePair & { on: boolean }>>(depart ? [{ depart, ...(back ? { back } : {}), on: true }] : []);
  const [add, setAdd] = useState<DatePair>({ depart: "", back: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const [res, setRes] = useState<BestData>();
  const parsed = parseDestinations(dests);
  const ticked = pairs.filter((p) => p.on).map(({ depart: d, back: b }) => ({ depart: d, ...(b ? { back: b } : {}) }));
  const built = bestCandidates(parsed.codes, ticked, from);
  const ERR = { few: L("בחרו לפחות שתי אפשרויות (יעדים × תאריכים).", "Pick at least two options (destinations × dates)."), many: L(`עד ${BEST_MAX} אפשרויות בכל השוואה.`, `Up to ${BEST_MAX} options per comparison.`), dates: L("תאריך חזרה לפני היציאה.", "A return date is before its departure.") };

  const addPair = () => {
    if (!add.depart || (add.back && add.back < add.depart)) return;
    setPairs((p) => [...p, { depart: add.depart, ...(add.back ? { back: add.back } : {}), on: true }]);
    setAdd({ depart: "", back: "" });
  };
  const compare = async () => {
    if (!built.ok || parsed.bad) return;
    setBusy(true);
    setErr(undefined);
    try {
      const r = parseBest(await api<unknown>("/api/travel/best", { method: "POST", body: { from, adults, ...(sources?.length ? { sources } : {}), options: built.trips } }));
      if (!r) throw new Error(L("התשובה לא הובנה.", "The answer was not understood."));
      setRes(r);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!open) return <button type="button" className="tb-open" onClick={() => setOpen(true)}>🏆 {L("השוואה: מה הכי כדאי? (כמה יעדים או תאריכים, עם מזג אוויר)", "Compare: which is best? (several destinations or dates, with the weather)")}</button>;
  return (
    <section className="tb" aria-label={L("האפשרות הכי טובה", "Best option")}>
      <h3>🏆 {L("האפשרות הכי טובה", "Best option")}</h3>
      <label className="travel-field">{L("יעדים (קודי שדות, מופרדים בפסיק)", "Destinations (airport codes, comma separated)")}<input dir="ltr" value={dests} placeholder="ROM, ATH, BCN" autoCapitalize="characters" onChange={(e) => setDests(e.target.value)} /></label>
      {parsed.bad && <p className="travel-err small">{L("כל יעד הוא קוד של שלוש אותיות.", "Each destination is a 3-letter code.")}</p>}
      <div className="fl-row" role="group" aria-label={L("תאריכים להשוואה", "Dates to compare")}>
        {pairs.map((p, i) => <button key={`${p.depart}${p.back ?? ""}`} type="button" className={`fl-chip${p.on ? " on" : ""}`} aria-pressed={p.on} onClick={() => setPairs((x) => x.map((y, j) => (j === i ? { ...y, on: !y.on } : y)))}><bdi>{tripText(p.depart, p.back)}</bdi></button>)}
      </div>
      <div className="fl-row tb-add">
        <label className="travel-field">{L("יציאה", "Depart")}<input type="date" value={add.depart} onChange={(e) => setAdd({ ...add, depart: e.target.value })} /></label>
        <label className="travel-field">{L("חזרה", "Return")}<input type="date" min={add.depart || undefined} value={add.back ?? ""} onChange={(e) => setAdd({ ...add, back: e.target.value })} /></label>
        <Button disabled={!add.depart} onClick={addPair}>＋ {L("הוסף תאריכים", "Add dates")}</Button>
      </div>
      {!built.ok && !parsed.bad && <p className="small muted">{ERR[built.error]}</p>}
      <Button variant="primary" className="travel-go" disabled={busy || !built.ok || parsed.bad} onClick={() => void compare()}>{busy ? L("משווה…", "Comparing…") : L(`השווה ${built.ok ? built.trips.length : ""} אפשרויות`, `Compare ${built.ok ? built.trips.length : ""} options`)}</Button>
      {busy && <p className="small muted" role="status">{L("כל אפשרות נבדקת בנפרד, אחת אחרי השנייה. זה לוקח רגע.", "Each option is searched on its own, one after the other. This takes a moment.")}</p>}
      {err && <p className="travel-err small" role="alert" dir="auto">{err}</p>}
      {res && (
        <>
          <BestList res={res} onPick={onPick} />
          {res.errors.length > 0 && <p className="small muted" dir="auto">{res.errors.join("; ")}</p>}
          <p className="small muted">{L("מזג אוויר: ", "Weather: ")}<button type="button" className="link-btn tb-credit" onClick={() => openPage("https://open-meteo.com/")}>{res.weatherCredit}</button></p>
        </>
      )}
    </section>
  );
}

/**
 * The ranked trips: one card each with its score, price, time, stops, weather and the reasons (the Travel page's Best
 * option and the chat's best-option panel).
 *
 * @param props - `res`: the ranking; `onPick`: shows one trip's flights (the page's form, or the Travel page from the chat).
 */
function BestList({ res, onPick }: { res: BestData; onPick: (to: string, depart: string, back?: string) => void }) {
  return (
    <ol className="tb-list">
      {res.options.map((o) => {
        const t = o.price ? amountText(o.price, null, getLocale()) : undefined;
        return (
          <Card as="li" variant="bare" key={`${o.to}${o.depart}${o.return ?? ""}`} className={`tb-card${o.rank === 1 && o.price ? " top" : ""}`}>
            <div className="fl-row">
              <b className="tb-rank">#{o.rank}</b>
              <b dir="ltr">{o.to}</b>
              <span className="small muted"><bdi>{tripText(o.depart, o.return)}</bdi></span>
              <span className="tb-score" title={L("ציון משוקלל: מחיר 50%, זמן 20%, עצירות 10%, מזג אוויר 20%", "Weighted score: price 50%, time 20%, stops 10%, weather 20%")}><bdi>{o.score}</bdi>/100</span>
            </div>
            <div className="fl-row small">
              {t ? <b><bdi>{t.main}</bdi></b> : <span className="muted">{L("אין מחיר", "No price")}</span>}
              {o.overCheapest ? <span className="muted">+<bdi>{o.price?.ils !== undefined ? `₪${o.overCheapest}` : o.overCheapest}</bdi></span> : null}
              {o.minutes !== undefined && <span className="muted" dir="ltr">{durationText(o.minutes)}</span>}
              {o.stops !== undefined && <span className="muted">{o.stops === 0 ? L("ישירה", "Direct") : L(`${o.stops} עצירות`, `${o.stops} stop(s)`)}</span>}
              {o.airline && <span className="muted" dir="auto"><bdi>{o.airline}</bdi></span>}
            </div>
            {o.weather && <div className="small">{o.weather.score >= 70 ? "☀️" : o.weather.score >= 40 ? "⛅" : "🌧"} <bdi dir="ltr">{o.weather.tempMax}°C</bdi> · {L(`${o.weather.rainyDays} ימי גשם מתוך ${o.weather.days}`, `${o.weather.rainyDays} of ${o.weather.days} days rainy`)} · <span className="muted">{o.weather.kind === "forecast" ? L("תחזית", "forecast") : L("ממוצע של שנים קודמות", "past years' average")}</span></div>}
            {o.reasons.length > 0 && <div className="fl-row">{o.reasons.map((r) => <span key={r} className={`fl-chip${r === "rainy" || r === "no-price" ? " fo-out" : " acc"}`}>{REASON_TEXT[r]()}</span>)}</div>}
            <Button className="ghost" onClick={() => onPick(o.to, o.depart, o.return)}>✈ {L("הטיסות של האפשרות הזו", "Flights for this option")}</Button>
          </Card>
        );
      })}
    </ol>
  );
}

/**
 * Split tickets: the cheaper self-transfer combinations on the chosen days, each with its saving, the hub, the time
 * there (a long one is a bonus city visit) and a clear risk badge; the tickets open only through the warning sheet.
 *
 * @param props - `data`: the month search (with hubs); `depart`, `back`, `flex`: the chosen days and ± days.
 */
export function SplitTickets({ data, depart, back, flex }: { data: FlightData; depart: string; back?: string; flex: number }) {
  const [warn, setWarn] = useState<FlightOption>();
  const { deals, regular } = splitDeals(data, depart, back, flex);
  const sec: SecondCurrency | null | undefined = data.second;
  const money = (usd: number) => priceText(usd, sec ? "both" : "usd", sec, getLocale(), true);
  if (!data.hubs.length) return null;
  return (
    <section className="tb" aria-label={L("כרטיסים נפרדים", "Split tickets")}>
      <h3>✂️ {L("כרטיסים נפרדים דרך עיר ביניים", "Split tickets via a hub")}</h3>
      <p className="small muted">{L("דרך", "Via")} <bdi dir="ltr">{data.hubs.join(", ")}</bdi>{regular !== undefined && <> · {L("הכרטיס הרגיל הזול", "Cheapest normal ticket")}: <bdi>{money(regular).main}</bdi></>}</p>
      {!deals.length ? (
        <p className="small muted">{L("לא נמצא שילוב נפרד זול יותר בתאריכים האלה.", "No cheaper split combination on these days.")}</p>
      ) : (
        <ul className="tb-list">
          {deals.map((d) => (
            <Card as="li" variant="bare" key={d.option.legs.map((l) => `${l.from}${l.date}${l.flightNumber}`).join("|")} className="tb-card split">
              <div className="fl-row">
                <span className="fl-chip tb-risk">⚠ {L("חיבור עצמי: שני כרטיסים נפרדים", "Self-transfer: two separate tickets")}</span>
                {d.stopover && <span className="fl-chip acc">🏙 {L("בונוס: ביקור ב-", "Bonus: a visit to ")}<bdi dir="ltr">{d.option.hub}</bdi></span>}
              </div>
              <div className="fl-row">
                <b><bdi>{money(d.option.total).main}</bdi></b>
                {d.saving !== undefined && <span className="tb-save">{L("חיסכון", "Save")} <bdi>{money(d.saving).main}</bdi></span>}
              </div>
              <div className="small muted" dir="ltr">{d.option.legs.map((l) => `${l.from}→${l.to} ${l.date.slice(5)}`).join(" · ")}</div>
              {d.option.gapHours !== undefined && <div className="small">{L(`${Math.round(d.option.gapHours)} שעות ב-`, `${Math.round(d.option.gapHours)} h in `)}<bdi dir="ltr">{d.option.hub}</bdi></div>}
              <Button onClick={() => setWarn(d.option)}>{L("הסיכונים ופתיחת הכרטיסים", "The risks, then open the tickets")}</Button>
            </Card>
          ))}
        </ul>
      )}
      <p className="small muted">{L("בכרטיסים נפרדים אין הגנה: איחור בטיסה הראשונה לא מזכה בטיסה השנייה, ואוספים מזוודות ועוברים ביקורת בעיר הביניים.", "Separate tickets have no protection: a late first flight does not cover the second, and you collect bags and pass border control in the hub.")}</p>
      {warn && <Suspense fallback={null}><WarningSheet o={warn} d={data} mode={sec ? "both" : "usd"} onClose={() => setWarn(undefined)} /></Suspense>}
    </section>
  );
}

/** @returns The ranking kept in a chat item, or undefined when it is not one. */
function useBest(data: string | undefined): BestData | undefined {
  return useMemo(() => {
    try {
      const d = parseBest(data ? JSON.parse(data) : undefined);
      return d && d.options.length >= 2 ? d : undefined;
    } catch {
      return undefined;
    }
  }, [data]);
}

/** The best-option card in a chat message (`travel_best_option`): the winner and how many trips were compared. */
export function TravelBestCard({ item }: SurfaceCardProps) {
  const res = useBest(item.data);
  if (!res) return null;
  const top = res.options[0]!;
  const t = top.price ? amountText(top.price, null, getLocale()) : undefined;
  return (
    <Card as="button" variant="bare" type="button" className="item-card fl-card" onClick={() => openSurface(item)} aria-label={`${L("פתיחה", "Open")}: ${L("האפשרות הכי טובה", "Best option")}`}>
      <span className="item-card-icon" aria-hidden="true">🏆</span>
      <span className="item-card-text" dir="auto">
        <strong>{L(`הכי כדאי מתוך ${res.options.length}`, `Best of ${res.options.length} trips`)}</strong>
        <small><bdi dir="ltr">{top.to}</bdi> · <bdi>{tripText(top.depart, top.return)}</bdi>{t ? <> · <bdi>{t.main}</bdi></> : null}</small>
      </span>
      <span className="item-card-open">{L("פתיחה", "Open")} ›</span>
    </Card>
  );
}

/** The best-option panel: the ranked cards with the chat's frame; each card's flights open in the Travel page. */
export function TravelBestPanel({ item, full, onFull }: SurfacePanelProps) {
  const res = useBest(item.data);
  const pick = (to: string, depart: string, back?: string) => openTravelPage(prefillFromBest({ from: res?.from, to, depart, back }));
  return (
    <div className="fl-sf">
      <div className="artifact-bar">
        <button type="button" className="ghost artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</button>
        <strong className="grow" dir="auto">🏆 {L("האפשרות הכי טובה", "Best option")}</strong>
        <button type="button" className="ghost artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</button>
        <button type="button" className="ghost artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</button>
      </div>
      <div className="fl-body" dir="auto">
        {res ? (
          <>
            <BestList res={res} onPick={pick} />
            {res.errors.length > 0 && <p className="small muted" dir="auto">{res.errors.join("; ")}</p>}
            <p className="small muted">{L("ציון משוקלל: מחיר 50%, זמן 20%, עצירות 10%, מזג אוויר 20%. ", "Weighted score: price 50%, time 20%, stops 10%, weather 20%. ")}{L("מזג אוויר: ", "Weather: ")}<Button variant="link" className="tb-credit" onClick={() => openPage("https://open-meteo.com/")}>{res.weatherCredit}</Button></p>
          </>
        ) : <p className="muted small">{L("אין מה להציג.", "Nothing to show.")}</p>}
      </div>
    </div>
  );
}

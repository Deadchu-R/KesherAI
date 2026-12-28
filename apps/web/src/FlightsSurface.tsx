import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";
import { closePanel, openSurface } from "./ArtifactPanel";
import {
  OPTION_KINDS,
  anywhereRequest,
  calendarPrices,
  cityMonthRequest,
  cityName,
  parseAnywhere,
  type AnywhereCity,
  type AnywhereData,
  defaultCurrencyMode,
  cheapestDay,
  cheapestDirect,
  filterOptions,
  heatStep,
  kindCounts,
  legUrl,
  monthGrid,
  optionPath,
  parseFlightData,
  priceText,
  monthRequest,
  searchUrl,
  mayLeave,
  type DateLimits,
  type PricedDay,
  type CurrencyMode,
  type FlightData,
  type FlightOption,
  type OptionKind,
} from "./flights-surface";
import { parseMulti, type MultiData } from "./multi-city-surface";
import { getLocale, he$ } from "./i18n";
import { TravelFullButton, TravelPageButton } from "./travel-ui";
import { prefillFromFlights, prefillFull } from "./travel-prefill";
import { toast } from "./library";
import { openInBrowser, privateChoice } from "./open-in-browser";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";
import "./flights.css";
import { Segmented } from "./ui/Segmented";
import { Button } from "./ui/Button.js";
import { Card } from "./ui/Look";
import { Switch } from "./ui/Switch";
import { Dialog } from "./ui/Dialog";
import { IconButton } from "./ui/IconButton";

// The date grid and the multi-city result load when first shown: opening the flight panel stays small.
const FlightGridView = lazy(() => import("./FlightGridView").then((m) => ({ default: m.FlightGridView })));
const MultiCityResultView = lazy(() => import("./MultiCity").then((m) => ({ default: m.MultiCityResultView })));

/**
 * The flights chat surface (design boards TravelFlightsCalendar desktop + phone, TravelSelfTransferWarning): a card in
 * the message (route, month, cheapest day and price), the panel with the month heat-map calendar, the filter chips, the
 * ranked options and the self-transfer warning sheet (a bottom sheet on the phone). The logic is in flights-surface.ts.
 */

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * @returns The button text that opens a fare's page: "Open incognito" only where it really opens in a private tab of
 * KesherAI's browser (the desktop app); on the phone or remote it opens the site normally and says so.
 */
const openLabel = () => (privateChoice() === "private" ? L("פתח באינקוגניטו", "Open incognito") : L("פתח באתר", "Open on the site"));

/**
 * Opens a fare's page for the user to book himself (never with his details: KesherAI does not book or pay).
 *
 * @param url - An Aviasales address checked by `legUrl` / `searchUrl`.
 */
function openFare(url: string | undefined): void {
  if (!url) return void toast(L("אין קישור לכרטיס הזה.", "This ticket has no link."));
  // A private tab in KesherAI's browser on the desktop (fresh session, cleared on close); a plain new tab elsewhere.
  openInBrowser(url, { private: true }).then(
    (how) => how === undefined && toast(L("אין קישור לכרטיס הזה.", "This ticket has no link.")),
    (e: Error) => toast(e.message),
  );
}

/** The words of each filter chip / option kind. */
const KIND_TEXT: Record<OptionKind, () => string> = {
  direct: () => L("ישירה", "Direct"),
  "round-trip": () => L("הלוך-חזור", "Round trip"),
  "one-ways": () => L("שני כיווני-הלוך נפרדים", "Separate one-ways"),
  connection: () => L("קונקשן", "Connection"),
  "self-transfer": () => L("קונקשן מפוצל בימים", "Split connection"),
};

/** @returns "9 Mar" / "9 במרץ" for "YYYY-MM-DD" in the interface language. */
function dayText(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? date : d.toLocaleDateString(getLocale() === "he" ? "he-IL" : "en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
}

/** @returns "March 2027" / "מרץ 2027" for "YYYY-MM". */
function monthText(month: string): string {
  return new Date(`${month}-01T00:00:00Z`).toLocaleDateString(getLocale() === "he" ? "he-IL" : "en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
}

/** @returns "12 min ago" in the interface language. */
function agoText(ms: number): string {
  const min = Math.max(0, Math.round((Date.now() - ms) / 60_000));
  const rt = new Intl.RelativeTimeFormat(getLocale() === "he" ? "he" : "en", { numeric: "auto" });
  return min < 60 ? rt.format(-min, "minute") : min < 48 * 60 ? rt.format(-Math.round(min / 60), "hour") : rt.format(-Math.round(min / 1440), "day");
}

/** @returns The data an item keeps, parsed and checked once (undefined: not flight data). */
function useData(data: string | undefined): FlightData | undefined {
  return useMemo(() => {
    try {
      return data ? parseFlightData(JSON.parse(data)) : undefined;
    } catch {
      return undefined;
    }
  }, [data]);
}

/** A price with its second currency small beside it, each isolated for right-to-left text. */
function Price({ usd, mode, d, compact }: { usd: number; mode: CurrencyMode; d: Pick<FlightData, "second">; compact?: boolean }) {
  const p = priceText(usd, mode, d.second, getLocale(), compact);
  return <><b><bdi>{p.main}</bdi></b>{p.sub && <small className="fl-sub"><bdi>{p.sub}</bdi></small>}</>;
}

/** @returns The user's date limits in words ("Only from 26 Feb · home by 10 Mar"). */
function limitsText(l: DateLimits): string {
  return [
    l.earliest && l.latest ? L(`יציאה בין ${dayText(l.earliest)} ל-${dayText(l.latest)}`, `Leaving ${dayText(l.earliest)} to ${dayText(l.latest)}`) : l.earliest ? L(`יציאה מ-${dayText(l.earliest)} בלבד`, `Leaving from ${dayText(l.earliest)} only`) : l.latest ? L(`יציאה עד ${dayText(l.latest)}`, `Leaving by ${dayText(l.latest)}`) : "",
    l.latestReturn ? L(`חזרה עד ${dayText(l.latestReturn)}`, `home by ${dayText(l.latestReturn)}`) : "",
  ].filter(Boolean).join(" · ");
}

/** The closest priced days, marked as not the ones asked for. */
function Nearest({ days, d, mode }: { days: PricedDay[]; d: FlightData; mode: CurrencyMode }) {
  return (
    <>
      {L("תאריכים קרובים (לא מה שביקשתם)", "Closest other dates (not what you asked)")}:{" "}
      {days.map((n, i) => <span key={`${n.date}${n.back ?? ""}`}>{i > 0 && ", "}<bdi>{dayText(n.date)}{n.back ? ` – ${dayText(n.back)}` : ""}</bdi> <Price usd={n.price} mode={mode} d={d} /></span>)}
    </>
  );
}

/** The day (or pair) the user asked about: its price, or that there is none and what is close. */
function Asked({ d, mode }: { d: FlightData; mode: CurrencyMode }) {
  const a = d.asked;
  const when = a ? <bdi>{dayText(a.depart)}{a.back ? ` – ${dayText(a.back)}` : ""}</bdi> : null;
  if (a?.price !== undefined) return <>{when}: <Price usd={a.price} mode={mode} d={d} /></>;
  return (
    <>
      {a ? <>{L("אין מחיר ל-", "No price for ")}{when}</> : L("אין מחיר בתאריכים שלכם בחודש הזה", "No price in your dates this month")}
      {d.nearest && <> · <Nearest days={d.nearest} d={d} mode={mode} /></>}
    </>
  );
}

/**
 * The card in the message: route, month, the cheapest day and its price (and the cheapest direct one), Open.
 *
 * @param props - `item`: the flights item (its data is the tool's price data).
 */
export function FlightsCard({ item }: SurfaceCardProps) {
  const d = useData(item.data);
  const any = useAnywhere(item.data);
  const multi = useMulti(item.data);
  if (multi) {
    return (
      <Card as="button" variant="bare" type="button" className="item-card fl-card" onClick={() => openSurface(item)} aria-label={`${L("פתיחה", "Open")}: ${L("טיול כמה ערים", "Multi-city trip")}`}>
        <span className="item-card-icon" aria-hidden="true">✈</span>
        <span className="item-card-text" dir="auto">
          <strong><bdi dir="ltr">{[multi.legs[0]!.from, ...multi.legs.map((l) => l.to)].join(" → ")}</bdi></strong>
          <small>{multi.total !== undefined ? <>{L("סה\"כ", "Total")}: <bdi>{multi.totalIls !== undefined ? `₪${Math.round(multi.totalIls)}` : `$${Math.round(multi.total)}`}</bdi> · {L("כרטיסים נפרדים", "separate tickets")}</> : L("לחלק מהקטעים אין מחיר.", "Some legs have no price.")}</small>
        </span>
        <span className="item-card-open">{L("פתיחה", "Open")} ›</span>
      </Card>
    );
  }
  if (any) {
    const low = any.cities[0];
    return (
      <Card as="button" variant="bare" type="button" className="item-card fl-card" onClick={() => openSurface(item)} aria-label={`${L("פתיחה", "Open")}: ${L("טיסות לכל מקום מ-", "Flights anywhere from ")}${any.from}`}>
        <span className="item-card-icon" aria-hidden="true">✈</span>
        <span className="item-card-text" dir="auto">
          <strong><bdi dir="ltr">{any.from}</bdi> → {L("לכל מקום", "Anywhere")}{any.month ? <> · <bdi>{monthText(any.month)}</bdi></> : null}</strong>
          {low ? <small>{L("הכי זול", "Cheapest")}: <bdi>{cityLabel(low.city)}</bdi> · <Price usd={low.price} mode={defaultCurrencyMode(any.second)} d={any} /></small> : <small className="muted">{L("לא נמצאו יעדים עם מחיר.", "No destinations with a price were found.")}</small>}
        </span>
        <span className="item-card-open">{L("פתיחה", "Open")} ›</span>
      </Card>
    );
  }
  if (!d) return null;
  const low = cheapestDay(d.calendar.out);
  const direct = cheapestDirect(d.calendar.out);
  const mode: CurrencyMode = defaultCurrencyMode(d.second);
  return (
    <Card as="button" variant="bare" type="button" className="item-card fl-card" onClick={() => openSurface(item)} aria-label={`${L("פתיחה", "Open")}: ${L("טיסות", "Flights")} ${d.from} ${d.to}`}>
      <span className="item-card-icon" aria-hidden="true">✈</span>
      <span className="item-card-text" dir="auto">
        <strong><bdi dir="ltr">{d.from} {d.returnMonth ? "⇄" : "→"} {d.to}</bdi> · <bdi>{monthText(d.month)}</bdi></strong>
        {d.limits && <small className="fl-limit">{limitsText(d.limits)}</small>}
        {d.asked || (!low && d.nearest) ? (
          <small><Asked d={d} mode={mode} /></small>
        ) : low ? (
          <small>
            {L("יום הכי זול", "Cheapest day")}: <bdi>{dayText(low.date)}</bdi> · <Price usd={low.price} mode={mode} d={d} />
            {direct && direct.date !== low.date && <> · {L("ישירה", "direct")} <Price usd={direct.price} mode={mode} d={d} /></>}
          </small>
        ) : (
          <small className="muted">{d.limits ? L("לא נמצאו מחירים בתאריכים שלכם בחודש הזה.", "No prices found in your dates this month.") : L("לא נמצאו מחירים לחודש הזה.", "No prices found for this month.")}</small>
        )}
      </span>
      <span className="item-card-open">{L("פתיחה", "Open")} ›</span>
    </Card>
  );
}

/** The month calendar: 7 columns from Sunday, each day coloured cheapest green → most expensive red. */
function Calendar({ d, prices, mode, day, onDay }: { d: FlightData; prices: Map<string, number>; mode: CurrencyMode; day?: string; onDay: (date?: string) => void }) {
  const { lead, days } = monthGrid(d.month);
  const vals = [...prices.values()];
  const lo = vals.length ? Math.min(...vals) : 0;
  const hi = vals.length ? Math.max(...vals) : 0;
  const loc = getLocale() === "he" ? "he-IL" : "en-US";
  // 2027-03-07 was a Sunday: the 7 weekday names in the interface language.
  const names = Array.from({ length: 7 }, (_, i) => new Date(Date.UTC(2027, 2, 7 + i)).toLocaleDateString(loc, { weekday: "narrow", timeZone: "UTC" }));
  return (
    <div className="fl-cal" role="group" aria-label={L("מחיר לכל יום יציאה", "Price per departure day")}>
      {names.map((n, i) => <div key={`w${i}`} className="fl-dw" aria-hidden="true">{n}</div>)}
      {Array.from({ length: lead }, (_, i) => <div key={`e${i}`} className="fl-day empty" aria-hidden="true" />)}
      {days.map((date) => {
        const p = prices.get(date);
        const n = Number(date.slice(8));
        if (!mayLeave(date, d.limits)) return <div key={date} className="fl-day out"><small>{n}</small><span aria-label={L("מחוץ לתאריכים שלכם", "outside your dates")}>–</span></div>;
        if (p === undefined) return <div key={date} className="fl-day none"><small>{n}</small><span aria-label={L("אין מחיר", "no price")}>–</span></div>;
        const t = priceText(p, mode, d.second, getLocale(), true);
        const min = p === lo;
        return (
          <Button key={date} type="button" className={`fl-day fl-h${heatStep(p, lo, hi)}${min ? " min" : ""}${day === date ? " on" : ""}`} aria-pressed={day === date} onClick={() => onDay(day === date ? undefined : date)} aria-label={`${dayText(date)}: ${t.main}${t.sub ? ` (${t.sub})` : ""}${min ? `, ${L("הכי זול", "cheapest")}` : ""}`}>
            <small>{n}</small>
            <b><bdi>{t.main}</bdi></b>
            {t.sub && <u><bdi>{t.sub}</bdi></u>}
          </Button>
        );
      })}
    </div>
  );
}

/** @returns The small line under an option's title: tickets, the connection, the wait in the hub. */
function optionNote(o: FlightOption): string {
  const hub = o.hub ? ` ${o.hub}` : "";
  switch (o.kind) {
    case "self-transfer": {
      const wait = o.gapDays ? L(`${o.gapDays} ימים ב${hub}`, `${o.gapDays} day(s) in${hub}`) : o.gapHours !== undefined ? L(`${o.gapHours} שעות ב${hub}`, `${o.gapHours} h in${hub}`) : "";
      return [L("שני כרטיסים נפרדים", "Two separate tickets"), wait].filter(Boolean).join(" · ");
    }
    case "connection": return L(`כרטיס אחד · ${o.legs[0]?.transfers ?? 1} עצירות`, `One ticket · ${o.legs[0]?.transfers ?? 1} stop(s)`);
    case "one-ways": return L("שני כרטיסים בכיוון אחד", "Two one-way tickets");
    case "round-trip": return L("כרטיס הלוך-חזור אחד", "One return ticket");
    default: return L("טיסה ישירה", "Direct flight");
  }
}

/** One ranked option: dates, cities, price, its chips and the buttons that open its pages. */
function OptionRow({ o, d, mode, onWarn }: { o: FlightOption; d: FlightData; mode: CurrencyMode; onWarn: (o: FlightOption) => void }) {
  const first = o.legs[0]!;
  const last = o.legs[o.legs.length - 1]!;
  const end = first.returnDate ?? (o.kind === "one-ways" ? last.date : undefined);
  const self = o.kind === "self-transfer";
  return (
    <div className={`fl-opt${self ? " st" : ""}`}>
      <div className="fl-row">
        <div className="fl-grow" dir="auto">
          <b><bdi>{dayText(first.date)}{end ? ` – ${dayText(end)}` : ""}</bdi></b> · <bdi dir="ltr">{optionPath(o)}</bdi>
          <div className="small muted">{optionNote(o)}</div>
        </div>
        <div className="fl-pr"><Price usd={o.total} mode={mode} d={d} /></div>
      </div>
      <div className="fl-row">
        {self
          ? <span className="fl-chip bad">⚠ {L("ללא אחריות על חיבור · בדקו ויזה ומזוודות", "No connection protection · check visa and bags")}</span>
          : <span className="fl-chip good">{o.direct ? L("ישירה", "Direct") : o.kind === "one-ways" ? L("שני כרטיסים", "Two tickets") : L("כרטיס אחד · מוגן בחיבור", "One ticket · connection protected")}</span>}
        <span className="fl-chip">{KIND_TEXT[o.kind]()}</span>
      </div>
      <div className="fl-row">
        {self ? (
          <>
            <Button type="button" className="fl-grow" onClick={() => onWarn(o)}>{openLabel()}</Button>
            <Button type="button" onClick={() => onWarn(o)}>⚠ {L("מה צריך לבדוק", "What to check")}</Button>
          </>
        ) : o.legs.length > 1 ? (
          o.legs.map((l, i) => <Button key={i} type="button" className="fl-grow" onClick={() => openFare(legUrl(l))}><span>{openLabel()} · <bdi dir="ltr">{l.from} → {l.to}</bdi></span></Button>)
        ) : (
          <Button type="button" className="fl-grow" onClick={() => openFare(legUrl(first))}>{openLabel()}</Button>
        )}
      </div>
    </div>
  );
}

/** The lines of the warning sheet, one per warning the option carries (split-search.ts `SplitWarning`). */
const WARNING_TEXT: Record<string, { icon: string; title: () => string; text: (o: FlightOption) => string }> = {
  "self-transfer": { icon: "⏰", title: () => L("חיבור שהוחמץ", "Missed connection"), text: () => L("אם טיסה א׳ מתעכבת או מתבטלת, אין החזר ואין טיסה חלופית בחינם בכרטיס ב׳.", "If flight 1 is late or cancelled, ticket 2 gives no refund and no free new flight.") },
  "check-visa": { icon: "🛂", title: () => L("ויזה ואישור כניסה", "Visa and entry"), text: () => L("יוצאים מאזור הטרמינל ונכנסים למדינה. בדקו לפי הדרכון אם צריך ויזת מעבר או אישור כניסה.", "You leave the terminal and enter the country. Check for your passport whether you need a transit visa or entry permit.") },
  "recheck-bags": { icon: "🧳", title: () => L("מזוודות", "Bags"), text: () => L("צריך לאסוף מזוודות ולהפקיד מחדש. בדקו את כללי הכבודה והמחיר בכל כרטיס בנפרד.", "You collect your bags and check them in again. Check the bag rules and price of each ticket.") },
  "min-connection": { icon: "🕒", title: () => L("זמן בין הטיסות", "Time between flights"), text: () => L("באותו יום: לפחות 3 שעות, ועדיף לילה.", "On the same day: at least 3 hours; a night is better.") },
};

/**
 * The self-transfer warning (a bottom sheet on the phone, a dialog on the computer): the two tickets, the time between
 * them, every risk, and "I read" before the buttons that open the tickets' pages.
 */
export function WarningSheet({ o, d, mode, onClose }: { o: FlightOption; d: FlightData; mode: CurrencyMode; onClose: () => void }) {
  const [read, setRead] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // Focus moves into the sheet once.
    closeRef.current?.focus();
  }, []);
  const he = getLocale() === "he";
  const ticket = (i: number) => (he ? ["כרטיס א׳", "כרטיס ב׳", "כרטיס ג׳"][i] ?? `כרטיס ${i + 1}` : `Ticket ${String.fromCharCode(65 + i)}`);
  const gap = o.gapDays ? L(`${o.gapDays} ימים`, `${o.gapDays} day(s)`) : o.gapHours !== undefined ? L(`${o.gapHours} שעות`, `${o.gapHours} h`) : "";
  return (
    <Dialog open bare onClose={onClose} backdropClassName="fl-sheet-bg" className="fl-sheet" boxProps={{ "aria-labelledby": "fl-sheet-title", dir: "auto" }}>
      <div className="fl-grab" aria-hidden="true" />
      <div className="fl-row">
        <h2 id="fl-sheet-title" className="fl-grow">⚠ {L("חיבור עצמי · שני כרטיסים נפרדים", "Self-transfer · two separate tickets")}</h2>
        <Button ref={closeRef} type="button" className="ghost" aria-label={L("סגור", "Close")} onClick={onClose}>✕</Button>
      </div>
      <p className="small">{L("כאן אתם מחברים בעצמכם שני כרטיסים. חברת התעופה השנייה לא אחראית אם הראשונה מתעכבת.", "Here you connect two tickets yourself. The second airline is not responsible if the first is late.")}</p>
      {o.legs.map((l, i) => (
        <div key={i}>
          {i > 0 && gap && <div className="small fl-good">⏱ {L("זמן בין הטיסות", "Time between flights")}: <bdi>{gap}</bdi>{o.hub ? <> · <bdi dir="ltr">{o.hub}</bdi></> : null}</div>}
          <div className="fl-leg">
            <span className="fl-chip acc">{ticket(i)}</span>
            <div className="fl-grow">
              <b><bdi dir="ltr">{l.from} → {l.to}</bdi></b>
              <div className="small muted"><bdi>{dayText(l.date)}</bdi>{l.departAt ? <> · <bdi dir="ltr">{l.departAt.slice(11, 16)}</bdi></> : null}{l.airline ? <> · <bdi dir="ltr">{l.airline}{l.flightNumber ? ` ${l.flightNumber}` : ""}</bdi></> : null}</div>
            </div>
            <span className="fl-pr"><Price usd={l.price} mode={mode} d={d} /></span>
          </div>
        </div>
      ))}
      <ul className="fl-warns">
        {o.warnings.map((w) => WARNING_TEXT[w]).filter((w) => !!w).map((w) => (
          <li key={w.icon}><span aria-hidden="true">{w.icon}</span><div><b>{w.title()}</b><div className="small muted">{w.text(o)}</div></div></li>
        ))}
      </ul>
      <Switch checked={read} className="fl-read" showState={false} onChange={(on) => setRead(on)} label={L("קראתי. אני מבין שאין אחריות על החיבור וההזמנה בידיים שלי.", "I read this. I understand the connection is not protected and the booking is mine.")} />
      <div className="fl-row">
        {o.legs.map((l, i) => (
          <Button key={i} type="button" variant={i === 0 ? "primary" : "normal"} className="fl-grow" disabled={!read} onClick={() => openFare(legUrl(l))}><span>{openLabel()} · {ticket(i)}</span></Button>
        ))}
      </div>
      <p className="small muted">{L("KesherAI לא מזמין ולא מקליד פרטי תשלום.", "KesherAI never books or types payment details.")}</p>
    </Dialog>
  );
}

/**
 * The panel: the heat-map calendar for the month (tap a day for its options and its search page), the currency toggle,
 * the filter chips, the ranked options, and the warning sheet of a self-transfer. ‹ › ask the chat for the month before
 * or after (the phone does the same: view + ask).
 *
 * @param props - `item`: the flights item; `full` / `onFull`: full screen.
 */
export function FlightsPanel(props: SurfacePanelProps) {
  const any = useAnywhere(props.item.data);
  const multi = useMulti(props.item.data);
  if (multi) return <MultiPanel {...props} data={multi} />;
  return any ? <AnywherePanel {...props} first={any} /> : <MonthPanel {...props} />;
}

/** The parsed multi-city answer of an item, or undefined. */
function useMulti(data: string | undefined): MultiData | undefined {
  return useMemo(() => {
    try {
      return parseMulti(JSON.parse(data ?? "null"));
    } catch {
      return undefined;
    }
  }, [data]);
}

/** The panel of a multi-city answer. */
function MultiPanel({ full, onFull, data }: SurfacePanelProps & { data: MultiData }) {
  return (
    <div className="fl-sf">
      <div className="artifact-bar">
        <Button type="button" className="ghost artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</Button>
        <strong className="grow" dir="auto">✈ {L("כמה ערים", "Multi-city")}</strong>
        <IconButton type="button" className="artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</IconButton>
        <IconButton type="button" className="artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</IconButton>
      </div>
      <div className="fl-body" dir="auto"><Suspense fallback={<p className="muted small">…</p>}><MultiCityResultView data={data} /></Suspense></div>
    </div>
  );
}

/** @returns "Athens" (or the code alone when the name is not known). */
const cityLabel = (code: string) => cityName(code, getLocale() === "he") || code;

/** The parsed "anywhere" answer of an item, or undefined. */
function useAnywhere(data: string | undefined): AnywhereData | undefined {
  return useMemo(() => {
    try {
      return parseAnywhere(JSON.parse(data ?? "null"));
    } catch {
      return undefined;
    }
  }, [data]);
}

/**
 * "Anywhere": city cards, cheapest first. A tap asks the server for that city's month and shows the calendar panel,
 * with a way back to the list. No chat message and no model turn.
 *
 * @param props - The panel props and `first`: the list.
 */
function AnywherePanel({ item, full, onFull, first }: SurfacePanelProps & { first: AnywhereData }) {
  const [city, setCity] = useState<FlightData>();
  const [busy, setBusy] = useState("");
  const open = async (c: AnywhereCity) => {
    setBusy(c.city);
    try {
      const req = cityMonthRequest(first, c);
      const r = await api<{ surface?: { data: unknown } }>(req.path, { method: "POST", body: req.body });
      const next = parseFlightData(r.surface?.data);
      if (!next) throw new Error(L("אין מחירים לחודש הזה.", "No prices for that month."));
      setCity(next);
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  if (city) {
    return (
      <>
        <div className="fl-row fl-back"><Button type="button" onClick={() => setCity(undefined)}>‹ {L("כל היעדים", "All destinations")}</Button></div>
        <MonthPanel item={{ ...item, data: JSON.stringify(city) }} full={full} onFull={onFull} />
      </>
    );
  }
  return (
    <div className="fl-sf">
      <div className="artifact-bar">
        <Button type="button" className="ghost artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</Button>
        <strong className="grow" dir="auto">✈ {L("לכל מקום", "Anywhere")} · <bdi>{first.from}</bdi></strong>
        <IconButton type="button" className="artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</IconButton>
        <IconButton type="button" className="artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</IconButton>
      </div>
      <div className="fl-body" dir="auto">
        <h2>{L("מ-", "From ")}<bdi dir="ltr">{first.from}</bdi> {L("לכל מקום", "to anywhere")}{first.month ? <> · <bdi>{monthText(first.month)}</bdi></> : null}</h2>
        {first.cities.length === 0 && <p className="muted small">{L("לא נמצאו יעדים עם מחיר. נסו בלי חודש, חודש אחר או שדה תעופה קרוב.", "No destinations with a price were found. Try without a month, another month or a nearby airport.")}</p>}
        <div className="fl-cities">
          {first.cities.map((c) => (
            <Button key={c.city} type="button" className="fl-city" disabled={!!busy} onClick={() => void open(c)}>
              <span><b><bdi>{cityLabel(c.city)}</bdi></b> <small className="muted"><bdi dir="ltr">{c.city}</bdi></small></span>
              <span><Price usd={c.price} mode={defaultCurrencyMode(first.second)} d={first} /></span>
              <small className="muted"><bdi>{dayText(c.date)}</bdi> · {c.transfers ? L(`${c.transfers} עצירות`, `${c.transfers} stop(s)`) : L("ישירה", "direct")}{busy === c.city ? ` · ${L("טוען…", "Loading…")}` : ""}</small>
            </Button>
          ))}
        </div>
        <p className="fl-note small">{L("מחיר לכיוון אחד, ממטמון של חיפושים מ-48 השעות האחרונות. הקשה על עיר פותחת את לוח החודש שלה.", "One-way prices cached from searches in the last 48 h. Tap a city for its month calendar.")}</p>
        <div className="fl-src small muted">
          <span>{L("מחירים", "Prices")}: <bdi dir="ltr">{first.source || "Travelpayouts"}</bdi>{first.fetchedAt ? <> · <bdi>{agoText(first.fetchedAt)}</bdi></> : null}{first.stale ? ` · ${L("חלק מהמחירים ישנים", "some prices are old")}` : ""}</span>
        </div>
      </div>
    </div>
  );
}

/** The month calendar panel of one route. */
function MonthPanel({ item, full, onFull }: SurfacePanelProps) {
  const first = useData(item.data);
  const [any, setAny] = useState<AnywhereData>();
  // ‹ › load the other month straight from the server (the same tool the chat uses): no chat message, no model turn.
  const [live, setLive] = useState<FlightData>();
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<"calendar" | "grid">("calendar");
  const seen = useRef(new Map<string, FlightData>());
  const d = live ?? first;
  const [mode, setMode] = useState<CurrencyMode>(defaultCurrencyMode(d?.second));
  const [on, setOn] = useState<ReadonlySet<OptionKind>>(new Set());
  // A one-day question opens on that day.
  const [day, setDay] = useState<string | undefined>(first?.asked && !first.asked.back && first.asked.price !== undefined ? first.asked.depart : undefined);
  const [warn, setWarn] = useState<FlightOption>();
  const counts = useMemo(() => kindCounts(d?.options ?? []), [d]);
  const prices = useMemo(() => (d ? calendarPrices(d, on) : new Map<string, number>()), [d, on]);
  const list = useMemo(() => filterOptions(d?.options ?? [], on, day), [d, on, day]);
  if (!d) return <p className="muted small fl-body">{L("אין נתוני טיסות להצגה.", "No flight data to show.")}</p>;
  const toggle = (k: OptionKind) => setOn((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const askAnywhere = async () => {
    setBusy(true);
    try {
      const req = anywhereRequest({ from: d.from, month: d.month, second: d.second, limits: d.limits });
      const r = await api<{ surface?: { data: unknown } }>(req.path, { method: "POST", body: req.body });
      const next = parseAnywhere(r.surface?.data);
      if (!next) throw new Error(L("אין יעדים להצגה.", "No destinations to show."));
      setAny(next);
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (any) return <AnywherePanel item={item} full={full} onFull={onFull} first={any} />;
  const askMonth = async (by: number) => {
    const req = monthRequest(d, by);
    const key = JSON.stringify(req.body);
    const hit = seen.current.get(key);
    if (hit) {
      setLive(hit);
      setDay(undefined);
      return;
    }
    setBusy(true);
    try {
      const r = await api<{ surface?: { data: unknown } }>(req.path, { method: "POST", body: req.body });
      const next = parseFlightData(r.surface?.data);
      if (!next) throw new Error(L("אין מחירים לחודש הזה.", "No prices for that month."));
      seen.current.set(key, next);
      setLive(next);
      setDay(undefined);
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const s = d.second;
  return (
    <div className="fl-sf">
      <div className="artifact-bar">
        <Button type="button" className="ghost artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</Button>
        <strong className="grow" dir="auto">✈ {L("טיסות", "Flights")} · <bdi>{monthText(d.month)}</bdi></strong>
        <TravelPageButton prefill={prefillFromFlights(d)} />
        <TravelFullButton prefill={prefillFull({ from: d.from, to: d.to, city: cityName(d.to, false) })} />
        <IconButton type="button" className="artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</IconButton>
        <IconButton type="button" className="artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</IconButton>
      </div>
      <div className="fl-body" dir="auto">
        <h2><bdi dir="ltr">{d.from} {d.returnMonth ? "⇄" : "→"} {d.to}</bdi> · <bdi>{monthText(d.month)}</bdi>{d.returnMonth && d.returnMonth !== d.month ? <> · {L("חזרה", "back")} <bdi>{monthText(d.returnMonth)}</bdi></> : null}</h2>
        {d.limits && <p className="small fl-limit">{limitsText(d.limits)}</p>}
        {(d.asked || d.nearest) && <p className="small fl-note"><Asked d={d} mode={mode} /></p>}
        <div className="fl-row">
          <span className="fl-seg">
            <IconButton type="button" disabled={busy} onClick={() => void askMonth(-1)} aria-label={L("החודש הקודם", "Previous month")}>‹</IconButton>
            <span className="on"><bdi>{monthText(d.month)}</bdi></span>
            <IconButton type="button" disabled={busy} onClick={() => void askMonth(1)} aria-label={L("החודש הבא", "Next month")}>›</IconButton>
          </span>
          <Button type="button" className="fl-chip" disabled={busy} onClick={() => void askAnywhere()}>🌍 {L("לכל מקום", "Anywhere")}</Button>
          <span className="fl-grow" />
          {s && (
            <Segmented kind="pressed" className="inline" aria-label={L("מטבע", "Currency")} value={mode} onChange={setMode}
              options={(["usd", "both", "second"] as const).map((m) => ({ id: m, label: <bdi>{m === "usd" ? "USD" : m === "second" ? s.currency : `USD + ${s.currency}`}</bdi> }))} />
          )}
        </div>
        {d.grid && d.grid.departDates.length > 0 && d.grid.returnDates.length > 0 && (
          <div className="fl-row">
            <Segmented kind="pressed" className="inline" aria-label={L("תצוגה", "View")} value={view} onChange={setView}
              options={[{ id: "calendar", label: L("לוח חודשי", "Month calendar") }, { id: "grid", label: L("טבלת תאריכים", "Date grid") }]} />
          </div>
        )}
        {view === "grid" && d.grid && d.grid.departDates.length > 0 && d.grid.returnDates.length > 0 && <Suspense fallback={<p className="muted small">…</p>}><FlightGridView key={`${d.from}${d.to}${d.month}${d.returnMonth ?? ""}`} grid={d.grid} from={d.from} to={d.to} second={d.second} limits={d.limits} /></Suspense>}
        <div className="fl-row" role="group" aria-label={L("סינון", "Filter")}>
          {OPTION_KINDS.map((k) => (
            <Button key={k} type="button" className={`fl-chip${on.has(k) ? " on" : ""}`} aria-pressed={on.has(k)} disabled={!counts[k] && !on.has(k)} onClick={() => toggle(k)}>{KIND_TEXT[k]()} <bdi>{counts[k]}</bdi></Button>
          ))}
        </div>
        {view === "calendar" && <div className="fl-legend" aria-hidden="true"><span>{L("זול", "cheap")}</span><i /><span>{L("יקר", "expensive")}</span></div>}
        {view === "calendar" && <Calendar d={d} prices={prices} mode={mode} day={day} onDay={setDay} />}
        <p className="small muted">{L("המחיר הזול ביותר ליום יציאה. ★ = היום הזול ביותר. הקשה על יום מציגה את האפשרויות שלו.", "The cheapest price per departure day. ★ = the cheapest day. Tap a day for its options.")}</p>
        {day && (
          <div className="fl-row fl-dayline">
            <b className="fl-grow">{L("אפשרויות ב-", "Options on ")}<bdi>{dayText(day)}</bdi></b>
            <Button type="button" onClick={() => openFare(searchUrl(d.from, d.to, day))}>{openLabel()}</Button>
            <Button type="button" className="ghost" onClick={() => setDay(undefined)}>{L("הכל", "Show all")}</Button>
          </div>
        )}
        <h3>{L("האפשרויות הזולות ביותר", "Cheapest options")}</h3>
        {list.length ? list.map((o, i) => <OptionRow key={`${o.kind}:${i}:${o.legs.map((l) => l.date).join()}`} o={o} d={d} mode={mode} onWarn={setWarn} />) : <p className="muted small">{L("אין אפשרויות לסינון הזה.", "No options for this filter.")}</p>}
        <p className="fl-note small">{L("KesherAI לא מזמין ולא מקליד פרטי תשלום. הכפתור פותח את דף הטיסה באתר, וההזמנה אצלכם.", "KesherAI never books or types payment details. The button opens the flight's page on the site; the booking is yours.")}</p>
        <div className="fl-src small muted">
          <span>{L("מחירים", "Prices")}: <bdi dir="ltr">{d.source || "Travelpayouts"}</bdi>{d.fetchedAt ? <> · <bdi>{agoText(d.fetchedAt)}</bdi></> : null}{d.stale ? ` · ${L("חלק מהמחירים ישנים", "some prices are old")}` : ""}</span>
          {s ? <span><bdi dir="ltr">1 USD = {s.rate.toFixed(2)} {s.currency}</bdi> · ECB <bdi dir="ltr">{s.date}</bdi>{s.stale ? ` · ${L("שער ישן", "old rate")}` : ""}</span> : s === null ? <span>{L("אין שער למטבע השני כרגע: רק דולרים.", "No rate for the second currency now: USD only.")}</span> : null}
          {d.errors.length > 0 && <span>{L("לא נמצא", "Not found")}: <bdi dir="ltr">{d.errors.join("; ")}</bdi></span>}
          <span>{L("המחירים הם הערכה (תעריפים מ-48 השעות האחרונות); המחיר האמיתי באתר.", "Prices are a guide (fares from the last 48 h); the site has the real price.")}</span>
        </div>
      </div>
      {warn && <WarningSheet o={warn} d={d} mode={mode} onClose={() => setWarn(undefined)} />}
    </div>
  );
}

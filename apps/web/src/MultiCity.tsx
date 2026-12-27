import { useEffect, useRef, useState } from "react";
import { safeFlightUrl } from "./travel-price";
import type { MultiData } from "./multi-city-surface";
import { L, dayText, openLabel, openPage } from "./travel-ui";
import "./flights.css";
import { Button } from "./ui/Button";

/** The multi-city result: a price for each leg, the total, and a warning before any page is opened. */

const SITE: Record<string, string> = { google: "Google Flights", skyscanner: "Skyscanner", kayak: "Kayak" };

const WARNINGS: Record<string, () => string> = {
  "separate-tickets": () => L("אלה כרטיסים נפרדים: איחור או ביטול בטיסה אחת לא מגן על הבאה, ומזוודות משולמות ונמסרות מחדש בכל כרטיס.", "These are separate tickets: a late or cancelled flight does not protect the next one, and bags are paid and checked in again on each."),
  "same-day": () => L("שתי טיסות באותו יום: בדקו שיש מספיק זמן ביניהן.", "Two flights are on the same day: check there is enough time between them."),
  "surface-gap": () => L("טיסה מתחילה במקום אחר מזה שהקודמת נחתה בו: את הדרך ביניהם עושים לבד.", "A flight starts somewhere else than where the one before landed: you get there yourself."),
  "missing-price": () => L("לחלק מהקטעים אין מחיר, ולכן אין סה\"כ.", "Some legs have no price, so there is no total."),
};

const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const ils = (n: number) => `₪${Math.round(n).toLocaleString("en-US")}`;

/** The warning sheet shown before a page opens (a bottom sheet on the phone). */
function Confirm({ warnings, url, onClose }: { warnings: string[]; url: string; onClose: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close.current();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <div className="fl-sheet-bg" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="fl-sheet" role="dialog" aria-modal="true" aria-label={L("לפני שפותחים", "Before you open")} dir="auto">
        <h2>⚠ {L("לפני שפותחים", "Before you open")}</h2>
        <ul>{warnings.map((w) => WARNINGS[w] && <li key={w} className="small">{WARNINGS[w]()}</li>)}</ul>
        <p className="small muted">{L("KesherAI לא מזמין ולא מקליד פרטי תשלום.", "KesherAI never books or types payment details.")}</p>
        <div className="fl-row">
          <Button variant="primary" type="button" className="fl-grow" onClick={() => { openPage(url); onClose(); }}>{openLabel()}</Button>
          <Button ref={ref} type="button" className="fl-grow" onClick={onClose}>{L("ביטול", "Cancel")}</Button>
        </div>
      </div>
    </div>
  );
}

/**
 * The result of a multi-city search, on the Travel page and in the chat's panel.
 *
 * @param props - `data`: the checked answer.
 */
export function MultiCityResultView({ data }: { data: MultiData }) {
  const [ask, setAsk] = useState<string>();
  const open = (url: string | undefined) => url && setAsk(url);
  return (
    <div className="fl-multi" dir="auto">
      {data.legs.map((l, i) => (
        <div key={i} className="fl-opt">
          <div className="fl-row">
            <span className="fl-grow"><b><bdi dir="ltr">{l.from} → {l.to}</bdi></b> · <bdi>{dayText(l.date)}</bdi></span>
            {l.price !== undefined ? <span><b><bdi>{l.ils !== undefined ? ils(l.ils) : usd(l.price)}</bdi></b>{l.ils !== undefined && <small className="fl-sub"><bdi>{usd(l.price)}</bdi></small>}</span> : <span className="muted small">{L("אין מחיר", "No price")}</span>}
          </div>
          {l.price !== undefined && <div className="small muted"><bdi dir="ltr">{[l.airline, l.source].filter(Boolean).join(" · ")}</bdi>{l.stops !== undefined && <> · {l.stops ? L(`${l.stops} עצירות`, `${l.stops} stop(s)`) : L("ישירה", "direct")}</>}</div>}
          {safeFlightUrl(l.url) && <Button type="button" onClick={() => open(safeFlightUrl(l.url))}>{openLabel()}</Button>}
        </div>
      ))}
      <div className="fl-opt">
        <div className="fl-row">
          <b className="fl-grow">{L("סה\"כ בכרטיסים נפרדים", "Total, separate tickets")}</b>
          {data.total !== undefined ? <b><bdi>{data.totalIls !== undefined ? ils(data.totalIls) : usd(data.total)}</bdi></b> : <span className="muted small">{L("אין", "none")}</span>}
        </div>
        {data.ticket && <div className="fl-row"><span className="fl-grow">{L("כרטיס אחד לכל הקטעים (Duffel)", "One ticket for all legs (Duffel)")}{data.ticket.airline ? <> · <bdi>{data.ticket.airline}</bdi></> : null}</span><b><bdi dir="ltr">{Math.round(data.ticket.price)} {data.ticket.currency}</bdi></b></div>}
      </div>
      <ul className="small muted">{data.warnings.map((w) => WARNINGS[w] && <li key={w}>{WARNINGS[w]()}</li>)}</ul>
      <div className="fl-row">
        {data.links.map((l) => safeFlightUrl(l.url) && <button key={l.site} type="button" className="fl-grow" onClick={() => open(safeFlightUrl(l.url))}><bdi>{SITE[l.site] ?? l.site}</bdi></button>)}
      </div>
      <p className="small muted">{L("קישורי החיפוש לא נבדקו בכל האתרים: ודאו שם שהקטעים והתאריכים נכונים.", "The search links are not checked on every site: make sure the legs and dates are right there.")}</p>
      {data.errors.length > 0 && <p className="small muted" dir="auto">{data.errors.join("; ")}</p>}
      {ask && <Confirm warnings={data.warnings} url={ask} onClose={() => setAsk(undefined)} />}
    </div>
  );
}

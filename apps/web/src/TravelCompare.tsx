import { useMemo } from "react";
import { closePanel, openSurface } from "./ArtifactPanel";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";
import { L } from "./travel-ui";
import { compareSaved, parseSaved, savedName, type CompareKey, type SavedData, type SavedLayoverData } from "./travel-saved";
import "./flights.css";
import "./travel-saved.css";
import { Card } from "./ui/Look";
import { Button } from "./ui/Button";
import { IconButton } from "./ui/IconButton";

/**
 * The side-by-side comparison of 2-4 saved options (design boards TravelSavedCompare and TravelCompareInChat, desktop
 * + phone): one column per option, one row per measure (total and per-person price, times, travel time, connections,
 * the wait at each connection and the longest, bags, airline, source, weather, rating), the best value of each row
 * marked ★. The same table is the Saved tab's compare view and the chat's `travel-compare` card and panel. On a 390 px
 * phone the table scrolls sideways with the row names kept in view.
 */

/** @returns "3h55" from minutes. */
const durationText = (min: number): string => `${Math.floor(min / 60)}h${String(min % 60).padStart(2, "0")}`;

const ROW_TEXT: Record<CompareKey, () => string> = {
  total: () => L("מחיר כולל", "Total price"),
  person: () => L("לאדם", "Per person"),
  dates: () => L("תאריכים", "Dates"),
  out: () => L("הלוך", "Outbound"),
  back: () => L("חזור", "Return"),
  time: () => L("זמן נסיעה כולל", "Total travel time"),
  hours: () => L("משך הסיור", "Tour length"),
  stops: () => L("עצירות", "Connections"),
  waits: () => L("המתנה בכל חיבור", "Wait per connection"),
  longest: () => L("ההמתנה הארוכה", "Longest layover"),
  bags: () => L("מזוודה לבטן", "Checked bag"),
  airline: () => L("חברה / מקום", "Airline / place"),
  source: () => L("מקור", "Source"),
  weather: () => L("ציון מזג אוויר", "Weather score"),
  rating: () => L("דירוג", "Rating"),
};

/** @returns The text of one cell. */
function cellText(key: CompareKey, v: unknown, items: readonly SavedData[], i: number): string {
  if (v === undefined) return "—";
  const c = items[i]!.card;
  const money = (n: number) => (c.ils !== undefined ? `₪${Math.round(n).toLocaleString("en-US")}` : `${Math.round(n).toLocaleString("en-US")} ${c.currency}`);
  switch (key) {
    case "total":
    case "person":
      return money(v as number);
    case "time":
    case "longest":
      return (v as number) === 0 ? L("אין", "none") : durationText(v as number);
    case "stops":
      return (v as number) === 0 ? L("ישירה", "Direct") : String(v);
    case "waits":
      return (v as SavedLayoverData[]).map((l) => (l.minutes === undefined ? l.at : `${l.at} ${durationText(l.minutes)}`)).join(" · ");
    case "bags":
      return v ? L("כלולה", "Included") : L("לא כלולה", "Not included");
    case "weather":
      return `${v as number}/100`;
    case "rating":
      return `${v as number}/10`;
    case "hours":
      return durationText(Math.round((v as number) * 60));
    default:
      return String(v);
  }
}

/**
 * The table.
 *
 * @param props - `items`: the saved options (2-4).
 */
export function CompareTable({ items }: { items: readonly SavedData[] }) {
  const rows = useMemo(() => compareSaved(items), [items]);
  const shown = items.slice(0, 4);
  return (
    <div className="tc-scroll" role="region" aria-label={L("השוואה", "Comparison")} tabIndex={0}>
      <table className="tc">
        <thead>
          <tr>
            <th scope="col"><span className="sr-only">{L("מדד", "Measure")}</span></th>
            {shown.map((s) => <th key={s.id} scope="col" dir="auto"><bdi>{savedName(s)}</bdi><small className="muted"><bdi>{s.title}</bdi></small></th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <th scope="row">{ROW_TEXT[r.key]()}</th>
              {shown.map((s, i) => {
                const best = r.best.includes(i);
                return <td key={s.id} className={best ? "best" : undefined} dir={r.key === "airline" || r.key === "source" ? "auto" : "ltr"}>{best ? <span aria-label={L("הכי טוב", "best")}>★ </span> : null}<bdi>{cellText(r.key, r.values[i], shown, i)}</bdi></td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** @returns The saved options an item keeps (undefined: fewer than two). */
function useItems(data: string | undefined): SavedData[] | undefined {
  return useMemo(() => {
    try {
      const s = parseSaved(data ? JSON.parse(data) : undefined);
      return s.length >= 2 ? s : undefined;
    } catch {
      return undefined;
    }
  }, [data]);
}

/** The card in the message: how many options and the cheapest one. */
export function TravelCompareCard({ item }: SurfaceCardProps) {
  const items = useItems(item.data);
  if (!items) return null;
  const rows = compareSaved(items);
  const best = rows.find((r) => r.key === "total")?.best[0];
  return (
    <Card as="button" variant="bare" type="button" className="item-card fl-card" onClick={() => openSurface(item)} aria-label={`${L("פתיחה", "Open")}: ${L("השוואת אפשרויות", "Compare options")}`}>
      <span className="item-card-icon" aria-hidden="true">⚖</span>
      <span className="item-card-text" dir="auto">
        <strong>{L(`השוואה של ${items.length} אפשרויות`, `Comparing ${items.length} options`)}</strong>
        <small>{best !== undefined ? <>{L("הכי זול", "Cheapest")}: <bdi>{savedName(items[best]!)}</bdi></> : items.map(savedName).join(" · ")}</small>
      </span>
      <span className="item-card-open">{L("פתיחה", "Open")} ›</span>
    </Card>
  );
}

/** The panel: the table with the chat's frame (back, full screen, close). */
export function TravelComparePanel({ item, full, onFull }: SurfacePanelProps) {
  const items = useItems(item.data);
  return (
    <div className="fl-sf">
      <div className="artifact-bar">
        <Button variant="quiet" className="artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</Button>
        <strong className="grow" dir="auto">⚖ {L("השוואת אפשרויות", "Compare options")}</strong>
        <IconButton className="artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</IconButton>
        <IconButton className="artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</IconButton>
      </div>
      <div className="fl-body" dir="auto">
        {items ? <CompareTable items={items} /> : <p className="muted small">{L("אין מה להשוות.", "Nothing to compare.")}</p>}
        <p className="small muted">{L("★ = הערך הכי טוב בשורה. השמורים והמעקב בעמוד הטיולים › שמורים.", "★ = the best value in the row. The saved options and their tracking are in Travel › Saved.")} <a href="#/travel">{L("לעמוד הטיולים", "Open Travel")}</a></p>
      </div>
    </div>
  );
}

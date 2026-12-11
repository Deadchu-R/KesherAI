import { useEffect, useState } from "react";
import type { StuckStopRecord } from "@kesher/shared";
import { api } from "../api";
import { getLocale } from "../i18n";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

/** How many of the last stops the row shows. */
const SHOWN = 3;

/**
 * One stop as a short line: when, what, and what happened next.
 *
 * @param r - The stop.
 * @param now - The clock (ms), so a stop from another day shows its date.
 */
export function stuckRecentLine(r: StuckStopRecord, now: number): string {
  const d = new Date(r.at);
  const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const when = new Date(now).toDateString() === d.toDateString() ? time : `${d.getDate()}.${d.getMonth() + 1} ${time}`;
  const what = r.kind === "chat" ? L("צ׳אט", "Chat") : L("משימה", "Task");
  const next = r.outcome === "requeue" ? L("חזר לתור", "back in the queue") : L("ממתין ל\"המשך את מה שרץ\"", "waits in \"Continue what was running\"");
  return `${when} · ${what} "${r.title}" · ${r.minutes} ${L("דק׳", "min")} · ${next}`;
}

/**
 * The last stops for no progress (`GET /api/task-inbox/stuck-stops`, stuck-stops.ts) under the "Stop what is stuck"
 * row: in Settings, the chat card and its panel, on the computer and on the phone in remote. Nothing when there are none.
 */
export function StuckStopRecent() {
  const [stops, setStops] = useState<StuckStopRecord[]>([]);
  useEffect(() => {
    let live = true;
    void api<{ stops: StuckStopRecord[] }>("/api/task-inbox/stuck-stops").then((r) => live && setStops(r.stops ?? []), () => undefined);
    return () => {
      live = false;
    };
  }, []);
  if (!stops.length) return null;
  const now = Date.now();
  return (
    <div className="stuck-stop-recent small" style={{ minWidth: 0 }}>
      <div className="muted">{L("נעצרו לאחרונה", "Stopped lately")}</div>
      <ul style={{ margin: 0, paddingInlineStart: "1.2em", minWidth: 0 }}>
        {stops.slice(0, SHOWN).map((r) => (
          <li key={`${r.kind}:${r.ref}:${r.at}`} dir="auto" style={{ overflowWrap: "anywhere" }}>
            {r.kind === "chat" ? <a href={`#/c/${encodeURIComponent(r.ref)}`}>{stuckRecentLine(r, now)}</a> : stuckRecentLine(r, now)}
          </li>
        ))}
      </ul>
    </div>
  );
}

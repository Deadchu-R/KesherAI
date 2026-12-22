import { useState } from "react";
import { getLocale, he$ } from "./i18n";
import "./logs-merge-card.css";

/*
 * LogsMergeView as a card in a chat bubble (max 560 px): events from several logs around an agent failure, newest
 * last. The timestamp mode (relative / absolute) and the source filter act by themselves, in this card's own state —
 * they never send a chat message or wait for a model turn.
 */

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

export interface LogsMergeEvent {
  id: string;
  /** Time of the event, ms since epoch. */
  at: number;
  level: "info" | "warning" | "error";
  sourceId: string;
  sourceName: string;
  message: string;
  /** True for the agent failure the card is built around. */
  failure?: boolean;
}

/** "12s before", "3m before" relative to the failure (or after it). */
function relText(ms: number): string {
  const s = Math.round(Math.abs(ms) / 1000);
  const v = s < 60 ? `${s}${L("ש׳", "s")}` : s < 3600 ? `${Math.round(s / 60)}${L("ד׳", "m")}` : `${Math.round(s / 3600)}${L("ש׳", "h")}`;
  if (s === 0) return L("הכשל", "failure");
  return ms < 0 ? L(`לפני ${v}`, `${v} before`) : L(`אחרי ${v}`, `${v} after`);
}

function absText(at: number): string {
  return new Date(at).toLocaleTimeString(getLocale() === "he" ? "he-IL" : "en-GB", { hour12: false });
}

/**
 * Cross-source events around an agent failure.
 *
 * @param props.events - Events from the merged logs.
 * @param props.title - Optional heading (what failed).
 */
export function LogsMergeCard({ events, title }: { events: LogsMergeEvent[]; title?: string }) {
  const [mode, setMode] = useState<"relative" | "absolute">("relative");
  const [source, setSource] = useState<string | null>(null);
  const sorted = [...events].sort((a, b) => a.at - b.at);
  const anchor = (sorted.find((e) => e.failure) ?? sorted[sorted.length - 1])?.at ?? 0;
  const sources = [...new Map(sorted.map((e) => [e.sourceId, e.sourceName])).entries()];
  const shown = source ? sorted.filter((e) => e.sourceId === source) : sorted;
  return (
    <div className="lm-card" role="group" aria-label={L("אירועים סביב הכשל", "Events around the failure")}>
      <p className="lm-head"><b>{title ?? L("אירועים סביב הכשל", "Events around the failure")}</b></p>
      <div className="lm-bar">
        <div className="lm-filters" role="group" aria-label={L("מקור", "Source")}>
          <button type="button" className="lm-btn" aria-pressed={source === null} onClick={() => setSource(null)}>{L("הכול", "All")}</button>
          {sources.map(([id, name]) => (
            <button key={id} type="button" className="lm-btn" aria-pressed={source === id} onClick={() => setSource(id)}>{name}</button>
          ))}
        </div>
        <button type="button" className="lm-btn lm-mode" aria-label={L("מצב זמן", "Time mode")} onClick={() => setMode(mode === "relative" ? "absolute" : "relative")}>
          {mode === "relative" ? L("זמן מוחלט", "Absolute time") : L("זמן יחסי", "Relative time")}
        </button>
      </div>
      <ul className="lm-list">
        {shown.map((e) => (
          <li key={e.id} className={`lm-ev lm-${e.level}${e.failure ? " lm-failure" : ""}`}>
            <span className="lm-time" dir="ltr">{mode === "relative" ? relText(e.at - anchor) : absText(e.at)}</span>
            <span className="lm-src muted small">{e.sourceName}</span>
            <span className="lm-msg" dir="auto">{e.message}</span>
          </li>
        ))}
        {shown.length === 0 && <li className="muted small">{L("אין אירועים מהמקור הזה.", "No events from this source.")}</li>}
      </ul>
    </div>
  );
}

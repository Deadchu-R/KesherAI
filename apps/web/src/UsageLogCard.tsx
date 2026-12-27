import { useState } from "react";
import { getLocale, he$ } from "./i18n";
import { ago } from "./logs-view";
import { exportEntriesJson, numbersText, recentEntries, type UsageEntry } from "./usage-log-view";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * The in-chat usage log card (board UsageLogView, max 560 px): the active session's recent generations, a one-tap
 * "Errors only" filter and an export button. Props-driven; filtering and the JSON download happen locally and
 * nothing is sent as a chat message.
 *
 * @param p.entries - The session's usage entries (oldest first).
 * @param p.limit - The most rows shown (default 8).
 */
export function UsageLogCard(p: { entries: readonly UsageEntry[]; limit?: number }) {
  const [errorsOnly, setErrorsOnly] = useState(false);
  const he = getLocale() === "he";
  const rows = recentEntries(p.entries, errorsOnly, p.limit);
  const exportJson = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([exportEntriesJson(recentEntries(p.entries, errorsOnly, Infinity))], { type: "application/json" }));
    a.download = "usage-log.json";
    a.click();
    URL.revokeObjectURL(a.href);
  };
  return (
    <Card variant="card" className="usage-log-card stack" role="region" aria-label={L("יומן שימוש", "Usage log")}>
      <div className="row wrap">
        <button type="button" className={`chip-text lvl-chip usage-lvl-error${errorsOnly ? " on" : ""}`} aria-pressed={errorsOnly} onClick={() => setErrorsOnly((v) => !v)}>{L("שגיאות בלבד", "Errors only")}</button>
        <Button className="ghost" disabled={!rows.length} onClick={exportJson}>⬇ {L("ייצוא", "Export")}</Button>
      </div>
      {!rows.length && <p className="muted small">{errorsOnly ? L("אין שגיאות.", "No errors.") : L("אין רשומות עדיין.", "No entries yet.")}</p>}
      {rows.map((e, i) => (
        <div key={`${e.at}-${i}`} className={`usage-entry usage-e-${e.level}`}>
          <span className="muted small" dir="ltr">{ago(e.at, he)}</span>
          <span className="pill" dir="ltr">{e.executor}</span>
          <span className="small" dir="ltr">{e.event}{e.model ? ` · ${e.model}` : ""}</span>
          {numbersText(e.numbers, he) && <span className="muted small" dir="auto">{numbersText(e.numbers, he)}</span>}
          {e.why && <span className="usage-why" dir="auto">{e.why}</span>}
        </div>
      ))}
    </Card>
  );
}

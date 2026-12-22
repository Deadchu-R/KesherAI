import { useEffect, useMemo, useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { toast } from "./library";
import { ago } from "./logs-view";
import { numbersText, type UsageEntry } from "./usage-log-view";
import "./usage-log-card.css";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** Rows shown in the card. */
const RECENT = 12;

/**
 * The active session's recent generations, inside a chat bubble (max-width 560 px): a one-tap "Errors only" filter and
 * export buttons (JSON, CSV). Filtering and exporting happen here in the page; nothing is sent as a chat message.
 *
 * @param convId - The active session (the usage log's task id).
 */
export function UsageLogCard({ convId }: { convId: string }) {
  const [entries, setEntries] = useState<UsageEntry[] | null>(null);
  const [errorsOnly, setErrorsOnly] = useState(false);

  useEffect(() => {
    void api<{ entries: UsageEntry[] }>(`/api/usage-log?${new URLSearchParams({ task: convId, limit: "100" }).toString()}`).then((r) => setEntries(r.entries), (e: Error) => toast(e.message));
  }, [convId]);

  const rows = useMemo(() => [...(entries ?? [])].reverse().filter((e) => !errorsOnly || e.level === "error").slice(0, RECENT), [entries, errorsOnly]);

  const save = (name: string, type: string, text: string) => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const csvCell = (v: string) => `"${v.replace(/"/g, '""')}"`;
  const exportJson = () => save("usage-log.json", "application/json", JSON.stringify(rows, null, 2));
  const exportCsv = () => save("usage-log.csv", "text/csv", ["at,level,executor,event,model,why", ...rows.map((e) => [new Date(e.at).toISOString(), e.level, e.executor, e.event, e.model ?? "", e.why ?? ""].map(csvCell).join(","))].join("\n"));

  return (
    <div className="ulc-card" role="group" aria-label={L("יומן שימוש", "Usage log")}>
      <div className="ulc-bar">
        <button type="button" className={`chip-text${errorsOnly ? " on" : ""}`} aria-pressed={errorsOnly} onClick={() => setErrorsOnly((v) => !v)}>{L("שגיאות בלבד", "Errors only")}</button>
        <button type="button" onClick={exportJson} disabled={!rows.length}>{L("ייצוא JSON", "Export JSON")}</button>
        <button type="button" onClick={exportCsv} disabled={!rows.length}>{L("ייצוא CSV", "Export CSV")}</button>
      </div>
      {entries === null ? <p className="muted small">{L("קורא…", "Reading…")}</p> : !rows.length ? <p className="muted small">{L("אין רשומות.", "No entries.")}</p> : (
        <ul className="ulc-rows">
          {rows.map((e, i) => (
            <li key={`${e.at}-${i}`} className={`ulc-row usage-e-${e.level}`}>
              <span className="muted small" dir="ltr">{ago(e.at, getLocale() === "he")}</span>
              <span className="small" dir="ltr">{e.executor} · {e.event}{e.model ? ` · ${e.model}` : ""}</span>
              {numbersText(e.numbers, getLocale() === "he") && <span className="muted small" dir="auto">{numbersText(e.numbers, getLocale() === "he")}</span>}
              {e.why && <span className="small" dir="auto">{e.why}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

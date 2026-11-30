import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import "./usage-log-page.css";
import { dailyTotals, EXECUTORS, filterEntries, LEVELS, topReasons, type UsageLogEntry, type UsageLogFilters } from "../usage-log-view";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** What GET /api/usage-log returns. */
interface UsageLogData {
  entries: UsageLogEntry[];
  totals: Array<{ day: string; executor: string; runs: number; requests: number; tokens: number; minutes: number; warnings: number; errors: number; suggestions: number }>;
}

/** The filters stored in the address bar's query (the page's own state, no model needed to change them). */
function queryOf(f: UsageLogFilters): string {
  const p = new URLSearchParams();
  if (f.level && f.level !== "all") p.set("level", f.level);
  if (f.executor && f.executor !== "all") p.set("executor", f.executor);
  if (f.task?.trim()) p.set("task", f.task.trim());
  if (f.text?.trim()) p.set("text", f.text.trim());
  const q = p.toString();
  return q ? `?${q}` : "";
}

/** The filters in the address bar's query, or the defaults. */
function filtersOf(): UsageLogFilters {
  const p = new URLSearchParams(typeof location !== "undefined" ? location.hash.split("?")[1] ?? "" : "");
  return { level: p.get("level") ?? "all", executor: p.get("executor") ?? "all", task: p.get("task") ?? "", text: p.get("text") ?? "" };
}

/** How many entries the page loads (the log holds 14 days, newest last). */
const LIMIT = 500;

/**
 * The usage log: every agent run and every warning the run guard raised, newest first, with filters by level,
 * executor, task id and free text; warnings and errors highlighted; a totals row per day and the most frequent
 * failure reasons in a "Suggestions" strip. It works on the computer, on the phone (390 px) and inside the chat
 * (page-surface.ts, APP_PAGES).
 */
export function UsageLogPage() {
  const [data, setData] = useState<UsageLogData | null>(null);
  const [f, setF] = useState<UsageLogFilters>(filtersOf);
  const [typed, setTyped] = useState(f.text ?? "");
  const [busy, setBusy] = useState(false);

  const load = (q: UsageLogFilters) => {
    setBusy(true);
    const p = new URLSearchParams();
    if (q.level && q.level !== "all") p.set("level", q.level);
    if (q.executor && q.executor !== "all") p.set("executor", q.executor);
    if (q.task?.trim()) p.set("task", q.task.trim());
    p.set("limit", String(LIMIT));
    const qs = p.toString();
    void api<UsageLogData>(`/api/usage-log${qs ? `?${qs}` : ""}`).then(setData, (e: Error) => toast(e.message)).finally(() => setBusy(false));
  };
  useEffect(() => load(f), [f.level, f.executor, f.task]);
  // Free text is matched on the entries already loaded, so it needs no request.
  useEffect(() => {
    const h = setTimeout(() => setF((x) => (x.text === typed ? x : { ...x, text: typed })), 250);
    return () => clearTimeout(h);
  }, [typed]);
  useEffect(() => {
    const hash = `#/usage-log${queryOf(f)}`;
    // Only while the page is the app's own route; inside the chat's panel the address is the chat's, and stays.
    if (typeof location !== "undefined" && location.hash.startsWith("#/usage-log") && location.hash !== hash) {
      history.replaceState(null, "", hash);
      dispatchEvent(new HashChangeEvent("hashchange"));
    }
  }, [f]);

  const shown = useMemo(() => filterEntries(data?.entries ?? [], f), [data, f]);
  const days = useMemo(() => dailyTotals(shown), [shown]);
  const reasons = useMemo(() => topReasons(shown), [shown]);
  const knownExecutors = useMemo(() => [...new Set((data?.entries ?? []).map((e) => e.executor))].sort(), [data]);

  const set = (patch: Partial<UsageLogFilters>) => setF((x) => ({ ...x, ...patch }));
  const when = (at: number) => new Date(at).toLocaleString(getLocale() === "he" ? "he-IL" : "en-GB", { hour12: false });
  const dayLabel = (day: string) => new Date(`${day}T00:00:00`).toLocaleDateString(getLocale() === "he" ? "he-IL" : "en-GB", { weekday: "short", day: "numeric", month: "short" });

  return (
    <div className="page usage-log-page">
      <div className="row usage-log-head">
        <h1>{L("יומן שימוש", "Usage log")}</h1>
        <button type="button" className="link-btn" disabled={busy} onClick={() => load(f)}>{L("רענון", "Refresh")}</button>
      </div>

      {/* Suggestions: the 3 most frequent failure reasons in what is shown. */}
      {reasons.length > 0 && (
        <section className="card usage-log-suggest" aria-label={L("הצעות", "Suggestions")}>
          <h2>{L("הצעות", "Suggestions")}</h2>
          <p className="muted">{L("הסיבות השכיחות ביותר לכישלונות במה שמוצג:", "The most frequent failure reasons in what is shown:")}</p>
          <ol className="usage-log-reasons">
            {reasons.map((r) => (
              <li key={r.reason} dir="auto">
                <span className="usage-log-reason-count">{r.count}×</span>{" "}
                <button type="button" className="link-btn" onClick={() => set({ text: r.reason })}>{r.reason}</button>
              </li>
            ))}
          </ol>
        </section>
      )}

      {/* Filters: level, executor, task id, free text. */}
      <section className="card usage-log-filters" aria-label={L("סינון", "Filters")}>
        <div className="row usage-log-filter-row">
          <label className="usage-log-filter">
            <span>{L("רמה", "Level")}</span>
            <select className="input" value={f.level ?? "all"} onChange={(ev) => set({ level: ev.target.value })}>
              <option value="all">{L("הכל", "All")}</option>
              {LEVELS.map((lv) => <option key={lv} value={lv}>{L({ info: "מידע", warning: "אזהרה", error: "שגיאה", suggestion: "הצעה" }[lv] ?? lv, lv)}</option>)}
            </select>
          </label>
          <label className="usage-log-filter">
            <span>{L("מריץ", "Executor")}</span>
            <select className="input" value={f.executor ?? "all"} onChange={(ev) => set({ executor: ev.target.value })}>
              <option value="all">{L("הכל", "All")}</option>
              {[...new Set([...EXECUTORS, ...knownExecutors])].map((x) => <option key={x} value={x}>{x}</option>)}
            </select>
          </label>
          <label className="usage-log-filter">
            <span>{L("מזהה משימה", "Task id")}</span>
            <input className="input" dir="ltr" value={f.task ?? ""} placeholder="c-20261129-…" onChange={(ev) => set({ task: ev.target.value })} />
          </label>
          <label className="usage-log-filter usage-log-filter-text">
            <span>{L("טקסט חופשי", "Text")}</span>
            <input className="input" dir="auto" value={typed} placeholder={L("סינון בשורות…", "Filter lines…")} onChange={(ev) => setTyped(ev.target.value)} />
          </label>
        </div>
      </section>

      {/* The lines, newest first. */}
      <section className="card usage-log-lines" aria-label={L("שורות", "Lines")}>
        {busy && !data && <p className="muted">{L("טוען…", "Loading…")}</p>}
        {data && !shown.length && <p className="muted">{L("אין שורות שמתאימות לסינון.", "No lines match the filters.")}</p>}
        <ul className="usage-log-list">
          {shown.map((e, i) => (
            <li key={`${e.at}-${i}`} className={`usage-log-line usage-log-${e.level}`} dir="auto">
              <span className="usage-log-when" dir="ltr">{when(e.at)}</span>
              <span className={`usage-log-level usage-log-level-${e.level}`} dir="ltr">{e.level}</span>
              <span className="usage-log-executor" dir="ltr">{e.executor}</span>
              <span className="usage-log-event" dir="ltr">{e.event}</span>
              {e.task && <span className="usage-log-task" dir="ltr">{e.task}</span>}
              {e.model && <span className="usage-log-model muted" dir="ltr">{e.model}</span>}
              {e.why && <span className="usage-log-why">{e.why}</span>}
            </li>
          ))}
        </ul>
      </section>

      {/* One totals row per day (calls, tokens, warnings, errors, failures). */}
      <section className="card usage-log-days" aria-label={L("סיכומים יומיים", "Daily totals")}>
        <h2>{L("סיכום יומי", "Daily totals")}</h2>
        {days.length === 0 && <p className="muted">{L("אין נתונים.", "No data.")}</p>}
        {days.length > 0 && (
          <table className="usage-log-table">
            <thead>
              <tr>
                <th>{L("יום", "Day")}</th>
                <th>{L("קריאות", "Calls")}</th>
                <th>{L("קריאות API", "Requests")}</th>
                <th>{L("טוקנים", "Tokens")}</th>
                <th>{L("אזהרות", "Warnings")}</th>
                <th>{L("שגיאות", "Errors")}</th>
                <th>{L("כישלונות", "Failures")}</th>
              </tr>
            </thead>
            <tbody>
              {days.map((d) => (
                <tr key={d.day}>
                  <td dir="ltr">{dayLabel(d.day)}</td>
                  <td dir="ltr">{d.calls}</td>
                  <td dir="ltr">{d.requests || "—"}</td>
                  <td dir="ltr">{d.tokens || "—"}</td>
                  <td dir="ltr" className={d.warnings ? "usage-log-level-warning" : "muted"}>{d.warnings || "—"}</td>
                  <td dir="ltr" className={d.errors ? "usage-log-level-error" : "muted"}>{d.errors || "—"}</td>
                  <td dir="ltr" className={d.failures ? "usage-log-level-error" : "muted"}>{d.failures || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

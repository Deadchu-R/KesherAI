import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { ago, RANGES, type LogRange } from "../logs-view";
import { totalsByProvider } from "./usage-providers";
import { executorsOf, numbersText, totalsByExecutor, usageQuery, type UsageDay, type UsageEntry, type UsageFilters, type UsageLevel } from "../usage-log-view";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
const he = () => getLocale() === "he";

const LEVEL_TEXT: Record<UsageLevel | "", [string, string]> = { "": ["הכול", "All"], info: ["מידע", "Info"], warning: ["אזהרות", "Warnings"], error: ["שגיאות", "Errors"], suggestion: ["הצעות", "Suggestions"] };
const RANGE_TEXT: Record<LogRange, [string, string]> = { all: ["כל הזמן", "All time"], "15m": ["15 דקות", "15 min"], "1h": ["שעה", "1 hour"], "24h": ["24 שעות", "24 hours"], "7d": ["שבוע", "7 days"] };

/**
 * The usage log (Logs page, "Usage log" view; core usage-log.ts): what each executor used (requests, tokens, minutes), its
 * warnings, errors and the savings finder's suggestions. A totals row per executor, filters for level, executor, task and
 * time, warnings and errors highlighted, "Find savings now" for the suggestions. Read only; works from the phone too.
 */
export function UsageLogView() {
  const [f, setF] = useState<UsageFilters>({ level: "", executor: "", task: "", range: "7d" });
  const [typed, setTyped] = useState("");
  const [data, setData] = useState<{ entries: UsageEntry[]; totals: UsageDay[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [finding, setFinding] = useState(false);

  // The task box waits for a pause in typing.
  useEffect(() => {
    const t = setTimeout(() => setF((x) => (x.task === typed ? x : { ...x, task: typed })), 350);
    return () => clearTimeout(t);
  }, [typed]);

  const load = () => {
    setBusy(true);
    void api<{ entries: UsageEntry[]; totals: UsageDay[] }>(`/api/usage-log?${usageQuery(f)}`).then(setData, (e: Error) => toast(e.message)).finally(() => setBusy(false));
  };
  useEffect(load, [f]);

  const findSavings = () => {
    setFinding(true);
    void api<{ suggestions: unknown[] }>("/api/usage-log/savings", { method: "POST" })
      .then((r) => {
        toast(L(`נמצאו ${r.suggestions.length} הצעות לחיסכון`, `${r.suggestions.length} savings suggestions found`));
        load();
      }, (e: Error) => toast(e.message))
      .finally(() => setFinding(false));
  };

  const executors = useMemo(() => (data ? executorsOf(data.totals, data.entries) : []), [data]);
  const rows = useMemo(() => totalsByExecutor(data?.totals ?? []), [data]);
  const providers = useMemo(() => totalsByProvider(data?.totals ?? [], new Date().toISOString().slice(0, 10)), [data]);
  const sizeText = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(Math.round(n)));
  // Newest first.
  const entries = useMemo(() => [...(data?.entries ?? [])].reverse(), [data]);

  return (
    <div className="usage-log stack">
      <div className="row usage-log-head">
        <p className="muted small grow">{L("מה כל מבצע השתמש: בקשות, אסימונים ודקות, אזהרות, שגיאות והצעות חיסכון. רק קריאה.", "What each executor used: requests, tokens and minutes, warnings, errors and savings suggestions. Read only.")}</p>
        <button type="button" disabled={finding} onClick={findSavings}>{finding ? L("מחפש…", "Looking…") : L("💡 מצא חיסכון עכשיו", "💡 Find savings now")}</button>
      </div>

      <div className="row logs-chips">
        {(["", "warning", "error", "suggestion", "info"] as const).map((l) => (
          <button key={l || "all"} type="button" className={`chip-text lvl-chip usage-lvl-${l || "all"}${f.level === l ? " on" : ""}`} aria-pressed={f.level === l} onClick={() => setF((x) => ({ ...x, level: l }))}>{L(...LEVEL_TEXT[l])}</button>
        ))}
        <select value={f.range} onChange={(e) => setF((x) => ({ ...x, range: e.target.value as LogRange }))} aria-label={L("זמן", "Time")}>
          {(Object.keys(RANGES) as LogRange[]).map((r) => <option key={r} value={r}>{L(...RANGE_TEXT[r])}</option>)}
        </select>
        <select value={f.executor} onChange={(e) => setF((x) => ({ ...x, executor: e.target.value }))} aria-label={L("מבצע", "Executor")}>
          <option value="">{L("כל המבצעים", "All executors")}</option>
          {executors.map((x) => <option key={x} value={x}>{x}</option>)}
        </select>
        <input className="usage-task-box" type="search" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={L("משימה (מזהה)", "Task (id)")} aria-label={L("סנן לפי משימה", "Filter by task")} dir="ltr" />
      </div>

      {busy && !data && <p className="muted">{L("קורא…", "Reading…")}</p>}

      {providers.length > 0 && (
        <ul className="usage-totals usage-providers">
          {providers.map((p) => {
            const peak = Math.max(1, ...p.days);
            return (
              <li key={p.provider} className="card usage-total">
                <strong dir="ltr">{p.provider}</strong>
                <span className="muted small">
                  {L(`${p.runs} הרצות (${p.finished} הסתיימו, ${p.failed} נכשלו)`, `${p.runs} runs (${p.finished} finished, ${p.failed} failed)`)} · {numbersText({ requests: p.requests, minutes: p.minutes }, he())}
                  {p.inputTokens + p.outputTokens > 0 && ` · ${L("קלט/פלט", "in/out")} ${sizeText(p.inputTokens)}/${sizeText(p.outputTokens)}`}
                  {p.quotaLeftPct !== undefined && ` · ${L(`נשארו ${Math.round(p.quotaLeftPct)}% מהמכסה`, `${Math.round(p.quotaLeftPct)}% of quota left`)}`}
                </span>
                <span className="usage-spark" role="img" aria-label={L("7 ימים אחרונים", "Last 7 days")} dir="ltr">
                  {p.days.map((n, i) => <i key={i} style={{ height: `${Math.max(n ? 12 : 4, Math.round((n / peak) * 100))}%` }} title={String(n)} />)}
                </span>
              </li>
            );
          })}
        </ul>
      )}

      {rows.length > 0 && (
        <ul className="usage-totals">
          {rows.map((r) => (
            <li key={r.executor} className="card usage-total">
              <strong dir="ltr">{r.executor}</strong>
              <span className="muted small">{L(`${r.runs} הרצות`, `${r.runs} runs`)} · {numbersText({ requests: r.requests, tokens: r.tokens, minutes: r.minutes }, he())}</span>
              {(r.errors > 0 || r.warnings > 0 || r.suggestions > 0) && (
                <span className="small">
                  {r.errors > 0 && <span className="usage-bad">{L(`${r.errors} שגיאות`, `${r.errors} errors`)} </span>}
                  {r.warnings > 0 && <span className="usage-warn">{L(`${r.warnings} אזהרות`, `${r.warnings} warnings`)} </span>}
                  {r.suggestions > 0 && <span className="usage-tip">{L(`${r.suggestions} הצעות`, `${r.suggestions} suggestions`)}</span>}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}

      {data && !entries.length && <p className="muted">{L("אין רשומות שמתאימות לסינון.", "No entries match the filters.")}</p>}
      <div className="usage-entries">
        {entries.map((e, i) => (
          <div key={`${e.at}-${i}`} className={`usage-entry usage-e-${e.level}`}>
            <span className="muted small" dir="ltr" title={new Date(e.at).toLocaleString()}>{ago(e.at, he())}</span>
            <span className="pill" dir="ltr">{e.executor}</span>
            <span className="small" dir="ltr">{e.event}{e.task ? ` · ${e.task}` : ""}{e.size ? ` · ${e.size}` : ""}{e.model ? ` · ${e.model}` : ""}</span>
            {numbersText(e.numbers, he()) && <span className="muted small" dir="auto">{numbersText(e.numbers, he())}</span>}
            {e.why && <span className="usage-why" dir="auto">{e.why}</span>}
          </div>
        ))}
      </div>
    </div>
  );
}

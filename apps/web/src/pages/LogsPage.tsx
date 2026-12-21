import { useEffect, useMemo, useState } from "react";
import { api, isRemote } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { RichText } from "../RichText";
import { ago, fileRefs, LEVELS, linkedSource, loadSavedFilters, logQuery, MERGE_MAX, mergedQuery, matchesIncludeExclude, patternFromLine, RANGES, saveSavedFilters, sizeText, surgeText, surgingFirst, trendPath, safeLogEntries, safeLogMerged, safeLogPatterns, safeLogSearch, safeLogSources, type LogEntry, type LogFilters, type LogLabel, type LogLevel, type LogMergedResult, type LogPattern, type LogRange, type LogSearchResult, type LogSourceRow, type SavedFilter } from "../logs-view";
import type { ModelInfo, ModelListing } from "../api";
import { LogAlertToggle } from "./LogAlertToggle";
import { UsageLogView } from "./UsageLogView";
import "./logs-page.css";
import { Segmented } from "../ui/Segmented";
import { EmptyState } from "../ui/StateViews";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** A source as GET /api/logs/sources gives it (core: log-reader.ts). */
// The answers' shapes, and their safe readers, live in logs-view.ts (every /api/logs answer goes through one).
type Source = LogSourceRow;
type Entry = LogEntry;
type SearchResult = LogSearchResult;
type Label = LogLabel;
type MergedResult = LogMergedResult;
type Pattern = LogPattern;
interface Explained { text: string; model: string | null; hidden: number }
/** An explain answer, checked (an older PC or a cut answer may lack a field). */
const explainedOf = (r: Partial<Record<keyof Explained, unknown>> | null | undefined): Explained => ({ text: typeof r?.text === "string" ? r.text : "", model: typeof r?.model === "string" ? r.model : null, hidden: typeof r?.hidden === "number" ? r.hidden : 0 });

const GROUPS: Array<[Source["group"], string, string]> = [
  ["kesher", "KesherAI", "KesherAI"],
  ["agents", "סוכנים", "Agents"],
  ["engines", "מנועים", "Engines"],
  ["unreal", "Unreal", "Unreal"],
  ["unity", "Unity", "Unity"],
  ["added", "קבצים שהוספת", "Files you added"],
];
const LEVEL_TEXT: Record<LogLevel, [string, string]> = { error: ["שגיאות", "Errors"], warning: ["אזהרות", "Warnings"], info: ["מידע", "Info"], debug: ["דיבאג", "Debug"] };
const LABEL_TEXT: Record<Label, [string, string]> = { bug: ["🐞 באג", "🐞 Bug"], known: ["✔ ידוע", "✔ Known"], ignore: ["🙈 להתעלם", "🙈 Ignore"] };
const RANGE_TEXT: Record<LogRange, [string, string]> = { all: ["כל הזמן", "All time"], "15m": ["15 דקות", "15 min"], "1h": ["שעה", "1 hour"], "24h": ["24 שעות", "24 hours"], "7d": ["שבוע", "7 days"] };
const he = () => getLocale() === "he";
const nameOf = (s: Source) => (he() ? s.nameHe : s.name);
const timeText = (t?: number) => (t ? new Date(t).toLocaleString([], { dateStyle: "short", timeStyle: "medium" }) : "");

/** One entry: its level, time, category and message, and its stack trace folded. */
function EntryLine({ e, dim, tag, onInclude, onExclude }: { e: Entry; dim?: boolean; tag?: string; onInclude?: (msg: string) => void; onExclude?: (msg: string) => void }) {
  // A file:line in the message opens in the code editor on the computer (not from the phone: the editor opens there).
  const openRef = (file: string, line: number) =>
    void api("/api/logs/open", { method: "POST", body: { file, line } }).then(() => undefined, (err: Error) => toast(err.message));
  return (
    <div className={`log-line lvl-${e.level}${dim ? " dim" : ""}`}>
      <span className="log-meta" dir="ltr">{e.t ? new Date(e.t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : `#${e.n}`}{e.cat ? ` ${e.cat}` : ""}</span>
      {tag && <span className="pill log-src-tag" dir="auto" title={tag}>{tag}</span>}
      <span className="log-msg" dir="auto">
        {fileRefs(e.msg).map((part, i) =>
          "file" in part && !isRemote() ? (
            <button key={i} type="button" className="link-btn log-ref" dir="ltr" title={L("פתח בעורך הקוד במחשב", "Open in the code editor on the computer")} onClick={() => openRef(part.file, part.line)}>{part.text}</button>
          ) : (
            <span key={i}>{part.text}</span>
          ),
        )}
      </span>
      {!dim && onInclude && onExclude && (
        <span className="log-line-actions">
          <button type="button" className="chip-text log-line-btn" title={L("רק זה", "Only this")} aria-label={L("רק זה", "Only this")} onClick={() => onInclude(e.msg)}>+</button>
          <button type="button" className="chip-text log-line-btn" title={L("בלי זה", "Hide this")} aria-label={L("בלי זה", "Hide this")} onClick={() => onExclude(e.msg)}>−</button>
        </span>
      )}
      {!!e.extra?.length && (
        <details className="log-extra">
          <summary>{L(`${e.extra.length} שורות נוספות`, `${e.extra.length} more lines`)}</summary>
          <pre dir="ltr">{e.extra.join("\n")}</pre>
        </details>
      )}
    </div>
  );
}

/** A pattern's small trend (bars over the time read). */
function Trend({ trend, rising, surge }: { trend: number[]; rising: boolean; surge?: boolean }) {
  const d = trendPath(trend);
  if (!d) return null;
  // A surge is judged on the last three slices: shade them so the jump reads at a glance.
  const tailX = trend.length ? +((72 * (trend.length - 3)) / trend.length).toFixed(2) : 72;
  return (
    <svg className={`log-trend${rising || surge ? " rising" : ""}`} width="72" height="18" viewBox="0 0 72 18" role="img" aria-label={surge ? L("זינוק בשלושת הפלחים האחרונים", "A jump in the last three slices") : rising ? L("במגמת עלייה", "Rising") : L("מגמה", "Trend")}>
      {surge && <rect className="log-trend-tail" x={tailX} y="0" width={72 - tailX} height="18" />}
      <path d={d} />
    </svg>
  );
}

/**
 * The "Ignored, but surging" row of a pattern the user ignored that came back (brief 06, board LogsIgnoredSurging):
 * the pill (arrow icon + words, so it never relies on colour), "x3.4 vs before", and its three actions. On a phone
 * the actions sit behind a visible "More" button.
 */
function SurgeRow({ p, lines, onKeep, onLines, onStop }: { p: Pattern; lines: boolean; onKeep: () => void; onLines: () => void; onStop: () => void }) {
  const [more, setMore] = useState(false);
  const ratio = surgeText(p.surgeRatio, getLocale() === "he");
  return (
    <div className={`log-surge${more ? " open" : ""}`}>
      <span className="pill log-surge-pill" title={L("סומן להתעלם, אבל קצבו עלה פי 3 ומעלה", "Marked ignore, but its rate is 3× or more above usual")}>
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M6 10V2M2.5 5.5 6 2l3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
        {L("הוזנח, אבל מזנק", "Ignored, but surging")}
      </span>
      {ratio && <span className="log-surge-ratio">{ratio}</span>}
      <button type="button" className="chip-text log-surge-more" aria-expanded={more} onClick={() => setMore((x) => !x)}>{L("עוד", "More")}</button>
      <span className="log-surge-actions">
        <button type="button" className="chip-text" onClick={onKeep} title={L("הקצב של עכשיו נהיה הבסיס; יחזור רק בזינוק נוסף פי 3", "Today's rate becomes the baseline; it comes back only at another 3× jump")}>{L("המשך להתעלם", "Keep ignoring")}</button>
        <button type="button" className="chip-text" aria-expanded={lines} onClick={onLines}>{lines ? L("הסתר שורות", "Hide lines") : L("הצג שורות", "Show lines")}</button>
        <button type="button" className="chip-text" onClick={onStop}>{L("הפסק להתעלם", "Stop ignoring")}</button>
      </span>
    </div>
  );
}

/**
 * Logs (Roee, 2026-11-24; research: RESEARCH_LOG "Smart log reader"): every log KesherAI knows about in one place,
 * searched with text or a pattern and filtered by level, category and time; lines grouped into patterns with counts,
 * first/last seen and a trend; labels (bug / known / ignore) kept for next time; "new since last look"; and "Explain"
 * / "Summarize the last hour's errors" with the local model. Works from the phone (adding a file only on the PC).
 */
export function LogsPage() {
  const [sources, setSources] = useState<Source[] | null>(null);
  const [pickedSource, setSource] = useState("");
  const [sourceFilter, setSourceFilter] = useState<"active" | "muted">("active");
  const [pendingMute, setPendingMute] = useState<{ id: string; muted: boolean } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [tab, setTab] = useState<"patterns" | "lines">("patterns");
  const [f, setF] = useState<LogFilters>({ q: "", regex: false, levels: ["error", "warning"], cat: "", range: "all" });
  const [typed, setTyped] = useState("");
  const [patterns, setPatterns] = useState<{ patterns: Pattern[]; total: number; readTruncated: boolean } | null>(null);
  const [found, setFound] = useState<SearchResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [showIgnored, setShowIgnored] = useState(false);
  const [open, setOpen] = useState<Record<string, Entry[] | "loading">>({});
  const [explained, setExplained] = useState<Record<string, Explained | "loading">>({});
  const [summary, setSummary] = useState<Explained | "loading" | null>(null);
  const [model, setModel] = useState("");
  const [models, setModels] = useState<ModelInfo[] | null>(null);
  const [addPath, setAddPath] = useState("");
  const [savedFilters, setSavedFilters] = useState<SavedFilter[]>([]);
  const [newFilterName, setNewFilterName] = useState("");
  // Merge mode (l-04, like lnav): several logs' lines in one time-ordered list, each line tagged with its log.
  const [usageView, setUsageView] = useState(false);
  const [merging, setMerging] = useState(false);
  const [mergeIds, setMergeIds] = useState<string[]>([]);
  const [merged, setMerged] = useState<MergedResult | null>(null);
  const visibleSources = (sources ?? []).filter((s) => (pendingMute?.id === s.id ? pendingMute.muted : !!s.muted) === (sourceFilter === "muted"));
  const current = visibleSources.find((s) => s.id === pickedSource) ?? visibleSources[0];
  const source = current?.id ?? "";
  const mergeOn = merging && mergeIds.length > 0;
  const toggleMerge = (id: string) => setMergeIds((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : cur.length < MERGE_MAX ? [...cur, id] : cur));
  const pickSource = (id: string) => (merging ? toggleMerge(id) : setSource(id));

  useEffect(() => {
    setSavedFilters(loadSavedFilters());
  }, []);

  const addInclude = (msg: string) => {
    const p = patternFromLine(msg);
    setF((x) => ({ ...x, include: [...(x.include ?? []).filter((y) => y !== p), p] }));
  };
  const addExclude = (msg: string) => {
    const p = patternFromLine(msg);
    setF((x) => ({ ...x, exclude: [...(x.exclude ?? []).filter((y) => y !== p), p] }));
  };
  const removeInclude = (p: string) => setF((x) => ({ ...x, include: (x.include ?? []).filter((y) => y !== p) }));
  const removeExclude = (p: string) => setF((x) => ({ ...x, exclude: (x.exclude ?? []).filter((y) => y !== p) }));
  const applySaved = (sf: SavedFilter) => setF((x) => ({ ...x, include: [...sf.include], exclude: [...sf.exclude] }));
  const saveCurrentFilter = () => {
    const name = newFilterName.trim();
    if (!name) return;
    const list = [...savedFilters.filter((x) => x.name !== name), { name, include: f.include ?? [], exclude: f.exclude ?? [] }];
    setSavedFilters(list);
    saveSavedFilters(list);
    setNewFilterName("");
  };
  const deleteSaved = (name: string) => {
    const list = savedFilters.filter((x) => x.name !== name);
    setSavedFilters(list);
    saveSavedFilters(list);
  };

  const loadSources = () =>
    void api<{ sources?: unknown }>("/api/logs/sources", { cache: "no-store" }).then((r) => {
      const list = safeLogSources(r?.sources);
      setSources(list);
      if (!sources) {
        const linkedId = linkedSource(location.hash, list);
        const linked = list.find((s) => s.id === linkedId);
        if (linked) {
          setSource(linked.id);
          if (linked.muted) setSourceFilter("muted");
        }
      }
    }, (e: Error) => toast(e.message));
  useEffect(loadSources, []);

  const changeSourceFilter = (filter: typeof sourceFilter) => {
    setSourceFilter(filter);
    setMergeIds([]);
    setMerged(null);
  };
  const toggleMute = (s: Source) => {
    const muted = !s.muted;
    setPendingMute({ id: s.id, muted });
    void api(`/api/logs/sources/${encodeURIComponent(s.id)}/mute`, { method: "PUT", body: { muted }, keepalive: true }).then(() => {
      setSources((list) => list?.map((item) => item.id === s.id ? { ...item, muted } : item) ?? null);
      setMergeIds((ids) => ids.filter((id) => id !== s.id));
    }, (e: Error) => toast(e.message)).finally(() => setPendingMute(null));
  };

  // The search box waits for a pause in typing.
  useEffect(() => {
    const t = setTimeout(() => setF((x) => (x.q === typed ? x : { ...x, q: typed })), 350);
    return () => clearTimeout(t);
  }, [typed]);

  useEffect(() => {
    if (!source && !mergeOn) {
      setBusy(false);
      return;
    }
    let live = true;
    setBusy(true);
    const done = () => { if (live) setBusy(false); };
    const failed = (e: Error) => { if (live) toast(e.message); };
    if (mergeOn) {
      void api<unknown>(`/api/logs/merged?${mergedQuery(mergeIds, f, Date.now(), { limit: 300 })}`).then((r) => { if (live) setMerged(safeLogMerged(r)); }, failed).finally(done);
    } else if (merging) {
      done();
    } else if (tab === "patterns") {
      void api<unknown>(`/api/logs/patterns?${logQuery(source, { levels: f.levels, range: f.range })}`).then((r) => { if (live) setPatterns(safeLogPatterns(r)); }, failed).finally(done);
    } else {
      void api<unknown>(`/api/logs/search?${logQuery(source, f, Date.now(), { context: 2, limit: 200 })}`).then((r) => { if (live) setFound(safeLogSearch(r)); }, failed).finally(done);
    }
    return () => { live = false; };
  }, [source, tab, f, merging, mergeOn, mergeIds, refresh]);
  useEffect(() => {
    setPatterns(null);
    setFound(null);
    setOpen({});
    setExplained({});
  }, [source]);

  const shown = useMemo(() => {
    const list = patterns?.patterns ?? [];
    const q = f.q.trim().toLowerCase();
    return surgingFirst(list).filter((p) => (showIgnored || p.label !== "ignore" || p.surging) && (!f.cat || p.cat === f.cat) && (!q || p.template.toLowerCase().includes(q) || p.sample.toLowerCase().includes(q)));
  }, [patterns, showIgnored, f.q, f.cat]);
  const ignored = (patterns?.patterns ?? []).filter((p) => p.label === "ignore" && !p.surging).length;
  const cats = useMemo(() => [...new Set([...(found?.cats ?? []), ...(patterns?.patterns ?? []).map((p) => p.cat).filter((c): c is string => !!c)])].sort(), [found, patterns]);

  const toggleLevel = (l: LogLevel) => setF((x) => ({ ...x, levels: x.levels.includes(l) ? x.levels.filter((y) => y !== l) : [...x.levels, l] }));
  const showLines = (p: Pattern) => {
    if (open[p.id]) return setOpen(({ [p.id]: _, ...rest }) => rest);
    setOpen((o) => ({ ...o, [p.id]: "loading" }));
    void api<{ entries?: unknown }>(`/api/logs/patterns/${p.id}/lines?source=${encodeURIComponent(source)}&limit=30`).then(
      (r) => setOpen((o) => ({ ...o, [p.id]: safeLogEntries(r?.entries) })),
      (e: Error) => {
        toast(e.message);
        setOpen(({ [p.id]: _, ...rest }) => rest);
      },
    );
  };
  /** Sets or clears a label; any label change (or "Keep ignoring", `rebase`) ends the surge flag on this row. */
  const setLabel = (p: Pattern, label: Label | null, rebase = false) =>
    void api(`/api/logs/patterns/${p.id}/label`, { method: "PUT", body: { source, label, ...(rebase ? { rebase: true } : {}) } }).then(() => setPatterns((x) => x && { ...x, patterns: x.patterns.map((y) => (y.id === p.id ? { ...y, ...(label ? { label } : { label: undefined }), surging: undefined, surgeRatio: undefined } : y)) }), (e: Error) => toast(e.message));
  const surgingCount = (patterns?.patterns ?? []).filter((p) => p.surging).length;
  const explain = (p: Pattern) => {
    setExplained((x) => ({ ...x, [p.id]: "loading" }));
    void api<Explained>("/api/logs/explain", { method: "POST", body: { kind: "pattern", source, patternId: p.id, lang: getLocale(), ...(model ? { modelId: model } : {}) } }).then(
      (r) => setExplained((x) => ({ ...x, [p.id]: explainedOf(r) })),
      (e: Error) => {
        toast(e.message);
        setExplained(({ [p.id]: _, ...rest }) => rest);
      },
    );
  };
  const summarize = () => {
    setSummary("loading");
    void api<Explained>("/api/logs/explain", { method: "POST", body: { kind: "hour", lang: getLocale(), ...(model ? { modelId: model } : {}) } }).then((r) => setSummary(explainedOf(r)), (e: Error) => {
      toast(e.message);
      setSummary(null);
    });
  };
  const loadModels = () => {
    if (models) return;
    void api<ModelListing>("/api/models").then((l) => setModels((Array.isArray(l?.models) ? l.models : []).filter((m) => m?.category === "chat")), () => setModels([]));
  };
  const addFile = () =>
    void api<{ source: Source }>("/api/logs/files", { method: "POST", body: { path: addPath } }).then((r) => {
      setAddPath("");
      loadSources();
      changeSourceFilter("active");
      if (typeof r?.source?.id === "string") setSource(r.source.id);
    }, (e: Error) => toast(e.message));
  const removeFile = (s: Source) =>
    void api(`/api/logs/files/${s.id}`, { method: "DELETE" }).then(() => {
      if (source === s.id) setSource("");
      loadSources();
    }, (e: Error) => toast(e.message));

  const explainNote = (r: Explained) => (r.model ? L(`הוסבר על ידי ${r.model}${r.hidden ? ` · ${r.hidden} פרטים רגישים הוסתרו לפני השליחה` : ""}`, `Explained by ${r.model}${r.hidden ? ` · ${r.hidden} sensitive details hidden before sending` : ""}`) : "");

  return (
    <div className="page logs-page">
      <div className="row logs-head">
        <h1 className="grow">{L("יומנים", "Logs")}</h1>
        <button type="button" className="primary" disabled={summary === "loading"} onClick={summarize}>{summary === "loading" ? L("מסכם…", "Summarizing…") : L("✨ סכם את השגיאות של השעה האחרונה", "✨ Summarize the last hour's errors")}</button>
        <button type="button" aria-pressed={usageView} className={usageView ? "on" : ""} onClick={() => setUsageView((x) => !x)}>{usageView ? L("חזרה ליומנים", "Back to logs") : L("📈 יומן שימוש", "📈 Usage log")}</button>
        <button type="button" disabled={busy || !!pendingMute} onClick={() => { loadSources(); setRefresh((n) => n + 1); }}>{L("רענן", "Refresh")}</button>
      </div>
      <p className="muted small">{L("כל היומנים של KesherAI, המנועים, הסוכנים ו-Unreal/Unity במקום אחד: חיפוש, קיבוץ לתבניות והסבר עם המודל המקומי. רק קריאה; שום יומן לא נשלח לענן אלא אם בחרת מודל ענן.", "Every log of KesherAI, the engines, the agents and Unreal/Unity in one place: search, grouping into patterns, and Explain with the local model. Read only; no log goes to the cloud unless you pick a cloud model.")}</p>
      <LogAlertToggle />

      {summary && summary !== "loading" && (
        <section className="card stack logs-explain">
          <div className="row"><strong className="grow">{L("השגיאות של השעה האחרונה", "The last hour's errors")}</strong><button type="button" className="chip" aria-label={L("סגור", "Close")} onClick={() => setSummary(null)}>✕</button></div>
          <RichText text={summary.text} />
          {summary.model && <span className="muted small">{explainNote(summary)}</span>}
        </section>
      )}

      {usageView ? <UsageLogView /> : (
      <div className={`logs-body${merging ? " merging" : ""}`}>
        <Segmented className="logs-source-filter" aria-label={L("סינון מקורות", "Filter sources")} value={sourceFilter}
          onChange={changeSourceFilter} options={[
            { id: "active", label: L("פעילים", "Active") },
            { id: "muted", label: L("מושתקים", "Muted") },
          ]} />
        <aside className="logs-sources card" aria-label={L("מקורות", "Sources")}>
          {merging && <p className="muted small">{L(`סמנו עד ${MERGE_MAX} יומנים למיזוג (${mergeIds.length} מסומנים)`, `Tick up to ${MERGE_MAX} logs to merge (${mergeIds.length} ticked)`)}</p>}
          {GROUPS.map(([g, gHe, gEn]) => {
            const list = visibleSources.filter((s) => s.group === g);
            if (!list.length) return null;
            return (
              <div key={g} className="logs-group">
                <div className="muted small logs-group-title">{L(gHe, gEn)}</div>
                {list.map((s) => (
                  <div key={s.id} className={`logs-source${(merging ? mergeIds.includes(s.id) : s.id === source) ? " on" : ""}`}>
                    <button type="button" className="logs-source-pick" aria-pressed={merging ? mergeIds.includes(s.id) : s.id === source} onClick={() => pickSource(s.id)}>
                      <span className="grow" dir="auto">{merging && <span className="logs-source-tick" aria-hidden="true">{mergeIds.includes(s.id) ? "☑ " : "☐ "}</span>}{nameOf(s)}</span>
                      <span className="muted small" dir="ltr">{[sizeText(s.size), s.modified ? ago(s.modified, he()) : ""].filter(Boolean).join(" · ")}</span>
                    </button>
                    {s.removable && !isRemote() && <button type="button" className="chip" aria-label={L("הסר מהרשימה", "Remove from the list")} onClick={() => removeFile(s)}>✕</button>}
                  </div>
                ))}
              </div>
            );
          })}
          {!isRemote() && (
            <div className="logs-add stack">
              <input dir="ltr" value={addPath} onChange={(e) => setAddPath(e.target.value)} placeholder={L("נתיב מלא לקובץ יומן", "Full path of a log file")} aria-label={L("הוסף קובץ יומן", "Add a log file")} />
              <button type="button" disabled={!addPath.trim()} onClick={addFile}>{L("＋ הוסף קובץ", "＋ Add a file")}</button>
              <span className="muted small">{L("רק קבצים בתיקיית הבית, לא קבצי מפתחות או סיסמאות.", "Only files in your home folder, never key or password files.")}</span>
            </div>
          )}
        </aside>

        <section className="logs-main stack">
          {sources && !current && <EmptyState icon="box" text={sourceFilter === "muted" ? L("אין מקורות מושתקים.", "No muted sources.") : L("אין מקורות פעילים.", "No active sources.")} />}
          {(current || !sources) && <>
          <select className="logs-source-select" value={source} onChange={(e) => setSource(e.target.value)} aria-label={L("יומן", "Log")}>
            {GROUPS.map(([g, gHe, gEn]) => {
              const list = visibleSources.filter((s) => s.group === g);
              return list.length ? <optgroup key={g} label={L(gHe, gEn)}>{list.map((s) => <option key={s.id} value={s.id}>{nameOf(s)}</option>)}</optgroup> : null;
            })}
          </select>
          <div className="row logs-tabs">
            <Segmented aria-label={L("תצוגה", "View")} value={merging ? "merge" : tab}
              onChange={(id) => {
                if (id === "merge") { setMerging(true); setMergeIds((cur) => (cur.length ? cur : source ? [source] : [])); return; }
                setMerging(false);
                setTab(id);
              }}
              options={[
                { id: "patterns" as const, label: L("תבניות", "Patterns") },
                { id: "lines" as const, label: L("שורות", "Lines") },
                { id: "merge" as const, title: L("שורות של כמה יומנים ברצף אחד לפי זמן", "Lines of several logs in one list by time"), label: L("מיזוג", "Merge") },
              ]} />
            {current && !merging && <span className="muted small grow log-source-note" dir="auto">{nameOf(current)}{current.modified ? ` · ${L("נכתב", "written")} ${ago(current.modified, he())}` : ""}</span>}
            {current && !merging && <button type="button" className="log-mute-source" disabled={!!pendingMute} onClick={() => toggleMute(current)}>{current.muted ? L("בטל השתקה", "Unmute") : L("השתק מקור", "Ignore emitter")}</button>}
          </div>

          <div className="logs-filters">
            <div className="row logs-search">
              <input className="grow" type="search" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={f.regex ? L("ביטוי רגולרי", "Regular expression") : L("חיפוש ביומן", "Search the log")} aria-label={L("חיפוש", "Search")} dir="auto" />
              <button type="button" className={`chip-text${f.regex ? " on" : ""}`} aria-pressed={f.regex} title={L("ביטוי רגולרי", "Regular expression")} onClick={() => setF((x) => ({ ...x, regex: !x.regex }))}>.*</button>
            </div>
            <div className="row logs-chips">
              {LEVELS.map((l) => (
                <button key={l} type="button" className={`chip-text lvl-chip lvl-${l}${f.levels.includes(l) ? " on" : ""}`} aria-pressed={f.levels.includes(l)} onClick={() => toggleLevel(l)}>{L(...LEVEL_TEXT[l])}</button>
              ))}
              <select value={f.range} onChange={(e) => setF((x) => ({ ...x, range: e.target.value as LogRange }))} aria-label={L("זמן", "Time")}>
                {(Object.keys(RANGES) as LogRange[]).map((r) => <option key={r} value={r}>{L(...RANGE_TEXT[r])}</option>)}
              </select>
              {cats.length > 0 && (
                <select value={f.cat} onChange={(e) => setF((x) => ({ ...x, cat: e.target.value }))} aria-label={L("קטגוריה", "Category")}>
                  <option value="">{L("כל הקטגוריות", "All categories")}</option>
                  {cats.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              )}
              <details className="logs-model" onToggle={(e) => (e.currentTarget.open ? loadModels() : undefined)}>
                <summary className="muted small">{model ? L(`הסבר עם: ${model}`, `Explain with: ${model}`) : L("הסבר עם: מודל מקומי", "Explain with: local model")}</summary>
                <select value={model} onChange={(e) => setModel(e.target.value)} aria-label={L("מודל להסבר", "Model for Explain")}>
                  <option value="">{L("מקומי (אוטומטי: הקטן שליד, אחרת הטעון)", "Local (auto: the small one beside, else the loaded one)")}</option>
                  {(models ?? []).map((m) => <option key={m.id} value={m.id}>{`${m.name}${m.location === "cloud" ? L(" · ענן", " · cloud") : ""}`}</option>)}
                </select>
                {models?.find((m) => m.id === model)?.location === "cloud" && <span className="small logs-cloud-note">{L("⚠ שורות היומן יישלחו לשירות ענן; מפתחות, סיסמאות, מיילים ונתיבים אישיים יוסתרו קודם.", "⚠ The log lines will go to a cloud service; keys, passwords, emails and personal paths are hidden first.")}</span>}
              </details>
            </div>
          </div>

                      {(!!(f.include?.length || f.exclude?.length) || savedFilters.length > 0) && (
                        <div className="logs-saved-filters row">
                          {savedFilters.map((sf) => (
                            <span key={sf.name} className="chip log-saved-chip" title={`${L("מסנן שמור", "Saved filter")}: ${sf.name}`}>
                              <button type="button" className="chip-text" onClick={() => applySaved(sf)}>{sf.name}</button>
                              <button type="button" className="chip-x" aria-label={L("מחק מסנן שמור", "Delete saved filter")} onClick={() => deleteSaved(sf.name)}>✕</button>
                            </span>
                          ))}
                          <div className="row logs-save-row">
                            <input className="logs-save-name" value={newFilterName} onChange={(e) => setNewFilterName(e.target.value)} placeholder={L("שם למסנן", "Filter name")} aria-label={L("שם למסנן חדש", "New filter name")} dir="auto" />
                            <button type="button" className="chip-text" disabled={!newFilterName.trim() || !(f.include?.length || f.exclude?.length)} onClick={saveCurrentFilter}>{L("שמור כמסנן", "Save as filter")}</button>
                          </div>
                        </div>
                      )}
                      {!!(f.include?.length || f.exclude?.length) && (
                        <div className="logs-active-filters row">
                          {(f.include ?? []).map((p) => (
                            <span key={`inc-${p}`} className="chip log-include-chip" title={L("רק זה", "Only this")}>
                              <span className="chip-label" dir="ltr">{p}</span>
                              <button type="button" className="chip-x" aria-label={L("הסר סינון", "Remove filter")} onClick={() => removeInclude(p)}>✕</button>
                            </span>
                          ))}
                          {(f.exclude ?? []).map((p) => (
                            <span key={`exc-${p}`} className="chip log-exclude-chip" title={L("בלי זה", "Hide this")}>
                              <span className="chip-label" dir="ltr">{p}</span>
                              <button type="button" className="chip-x" aria-label={L("הסר סינון", "Remove filter")} onClick={() => removeExclude(p)}>✕</button>
                            </span>
                          ))}
                        </div>
                      )}

                      {busy && !patterns && !found && <p className="muted">{L("קורא…", "Reading…")}</p>}

          {merging && !mergeOn && <p className="muted">{L("סמנו לפחות יומן אחד.", "Tick at least one log.")}</p>}
          {mergeOn && merged && (
            <>
              <p className="muted small">
                {L(`${merged.matched} שורות מתאימות מ-${mergeIds.length} יומנים, לפי זמן`, `${merged.matched} matching lines from ${mergeIds.length} logs, by time`)}
                {merged.truncated ? L(` · מוצגות ${merged.lines.length} האחרונות`, ` · showing the last ${merged.lines.length}`) : ""}
                {merged.readTruncated ? L(" · נקראו רק 16 MB האחרונים", " · only the last 16 MB were read") : ""}
              </p>
              <div className="log-lines card">
                {merged.lines.filter((l) => matchesIncludeExclude(l.entry.msg, f.include, f.exclude)).map((l, i) => {
                  const s = sources?.find((x) => x.id === l.source);
                  return <EntryLine key={`${l.source}-${l.entry.n}-${i}`} e={l.entry} tag={s ? nameOf(s) : l.source} onInclude={addInclude} onExclude={addExclude} />;
                })}
                {!merged.lines.filter((l) => matchesIncludeExclude(l.entry.msg, f.include, f.exclude)).length && <p className="muted">{L("לא נמצא.", "Nothing found.")}</p>}
              </div>
            </>
          )}

          {!merging && tab === "patterns" && patterns && (
            <>
              <p className="muted small">
                {L(`${shown.length} תבניות מתוך ${patterns.total} שורות`, `${shown.length} patterns from ${patterns.total} lines`)}
                {patterns.readTruncated ? L(" · נקראו רק 16 MB האחרונים", " · only the last 16 MB were read") : ""}
                {ignored > 0 && (
                  <>
                    {" · "}
                    <button type="button" className="link-btn" onClick={() => setShowIgnored((x) => !x)}>{showIgnored ? L(`הסתר ${ignored} שסומנו להתעלם`, `Hide ${ignored} ignored`) : L(`הצג ${ignored} שסומנו להתעלם`, `Show ${ignored} ignored`)}</button>
                    {!surgingCount && L(" · אף אחד מהם לא מזנק", " · none of them is surging")}
                  </>
                )}
              </p>
              {!shown.length && <p className="muted">{L("אין שורות שמתאימות לסינון.", "No lines match the filters.")}</p>}
              <ul className="logs-patterns">
                {shown.map((p) => {
                  const lines = open[p.id];
                  const ex = explained[p.id];
                  return (
                    <li key={p.id} className={`card log-pattern lvl-${p.level}${p.isNew ? " is-new" : ""}${p.label === "ignore" && !p.surging ? " dim" : ""}`}>
                      <div className="row log-pattern-head">
                        <span className={`log-count lvl-${p.level}`} dir="ltr">×{p.count}</span>
                        {p.isNew && <span className="pill log-new">{L("חדש", "New")}</span>}
                        {p.rising && !p.surging && <span className="pill log-rising">{L("↗ עולה", "↗ Rising")}</span>}
                        {p.cat && <span className="muted small" dir="ltr">{p.cat}</span>}
                        <span className="grow" />
                        <Trend trend={p.trend} rising={p.rising} surge={p.surging} />
                      </div>
                      <code className="log-template" dir="ltr">{p.template}</code>
                      {p.surging && <SurgeRow p={p} lines={!!lines} onKeep={() => setLabel(p, "ignore", true)} onLines={() => showLines(p)} onStop={() => setLabel(p, null)} />}
                      <div className="muted small" dir="auto">{p.first ? L(`ראשונה ${ago(p.first, true)} · אחרונה ${ago(p.last, true)}`, `First ${ago(p.first, false)} · last ${ago(p.last, false)}`) : ""}{p.last ? <span className="log-when" dir="ltr"> ({timeText(p.last)})</span> : null}</div>
                      <div className="row log-actions">
                        <button type="button" className="chip-text" aria-expanded={!!lines} onClick={() => showLines(p)}>{lines ? L("הסתר שורות", "Hide lines") : L("השורות", "Lines")}</button>
                        <button type="button" className="chip-text" disabled={ex === "loading"} onClick={() => explain(p)}>{ex === "loading" ? L("מסביר…", "Explaining…") : L("✨ הסבר", "✨ Explain")}</button>
                        <select className="log-label" value={p.label ?? ""} onChange={(e) => setLabel(p, (e.target.value || null) as Label | null)} aria-label={L("תווית", "Label")}>
                          <option value="">{L("בלי תווית", "No label")}</option>
                          {(Object.keys(LABEL_TEXT) as Label[]).map((k) => <option key={k} value={k}>{L(...LABEL_TEXT[k])}</option>)}
                        </select>
                      </div>
                      {ex && ex !== "loading" && (
                        <div className="logs-explain stack">
                          <RichText text={ex.text} />
                          {ex.model && <span className="muted small">{explainNote(ex)}</span>}
                        </div>
                      )}
                      {lines === "loading" && <p className="muted small">{L("קורא…", "Reading…")}</p>}
                      {Array.isArray(lines) && <div className="log-lines">{lines.map((e) => <EntryLine key={e.n} e={e} />)}</div>}
                    </li>
                  );
                })}
              </ul>
            </>
          )}

          {!merging && tab === "lines" && found && (
            <>
              <p className="muted small">
                {L(`${found.matched} שורות מתאימות מתוך ${found.total}`, `${found.matched} matching lines of ${found.total}`)}
                {found.truncated ? L(` · מוצגות ${found.hits.length} האחרונות`, ` · showing the last ${found.hits.length}`) : ""}
                {found.readTruncated ? L(" · נקראו רק 16 MB האחרונים", " · only the last 16 MB were read") : ""}
              </p>
              <div className="log-lines card">
                                {found.hits.filter((h) => matchesIncludeExclude(h.entry.msg, f.include, f.exclude)).map((h) => (
                                  <div key={h.entry.n} className="log-hit">
                                    {h.before.map((e) => <EntryLine key={`b${e.n}`} e={e} dim />)}
                                    <EntryLine e={h.entry} onInclude={addInclude} onExclude={addExclude} />
                                    {h.after.map((e) => <EntryLine key={`a${e.n}`} e={e} dim />)}
                                  </div>
                                ))}
                                {!found.hits.filter((h) => matchesIncludeExclude(h.entry.msg, f.include, f.exclude)).length && <p className="muted">{L("לא נמצא.", "Nothing found.")}</p>}
                              </div>
            </>
          )}
          </>}
        </section>
      </div>
      )}
    </div>
  );
}

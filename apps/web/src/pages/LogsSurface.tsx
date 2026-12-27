/**
 * The Logs page inside the chat (the `logs_status` tool; WORK_LIST category 0, Roee 28.11: every page also works inside
 * the chat). The card shows the patterns the owner ignored that are surging again and the top patterns of KesherAI's
 * log; the panel adds the source picker, "Keep ignoring" / "Stop ignoring" and "Show lines". Everything acts through the
 * Logs page's own routes (`/api/logs/...`), never through a model turn. Works the same on a 390 px phone (the panel
 * opens full screen) and over remote.
 */
import { useState } from "react";
import { api } from "../api";
import { toast } from "../library";
import { defaultLogSource, ignoredSurging, safeLogEntries, safeLogPatterns, safeLogSources, surgeText, topPatterns, trendPath, type LogPatternLite } from "../logs-view";
import { getLocale } from "../i18n";
import { L, StateNote, StatusCard, StatusPanel, useLive } from "../StatusSurfaceShell";
import { loadState } from "../status-surfaces-view";
import type { SurfaceCardProps, SurfacePanelProps } from "../surfaces";
import "./logs-surface.css";
import { Button } from "../ui/Button";
import { Select } from "../ui/Select";

/** A log source as `/api/logs/sources` sends it (the part read here). */
interface SourceLite { id: string; name: string; nameHe: string; group: string }

/** What the surface shows: the source, and its patterns of the last 24 hours. */
interface LogsView { sources: SourceLite[]; source: string; patterns: LogPatternLite[] }

/**
 * Reads the sources and the patterns of one of them (the default source when none is given).
 *
 * @param source - The source id, or "" for KesherAI's own log.
 */
async function readLogs(source: string): Promise<LogsView> {
  // Both answers checked by the Logs page's readers (logs-view.ts): an older PC or a cut answer never crashes the card.
  const sources: SourceLite[] = safeLogSources((await api<{ sources?: unknown }>("/api/logs/sources"))?.sources);
  const id = sources.some((s) => s.id === source) ? source : defaultLogSource(sources);
  if (!id) return { sources, source: "", patterns: [] };
  const r = safeLogPatterns(await api<unknown>(`/api/logs/patterns?source=${encodeURIComponent(id)}&since=${Date.now() - 24 * 3_600_000}`));
  return { sources, source: id, patterns: r.patterns };
}

/** One pattern's text (its template) and a small bar chart of its trend. */
function PatternText({ p }: { p: LogPatternLite }) {
  const d = trendPath(p.trend, 48, 14);
  return (
    <span className="grow logs-surface-text">
      <code dir="auto">{p.template}</code>
      <span className="muted"> · ×{p.count}</span>
      {d && <svg className="logs-surface-trend" width="48" height="14" viewBox="0 0 48 14" aria-hidden="true"><path d={d} fill="currentColor" /></svg>}
    </span>
  );
}

/**
 * The chat's card: how many ignored patterns are surging, the first two, and the three most frequent patterns.
 *
 * @param props - `item`: the item the tool made.
 */
export function LogsCard({ item }: SurfaceCardProps) {
  const { data, error, reload } = useLive(() => readLogs(""), 0);
  const up = data ? ignoredSurging(data.patterns) : [];
  const top = data ? topPatterns(data.patterns, 3) : [];
  const state = loadState(data, error, !!data && !up.length && !top.length);
  const he = getLocale() === "he";
  return (
    <StatusCard item={item} icon="📜" title={L("יומנים", "Logs")} state={state} error={error} retry={reload} empty={L("אין דפוסים ביומן ב-24 השעות האחרונות.", "No patterns in the log in the last 24 hours.")} stateWord={up.length ? L(`מזנקים: ${up.length}`, `${up.length} surging`) : L("אין זינוק", "No surge")} tone={up.length ? "warn" : "good"}>
      <div className="stack small status-lines">
        <span role="status" dir="auto">{up.length ? `⚠ ${L(`${up.length} מהדפוסים שהתעלמת מהם מזנקים שוב`, `${up.length} ignored pattern(s) surging again`)}` : `✓ ${L("אף דפוס שהתעלמת ממנו לא מזנק", "No ignored pattern is surging")}`}</span>
        {up.slice(0, 2).map((p) => <span key={p.id} className="logs-surface-row"><PatternText p={p} /><b className="error">{surgeText(p.surgeRatio, he)}</b></span>)}
        {top.map((p) => <span key={p.id} className="logs-surface-row"><PatternText p={p} /></span>)}
      </div>
    </StatusCard>
  );
}

/** One row of the panel: the pattern, its surge, and its actions (44 px targets, wrapping on a phone). */
function Row({ p, source, surging, done }: { p: LogPatternLite; source: string; surging: boolean; done: () => void }) {
  const [lines, setLines] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const he = getLocale() === "he";
  const label = (value: "ignore" | null, rebase: boolean) => {
    setBusy(true);
    void api(`/api/logs/patterns/${p.id}/label`, { method: "PUT", body: { source, label: value, ...(rebase ? { rebase: true } : {}) } }).then(done, (e: Error) => toast(e.message)).finally(() => setBusy(false));
  };
  const show = () => void api<{ entries?: unknown }>(`/api/logs/patterns/${p.id}/lines?source=${encodeURIComponent(source)}&limit=5`).then((r) => setLines(safeLogEntries(r?.entries).map((e) => e.msg)), (e: Error) => toast(e.message));
  return (
    <li className="stack logs-surface-item">
      <div className="row wrap logs-surface-row"><PatternText p={p} />{surging && <b className="error">{surgeText(p.surgeRatio, he)}</b>}</div>
      <div className="row wrap logs-surface-actions">
        {surging && <Button type="button" disabled={busy} onClick={() => label("ignore", true)}>{L("המשך להתעלם", "Keep ignoring")}</Button>}
        {surging && <Button type="button" disabled={busy} onClick={() => label(null, false)}>{L("הפסק להתעלם", "Stop ignoring")}</Button>}
        <Button type="button" className="ghost" onClick={lines ? () => setLines(null) : show} aria-expanded={!!lines}>{lines ? L("הסתר שורות", "Hide lines") : L("הצג שורות", "Show lines")}</Button>
      </div>
      {lines && <pre className="logs-surface-lines small" dir="auto">{lines.join("\n") || L("אין שורות.", "No lines.")}</pre>}
    </li>
  );
}

/**
 * The side panel: the source picker, the surging ignored patterns with their actions, and the top ten patterns.
 *
 * @param props - `full` / `onFull`: full screen.
 */
export function LogsPanel({ full, onFull }: SurfacePanelProps) {
  const [source, setSource] = useState("");
  const { data, error, reload } = useLive(() => readLogs(source), 15_000);
  const state = loadState(data, error, false);
  const he = getLocale() === "he";
  const up = data ? ignoredSurging(data.patterns) : [];
  const top = data ? topPatterns(data.patterns.filter((p) => !p.surging), 10) : [];
  return (
    <StatusPanel icon="📜" title={L("יומנים", "Logs")} full={full} onFull={onFull} className="logs-surface-panel">
      {state !== "done" || !data ? <StateNote state={state} empty="" error={error} retry={reload} /> : (
        <>
          <label className="stack small">
            {L("מקור", "Source")}
            <Select className="ksel-field" value={data.source} onChange={(e) => { setSource(e.target.value); window.setTimeout(reload, 0); }}>
              {data.sources.map((s) => <option key={s.id} value={s.id}>{he ? s.nameHe : s.name}</option>)}
            </Select>
          </label>
          <h3 className="small" dir="auto">{L("הוזנחו, אבל מזנקים", "Ignored, but surging")}</h3>
          {up.length ? <ul className="stack logs-surface-list">{up.map((p) => <Row key={p.id} p={p} source={data.source} surging done={reload} />)}</ul> : <p className="small muted" dir="auto">{L("אף דפוס שהתעלמת ממנו לא מזנק.", "None of the patterns you ignored is surging.")}</p>}
          <h3 className="small" dir="auto">{L("הדפוסים הנפוצים (24 שעות)", "Top patterns (24 hours)")}</h3>
          {top.length ? <ul className="stack logs-surface-list">{top.map((p) => <Row key={p.id} p={p} source={data.source} surging={false} done={reload} />)}</ul> : <p className="small muted" dir="auto">{L("אין דפוסים בטווח הזה.", "No patterns in this range.")}</p>}
        </>
      )}
    </StatusPanel>
  );
}

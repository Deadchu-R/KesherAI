import { useCallback, useEffect, useState, type CSSProperties } from "react";
import type { ExposureStatus } from "@kesher/shared";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { startPolling } from "./poll";
import { closePanel, openSurface } from "./ArtifactPanel";
import { areaRows, isGameDevPreset, logText, shouldPoll } from "./connector-tools-view";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";
import { IconButton } from "./ui/IconButton";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** Long words wrap inside their box instead of escaping it (390 px and 1280 px). */
const fit: CSSProperties = { minWidth: 0, overflowWrap: "anywhere" };

/**
 * Settings > Connector: which areas of KesherAI's tools other AI apps (Claude, Gemini, any MCP client) may use, a switch
 * per area, the calls waiting for the owner's yes, and the live log of what they asked. Every switch and button acts
 * through its own API call, never a chat message; works on the PC and from the paired phone (remote).
 *
 * @param props - `compact`: the chat card's shorter header.
 */
export function ConnectorTools({ compact = false }: { compact?: boolean }) {
  const he = getLocale() === "he";
  const [status, setStatus] = useState<ExposureStatus | undefined>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const read = useCallback(async () => {
    try {
      setStatus(await api<ExposureStatus>("/api/connector-tools"));
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  // Slow while nothing waits, quick while a call waits for the owner or a job runs; paused while the page is hidden.
  const fast = shouldPoll(status);
  useEffect(() => {
    const stop = startPolling(read, fast ? 3000 : 15_000, { whenHidden: "pause", skipFirst: true });
    return () => stop();
  }, [read, fast]);
  useEffect(() => void read(), [read]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      await read();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  const setArea = (area: string, on: boolean) => act(() => api("/api/connector-tools/areas", { method: "PUT", body: { area, on } }));
  const setTool = (tool: string, on: boolean) => act(() => api("/api/connector-tools/tools", { method: "PUT", body: { tool, on } }));
  const preset = (p: "game-dev" | "defaults") => act(() => api("/api/connector-tools/areas", { method: "PUT", body: { preset: p } }));
  const decide = (id: string, decision: "allow" | "deny", minutes?: number) => act(() => api(`/api/connector-tools/jobs/${id}`, { method: "POST", body: { decision, ...(minutes ? { minutes } : {}) } }));

  const rows = status ? areaRows(status, he) : [];
  return (
    <div className="stack connector-tools" style={{ gap: 8, minWidth: 0 }}>
      {!compact && <h3 dir="auto" style={{ ...fit, margin: 0 }}>{L("מחבר: הכלים של KesherAI לאפליקציות אחרות", "Connector: KesherAI's tools for other apps")}</h3>}
      <p className="muted small" dir="auto" style={fit}>
        {L("אפליקציית AI אחרת (Claude, Gemini ועוד) יכולה להשתמש בכלים של KesherAI דרך MCP, כך שבקשה אחת כמו \"תכין משחק קטן\" רצה בשרשרת. כל תחום נשלט בנפרד, וכל שינוי מחכה לאישור שלך.", "Another AI app (Claude, Gemini and more) can use KesherAI's tools through MCP, so one prompt like \"make a small game\" runs as a chain. Each area has its own switch, and every change waits for your yes.")}
      </p>
      {status && !status.connectorOn && (
        <p className="error small" dir="auto" style={fit}>{L("המתג הראשי כבוי: הגדרות > Kesher Cloud > \"מחבר Claude רשאי לקרוא ולהריץ\". כל עוד הוא כבוי, שום קריאה לא עוברת.", "The main switch is off: Settings > Kesher Cloud > \"Claude connector may read and run\". While it is off, no call gets through.")}</p>
      )}
      <div className="row" style={{ gap: "var(--sp-2)", flexWrap: "wrap" }}>
        <Button type="button" className="connector-preset-game" style={{ minHeight: 44 }} disabled={busy || !status} aria-pressed={status ? isGameDevPreset(status) : false} onClick={() => void preset("game-dev")}>{L("תבנית: פיתוח משחק", "Preset: game dev")}</Button>
        <Button type="button" className="ghost connector-preset-defaults" style={{ minHeight: 44 }} disabled={busy || !status} onClick={() => void preset("defaults")}>{L("חזרה לברירות מחדל", "Back to defaults")}</Button>
      </div>
      {rows.length > 0 && (
        <ul className="stack" style={{ listStyle: "none", margin: 0, padding: 0, gap: 8 }}>
          {rows.map((r) => (
            <li key={r.id} className="row connector-area" style={{ gap: 10, alignItems: "flex-start", flexWrap: "nowrap" }}>
              <input type="checkbox" role="switch" aria-label={r.title} checked={r.on} disabled={busy} style={{ width: 28, height: 28, flexShrink: 0 }} onChange={(e) => void setArea(r.id, e.target.checked)} />
              <span className="stack" style={{ ...fit, flex: 1, gap: 2 }}>
                <strong dir="auto" style={fit}>{r.title} <span className="muted small">· {r.on ? L("דלוק", "on") : L("כבוי", "off")} · {r.tools} {L("כלים", "tools")}</span></strong>
                <span className="small" dir="auto" style={fit}>{r.about}</span>
                <span className="muted small" dir="auto" style={fit}>{r.hint}</span>
                {r.on && !!r.names?.length && (
                  <details className="connector-area-tools">
                    <summary className="small" style={{ minHeight: 44, cursor: "pointer", alignContent: "center" }}>{L("כלים בנפרד", "Single tools")}{r.names.some((t) => !t.on) && ` · ${r.names.filter((t) => !t.on).length} ${L("כבויים", "off")}`}</summary>
                    {r.names.map((t) => (
                      <label key={t.name} className="row" style={{ gap: 10, minHeight: 44, alignItems: "center", flexWrap: "nowrap" }}>
                        <input type="checkbox" role="switch" checked={t.on} disabled={busy} style={{ width: 24, height: 24, flexShrink: 0 }} onChange={(e) => void setTool(t.name, e.target.checked)} />
                        <code className="small" dir="ltr" style={fit}>{t.name}</code>
                      </label>
                    ))}
                  </details>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {status && status.pending.length > 0 && (
        <div className="stack connector-pending" style={{ gap: 6 }} aria-live="polite">
          <strong dir="auto" style={fit}>{L("מחכה לאישור שלך", "Waiting for your yes")}</strong>
          {status.pending.map((j) => (
            <Card variant="card" key={j.jobId} className="stack" style={{ gap: 4, minWidth: 0 }}>
              <strong dir="auto" style={fit}>{j.tool} <span className="muted small">· {j.area}</span></strong>
              <pre className="small" dir="auto" style={{ ...fit, whiteSpace: "pre-wrap", maxHeight: 140, overflow: "auto", margin: 0 }}>{j.preview ?? j.argsPreview ?? ""}</pre>
              <div className="row" style={{ gap: "var(--sp-2)", flexWrap: "wrap" }}>
                <Button variant="primary" type="button" style={{ minHeight: 44 }} disabled={busy} onClick={() => void decide(j.jobId, "allow")}>{L("אישור", "Allow")}</Button>
                <Button type="button" style={{ minHeight: 44 }} disabled={busy} onClick={() => void decide(j.jobId, "allow", 10)}>{L("אישור ל-10 דקות", "Allow for 10 min")}</Button>
                <Button type="button" className="ghost" style={{ minHeight: 44 }} disabled={busy} onClick={() => void decide(j.jobId, "deny")}>{L("דחייה", "Deny")}</Button>
              </div>
            </Card>
          ))}
        </div>
      )}
      {status && status.log.length > 0 && (
        <div className="stack connector-log" style={{ gap: 2 }}>
          <strong dir="auto" style={fit}>{L("מה ביקשו לאחרונה", "What was asked lately")}</strong>
          {status.log.slice(0, compact ? 5 : 12).map((l, i) => (
            <span key={`${l.at}-${i}`} className="muted small" dir="auto" style={fit}>{new Date(l.at).toLocaleTimeString()} · {logText(l, he)}</span>
          ))}
        </div>
      )}
      {error && <p className="error small" dir="auto" style={fit}>{error}</p>}
    </div>
  );
}

/**
 * The chat's card for the `connector_tools_status` tool: the switches and the waiting calls inside the message (at most
 * 560 px wide), acting directly without a model turn. "Open" shows the same in the side panel (full screen on the phone).
 *
 * @param props - The item the tool made.
 */
export function ConnectorToolsCard({ item }: SurfaceCardProps) {
  return (
    <Card as="section" variant="card" className="connector-tools-card" style={{ maxWidth: 560, width: "100%", boxSizing: "border-box", margin: "6px 0", minWidth: 0 }} aria-label={L("מחבר", "Connector")}>
      <div className="row" style={{ gap: "var(--sp-2)", alignItems: "center", flexWrap: "nowrap" }}>
        <strong className="grow" dir="auto" style={fit}>🔌 {L("מחבר: כלים לאפליקציות אחרות", "Connector: tools for other apps")}</strong>
        <Button type="button" className="ghost small" style={{ flexShrink: 0, minHeight: 44 }} onClick={() => openSurface(item)}>{L("פתיחה", "Open")} ›</Button>
      </div>
      <ConnectorTools compact />
    </Card>
  );
}

/**
 * The side panel (full screen on the phone): the same page.
 *
 * @param props - `full` / `onFull`: full screen.
 */
export function ConnectorToolsPanel({ full, onFull }: SurfacePanelProps) {
  return (
    <div className="fl-sf connector-tools-panel">
      <div className="artifact-bar">
        <Button variant="quiet" className="artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</Button>
        <strong className="grow" dir="auto" style={fit}>🔌 {L("מחבר", "Connector")}</strong>
        <IconButton className="artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</IconButton>
        <IconButton className="artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</IconButton>
      </div>
      <div className="fl-body"><ConnectorTools compact /></div>
    </div>
  );
}

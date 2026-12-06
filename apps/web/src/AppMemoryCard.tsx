/**
 * Health › "KesherAI's memory": every KesherAI process (Electron's `app.getAppMetrics()` through
 * GET /api/pc-health/app-memory) with its working set, biggest first, and the total. A collapsed card: it reads only when
 * opened (and then every 10 s while open). It is part of the Health page, so the phone and the chat panel show it too.
 */
import { useEffect, useState } from "react";
import { formatMb, type AppMemory } from "@kesher/shared";
import { api } from "./api";
import { getLocale } from "./i18n";
import { startPolling } from "./poll";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

/** The collapsed card. */
export function AppMemoryCard() {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<AppMemory | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open) return;
    const load = () => void api<AppMemory>("/api/pc-health/app-memory").then((r) => { setData(r); setFailed(false); }, () => setFailed(true));
    load();
    const t = startPolling(load, 10_000, { whenHidden: "pause", skipFirst: true });
    return t;
  }, [open]);
  return (
    <details className="card app-memory" onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary dir="auto" style={{ minHeight: 44, display: "flex", alignItems: "center" }}>🧠 {L("הזיכרון של KesherAI", "KesherAI's memory")}{data ? ` · ${formatMb(data.totalMb)}` : ""}</summary>
      {failed && <p className="small muted" dir="auto">{L("לא הצלחנו לקרוא את הזיכרון.", "Could not read the memory.")}</p>}
      {!data && !failed && <p className="small muted">{L("טוען…", "Loading…")}</p>}
      {data && (
        <div className="stack">
          {data.source === "node" && <p className="small muted" dir="auto">{L("רק תהליך הליבה (בלי פירוט של חלונות האפליקציה).", "Only the core process (no per-window detail without the desktop app).")}</p>}
          <ul className="stack" style={{ listStyle: "none", margin: 0, padding: 0 }}>
            {data.processes.map((p) => (
              <li key={p.pid} className="row" style={{ minWidth: 0, gap: 8 }}>
                <span className="grow" dir="auto" style={{ minWidth: 0, overflowWrap: "anywhere" }}>{p.name}{p.name !== p.type ? ` · ${p.type}` : ""} <bdi dir="ltr" className="muted small">#{p.pid}</bdi></span>
                <b dir="ltr">{formatMb(p.mb)}</b>
              </li>
            ))}
          </ul>
          <div className="row" style={{ gap: 8 }}><strong className="grow" dir="auto">{L("סה״כ", "Total")}</strong><b dir="ltr">{formatMb(data.totalMb)}</b></div>
        </div>
      )}
    </details>
  );
}

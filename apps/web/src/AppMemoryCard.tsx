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
import { CardHead } from "./ui/Rows";
import { ErrorRetry, LoadingRows } from "./ui/StateViews";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

/** The collapsed card. */
export function AppMemoryCard() {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<AppMemory | null>(null);
  const [failed, setFailed] = useState(false);
  const load = () => void api<AppMemory>("/api/pc-health/app-memory").then((r) => { setData(r); setFailed(false); }, () => setFailed(true));
  useEffect(() => {
    if (!open) return;
    load();
    const t = startPolling(load, 10_000, { whenHidden: "pause", skipFirst: true });
    return t;
  }, [open]);
  return (
    <details className="card has-head app-memory" onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary style={{ minHeight: 44, display: "flex", alignItems: "center" }}>
        <CardHead icon="layers" level={3} title={L("הזיכרון של KesherAI", "KesherAI's memory")} state={data ? <bdi dir="ltr">{formatMb(data.totalMb)}</bdi> : undefined} />
      </summary>
      {failed && !data && <ErrorRetry what={L("לא הצלחנו לקרוא את הזיכרון.", "Could not read the memory.")} onRetry={load} />}
      {!data && !failed && <LoadingRows what={L("את הזיכרון", "the memory")} />}
      {data && (
        <div className="stack">
          {data.source === "node" && <p className="small muted" dir="auto">{L("רק תהליך הליבה (בלי פירוט של חלונות האפליקציה).", "Only the core process (no per-window detail without the desktop app).")}</p>}
          <ul className="stack" style={{ listStyle: "none", margin: 0, padding: 0 }}>
            {data.processes.map((p) => (
              <li key={p.pid} className="row" style={{ minWidth: 0, gap: "var(--sp-2)" }}>
                <span className="grow" dir="auto" style={{ minWidth: 0, overflowWrap: "anywhere" }}>{p.name}{p.name !== p.type ? ` · ${p.type}` : ""} <bdi dir="ltr" className="muted small">#{p.pid}</bdi></span>
                <b dir="ltr">{formatMb(p.mb)}</b>
              </li>
            ))}
          </ul>
          <div className="row" style={{ gap: "var(--sp-2)" }}><strong className="grow" dir="auto">{L("סה״כ", "Total")}</strong><b dir="ltr">{formatMb(data.totalMb)}</b></div>
        </div>
      )}
    </details>
  );
}

/**
 * Health › "Slow reads": the routes that passed the slow limit, counted per route pattern (GET /api/slow-routes,
 * perf-monitor.ts). Route patterns only, never ids or query strings. Reads only when opened.
 */
import { useEffect, useState } from "react";
import { api } from "./api";
import { getLocale } from "./i18n";
import { Card } from "./ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

interface SlowRoute {
  route: string;
  count: number;
  maxMs: number;
  lastAt: number;
}

/** The collapsed card. */
export function SlowRoutesCard() {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<SlowRoute[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open) return;
    void api<SlowRoute[]>("/api/slow-routes").then((r) => { setData(r); setFailed(false); }, () => setFailed(true));
  }, [open]);
  return (
    <Card as="details" variant="card" className="stack" onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary style={{ minHeight: 44, display: "flex", alignItems: "center" }}>
        <h2 className="grow">{L("קריאות איטיות", "Slow reads")}</h2>
      </summary>
      {failed && !data && <p className="small muted" role="status">{L("לא הצלחנו לקרוא את הקריאות האיטיות.", "Could not read the slow routes.")}</p>}
      {!data && !failed && <p className="small muted" role="status">{L("טוען…", "Loading…")}</p>}
      {data && data.length === 0 && <p className="small muted" role="status">{L("אין קריאות איטיות עדיין.", "No slow reads yet.")}</p>}
      {data && data.length > 0 && (
        <ul className="health-folders">
          {data.map((r) => (
            <li key={r.route} className="row small">
              <span className="grow" dir="ltr">{r.route}</span>
              <span dir="ltr">{L("×", "×")}{r.count} · {L("הכי איטי", "worst")} {r.maxMs} {L("מ״ש", "ms")}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

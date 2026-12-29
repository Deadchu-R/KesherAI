/**
 * Health › "Slow routes": the routes the local server answered slowly, how often, and the worst time.
 * Reads `GET /api/perf/slow-routes` (the counts from `perf-monitor.ts`, board task r-20261228-106).
 * Nothing slow: shows nothing at all. Hebrew and English, fits 390 px.
 */
import { useEffect, useState } from "react";
import { api } from "../api";
import { getLocale } from "../i18n";
import { parseSlowRoutes, formatSlowMs, type SlowRouteStat } from "../slow-routes";
import { Card } from "../ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

/** The slow-routes card: route, how often, worst time. Renders nothing when nothing is slow. */
export function SlowRoutes() {
  const [rows, setRows] = useState<SlowRouteStat[] | null>(null);
  useEffect(() => {
    let alive = true;
    void api<unknown>("/api/perf/slow-routes")
      .then((data) => {
        if (alive) setRows(parseSlowRoutes(data));
      })
      .catch(() => {
        if (alive) setRows([]);
      });
    return () => {
      alive = false;
    };
  }, []);
  if (!rows || rows.length === 0) return null;
  const he = getLocale() === "he";
  return (
    <Card as="section" variant="card" className="stack">
      <h2>{L("נתיבים איטיים", "Slow routes")}</h2>
      <p className="muted small">{L("נתיבים שהשרת המקומי ענה עליהם לאט מאז שהתחיל. רק דפוס הנתיב, בלי מזהים ובלי שאילתות.", "Routes the local server answered slowly since it started. Only the route pattern, no ids and no query strings.")}</p>
      <ul className="stack" style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {rows.map((r) => (
          <li key={r.route} className="stack" style={{ gap: "var(--sp-1)" }}>
            <bdi dir="ltr" style={{ overflowWrap: "anywhere" }}>{r.route}</bdi>
            <span className="muted small">
              {L("פעמים", "times")}: <bdi dir="ltr">{r.count}</bdi> · {L("הכי איטי", "worst")}: <bdi dir="ltr">{formatSlowMs(r.slowestMs, he)}</bdi>
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

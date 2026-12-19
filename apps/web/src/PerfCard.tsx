/**
 * "Performance: before vs after" (Settings › Computer and Health, so the phone shows it too): the saved baseline next to
 * the latest run, from GET /api/perf. Two buttons measure now: "Save as baseline" and "Measure now".
 */
import { useEffect, useState } from "react";
import { api } from "./api";
import { getLocale } from "./i18n";
import { CardHead, StatusRow } from "./ui/Rows";
import { ErrorRetry, LoadingRows } from "./ui/StateViews";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

interface PerfRow {
  key: string;
  label: { en: string; he: string };
  unit: string;
  baseline?: number;
  current?: number;
  deltaPct?: number;
  lowerIsBetter: boolean;
}
interface PerfView {
  baseline: { version: string } | null;
  current: { version: string } | null;
  rows: PerfRow[];
}

/** The collapsed card. */
export function PerfCard() {
  const [data, setData] = useState<PerfView | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = () => void api<PerfView>("/api/perf").then((r) => { setData(r); setFailed(false); }, () => setFailed(true));
  useEffect(load, []);
  const run = async (as: "baseline" | "current") => {
    setBusy(true);
    try {
      setData(await api<PerfView>("/api/perf/run", { method: "POST", body: { as } }));
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const num = (n?: number) => (n === undefined ? "–" : String(n));
  return (
    <details className="card has-head perf-card">
      <summary style={{ minHeight: 44, display: "flex", alignItems: "center" }}>
        <CardHead icon="layers" level={3} title={L("ביצועים: לפני ואחרי", "Performance: before vs after")} />
      </summary>
      {failed && !data && <ErrorRetry what={L("לא הצלחנו לקרוא את הביצועים.", "Could not read the performance numbers.")} onRetry={load} />}
      {!data && !failed && <LoadingRows what={L("את הביצועים", "the performance numbers")} />}
      {data && (
        <div className="stack">
          <p className="small muted" dir="auto">
            {L("בסיס", "Baseline")}: <bdi dir="ltr">{data.baseline?.version ?? "–"}</bdi> · {L("עכשיו", "Current")}: <bdi dir="ltr">{data.current?.version ?? "–"}</bdi>
          </p>
          <ul className="stack" style={{ listStyle: "none", margin: 0, padding: 0 }}>
            {data.rows.map((r) => (
              <li key={r.key}>
                <StatusRow
                  name={L(r.label.he, r.label.en)}
                  detail={<bdi dir="ltr">{num(r.baseline)} → {num(r.current)} {r.unit}</bdi>}
                  value={r.deltaPct === undefined ? "" : `${r.deltaPct > 0 ? "+" : ""}${r.deltaPct}%`}
                />
              </li>
            ))}
          </ul>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button type="button" disabled={busy} style={{ minHeight: 44 }} onClick={() => void run("baseline")}>{L("שמירה כבסיס", "Save as baseline")}</button>
            <button type="button" disabled={busy} style={{ minHeight: 44 }} onClick={() => void run("current")}>{busy ? L("מודדים…", "Measuring…") : L("מדידה עכשיו", "Measure now")}</button>
          </div>
          {failed && <p className="small" role="alert">{L("המדידה נכשלה.", "The measurement failed.")}</p>}
        </div>
      )}
    </details>
  );
}

/**
 * Why tasks fail (Roee, 29.11): the colored chip on a failed task ("Ours / Provider / Model" with its code and what to do)
 * and the "Why tasks fail" panel (last 7 / 30 days: counts by side and code, per executor, the top five codes with an
 * example task). The data is GET /api/task-inbox/failures; the chip reads the task's own `failure` (task-failure.ts).
 * Works at 390 px (the panel wraps) and in remote (only the same API).
 */
import { useEffect, useState } from "react";
import { EXECUTOR_NAMES, FAILURE_HINTS, FAILURE_SIDES, type FailureCode, type FailureSide, type FailureSummary, type TaskFailure } from "@kesher/shared";
import { api } from "./api";
import { codeName, SIDE_TEXT } from "./failure-words";
import { getLocale, he$ } from "./i18n";
import { Card } from "./ui/Look";
import { Button } from "./ui/Button";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

const hintOf = (c: FailureCode, f?: TaskFailure): string => (f?.hint ? L(f.hint.he ?? "", f.hint.en ?? "") : FAILURE_HINTS[c] ? L(FAILURE_HINTS[c].he, FAILURE_HINTS[c].en) : "");
/** A side's words; a side this page does not know (a newer PC through the relay) is shown as it came. */
const sideName = (side: string): string => (SIDE_TEXT[side as FailureSide] ? L(SIDE_TEXT[side as FailureSide].he, SIDE_TEXT[side as FailureSide].en) : side);

/**
 * The chip: side and code; a tap opens what to do (and the detail). `flat` is the same without the tap, for inside a
 * button (a run row opens the run, where the full chip is shown).
 */
export function FailureChip({ f, flat = false }: { f: TaskFailure; flat?: boolean }) {
  if (flat) {
    return (
      <span className={`fail-chip ${f.side}`} dir="auto">
        <b>{sideName(f.side)}</b> · {codeName(f.code)}
      </span>
    );
  }
  return (
    <details className={`fail-chip ${f.side}`}>
      <summary dir="auto">
        <b>{sideName(f.side)}</b> · {codeName(f.code)}
      </summary>
      <p className="small" dir="auto">
        {hintOf(f.code, f)}
        {f.detail && <span className="muted" dir="ltr"> ({f.detail})</span>}
      </p>
    </details>
  );
}

/** The "Why tasks fail" panel. */
export function WhyTasksFail() {
  const [days, setDays] = useState(7);
  const [sum, setSum] = useState<FailureSummary | null>(null);
  const [bad, setBad] = useState(false);
  useEffect(() => {
    let on = true;
    setBad(false);
    api<FailureSummary>(`/api/task-inbox/failures?days=${days}`).then((s) => on && setSum(s), () => on && setBad(true));
    return () => {
      on = false;
    };
  }, [days]);
  const name = (ex: string) => (EXECUTOR_NAMES as Record<string, string>)[ex] ?? ex;
  return (
    <Card as="section" variant="card" className="stack fail-panel" aria-label={L("למה נכשלו", "Why tasks fail")}>
      <div className="row wrap">
        <b className="grow">{L("למה נכשלו", "Why tasks fail")}</b>
        {[7, 30].map((d) => (
          <Button key={d} type="button" className={`pill${days === d ? " on" : ""}`} aria-pressed={days === d} onClick={() => setDays(d)}>
            {L(`${d} ימים`, `${d} days`)}
          </Button>
        ))}
      </div>
      {bad && <p className="small warn" role="alert">{L("אין חיבור למחשב.", "Cannot reach the PC.")}</p>}
      {!sum && !bad && <p className="muted small" role="status">…</p>}
      {sum && !sum.total && <p className="muted small">{L("אין כשלונות בתקופה הזו.", "No failures in this period.")}</p>}
      {sum && !!sum.total && (
        <>
          <div className="row wrap fail-sides">
            {FAILURE_SIDES.filter((s) => sum.bySide[s]).map((s) => (
              <span key={s} className={`fail-chip ${s} count`}>
                <b>{L(SIDE_TEXT[s].he, SIDE_TEXT[s].en)}</b> {sum.bySide[s]}
              </span>
            ))}
          </div>
          <ol className="small fail-top">
            {sum.top.map((c) => (
              <li key={c.code} dir="auto">
                <span className={`fail-dot ${c.side}`} aria-hidden /> <b>{codeName(c.code)}</b> · {c.count}
                <div className="muted">
                  <a href={`#/task-inbox/${encodeURIComponent(c.example.id)}`}>{c.example.title}</a> · {name(c.example.executor)}
                  {c.example.detail && <span dir="ltr"> · {c.example.detail}</span>}
                </div>
              </li>
            ))}
          </ol>
          <table className="small fail-exec">
            <tbody>
              {sum.byExecutor.map((e) => (
                <tr key={e.executor}>
                  <th scope="row">{name(e.executor)}</th>
                  <td>{e.total}</td>
                  <td className="muted" dir="auto">{FAILURE_SIDES.filter((s) => e.bySide[s]).map((s) => `${L(SIDE_TEXT[s].he, SIDE_TEXT[s].en)} ${e.bySide[s]}`).join(" · ")}</td>
                  <td dir="auto">{codeName(e.topCode)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </Card>
  );
}

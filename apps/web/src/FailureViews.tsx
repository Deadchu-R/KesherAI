/**
 * Why tasks fail (Roee, 29.11): the colored chip on a failed task ("Ours / Provider / Model" with its code and what to do)
 * and the "Why tasks fail" panel (last 7 / 30 days: counts by side and code, per executor, the top five codes with an
 * example task). The data is GET /api/task-inbox/failures; the chip reads the task's own `failure` (task-failure.ts).
 * Works at 390 px (the panel wraps) and in remote (only the same API).
 */
import { useEffect, useState } from "react";
import { EXECUTOR_NAMES, FAILURE_HINTS, FAILURE_SIDES, type FailureCode, type FailureSide, type FailureSummary, type TaskFailure } from "@kesher/shared";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** Each side's chip text and color class. */
export const SIDE_TEXT: Record<FailureSide, { he: string; en: string }> = {
  ours: { he: "אצלנו", en: "Ours" },
  provider: { he: "אצל הספק", en: "Provider" },
  model: { he: "המודל", en: "Model" },
  user: { he: "מצדך", en: "Yours" },
  unknown: { he: "לא ידוע", en: "Unknown" },
};

/** A short name for a code (its hint's first words are too long for a chip). */
const CODE_NAME: Record<FailureCode, { he: string; en: string }> = {
  "path-not-allowed": { he: "נתיב לא מותר", en: "path not allowed" },
  "privacy-scan": { he: "סריקת פרטיות", en: "privacy scan" },
  "needs-owner": { he: "ממתינה לך", en: "waits for you" },
  "guard-refused": { he: "נחסם בידי כלל", en: "blocked by a rule" },
  "stale-state": { he: "מצב ישן", en: "stale state" },
  "stopped-by-user": { he: "נעצר בידיך", en: "stopped by you" },
  "provider-error": { he: "שגיאת ספק", en: "provider error" },
  "rate-limit": { he: "הגבלת קצב", en: "rate limit" },
  quota: { he: "מכסה", en: "quota" },
  auth: { he: "התחברות", en: "auth" },
  timeout: { he: "חריגת זמן", en: "timeout" },
  network: { he: "רשת", en: "network" },
  stalled: { he: "תקוע", en: "stalled" },
  "step-budget": { he: "תקציב צעדים", en: "step budget" },
  "no-output": { he: "בלי תוצאה", en: "no output" },
  "tests-failed": { he: "בדיקות נכשלו", en: "tests failed" },
  "build-failed": { he: "בנייה נכשלה", en: "build failed" },
  unknown: { he: "לא זוהה", en: "unrecognised" },
};

/** A code's short name in the current language (also used by the Provider usage page). */
export const codeName = (c: FailureCode): string => (CODE_NAME[c] ? L(CODE_NAME[c].he, CODE_NAME[c].en) : c);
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
    <section className="card stack fail-panel" aria-label={L("למה נכשלו", "Why tasks fail")}>
      <div className="row wrap">
        <b className="grow">{L("למה נכשלו", "Why tasks fail")}</b>
        {[7, 30].map((d) => (
          <button key={d} type="button" className={`pill${days === d ? " on" : ""}`} aria-pressed={days === d} onClick={() => setDays(d)}>
            {L(`${d} ימים`, `${d} days`)}
          </button>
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
    </section>
  );
}

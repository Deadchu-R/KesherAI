/**
 * Security review: the "7-Question Gate" card. Shows each finding's read-only verdict (CONFIRMED / FAILED / PLAUSIBLE)
 * and its seven yes/no answers. Props-driven and read-only (logic: @kesher/shared finding-verify); not yet a chat
 * surface. Works from the phone: one column, text wraps at 390 px, buttons are 44 px.
 */
import { getLocale, he$ } from "./i18n";
import { GATE_QUESTIONS, type GateAnswer, type GateQuestion, type GateSummary } from "@kesher/shared";
import { Button } from "./ui/Button.js";
import { Card } from "./ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** What the card shows: loading, a failure (with an optional retry), or the finished list. */
export interface FindingGateCardProps {
  state: "loading" | "error" | "done";
  summaries?: readonly GateSummary[];
  onRetry?: () => void;
}

const QUESTION: Record<GateQuestion, () => string> = {
  "attacker-reachable": () => L("אפשר להגיע אליו מבחוץ?", "Reachable by an attacker?"),
  "needs-auth": () => L("דורש הזדהות?", "Needs auth?"),
  "real-data-exposed": () => L("נחשף מידע אמיתי?", "Real data exposed?"),
  "remote-exploitable": () => L("אפשר לנצל מרחוק (לא רק מקומית)?", "Exploitable remotely (not only on loopback)?"),
  "reproduced-read-only": () => L("שוחזר בבדיקה לקריאה בלבד?", "Reproduced read-only?"),
  "already-mitigated": () => L("כבר מטופל?", "Already mitigated?"),
  "in-scope": () => L("בתוך ההיקף?", "In scope?"),
};
const ANSWER: Record<GateAnswer, () => string> = { yes: () => L("כן", "Yes"), no: () => L("לא", "No"), unknown: () => L("לא ידוע", "Unknown") };
const VERDICT = { CONFIRMED: () => L("אושר", "CONFIRMED"), FAILED: () => L("נכשל", "FAILED"), PLAUSIBLE: () => L("סביר", "PLAUSIBLE") };
const ACTION = { "fix-now": () => L("לתקן עכשיו", "Fix now"), review: () => L("לבדיקה", "Review"), drop: () => L("להפיל", "Drop") };

/** The gate card. */
export function FindingGateCard({ state, summaries = [], onRetry }: FindingGateCardProps) {
  const title = L("בדיקת ממצאי אבטחה", "Security finding gate");
  return (
    <Card as="section" variant="card" className="stack finding-gate" aria-label={title} aria-busy={state === "loading"}>
      <h3>{title}</h3>
      {state === "loading" && <p className="small muted" role="status">{L("בודק ממצאים…", "Checking findings…")}</p>}
      {state === "error" && (
        <div role="alert" className="stack">
          <p className="small warn" dir="auto">{L("לא הצלחנו לבדוק את הממצאים.", "Could not check the findings.")}</p>
          {onRetry && <Button type="button" onClick={onRetry}>{L("נסה שוב", "Try again")}</Button>}
        </div>
      )}
      {state === "done" && summaries.length === 0 && <p className="small muted" dir="auto">{L("אין ממצאים לבדיקה.", "No findings to check.")}</p>}
      {state === "done" && summaries.map((s) => (
        <article key={s.id} className="finding-gate-item stack">
          <div className="row">
            <strong dir="auto" style={{ minWidth: 0, overflowWrap: "anywhere" }}>{s.title}</strong>
            <span className="pill small" data-verdict={s.verdict}>{VERDICT[s.verdict]()}</span>
            <span className="pill small" data-action={s.action}>{ACTION[s.action]()}</span>
          </div>
          <ul className="finding-gate-qs">
            {GATE_QUESTIONS.map((q) => (
              <li key={q} className="small" dir="auto">
                <span>{QUESTION[q]()}</span> <b data-answer={s.answers[q]}>{ANSWER[s.answers[q]]()}</b>
              </li>
            ))}
          </ul>
        </article>
      ))}
    </Card>
  );
}

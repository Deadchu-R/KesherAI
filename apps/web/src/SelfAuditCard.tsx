import { useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** One finding from GET /api/self-audit (core self-audit.ts). */
interface Finding {
  id: string;
  title: string;
  severity: "low" | "medium" | "high";
  detail: string;
  steps: string[];
  verdict: "CONFIRMED" | "FAILED";
  gate: boolean[];
}
interface AuditReply {
  findings: Finding[];
  summary: { confirmed: number; failed: number; passed: number };
  questions: string[];
}

/**
 * "Self-audit" on the Health page: a read-only check of this server; each finding was run twice and is CONFIRMED or
 * FAILED (did not come back), with reproduction steps and a 7-question gate summary.
 */
export function SelfAuditCard() {
  const [data, setData] = useState<AuditReply | undefined>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const run = () => {
    setBusy(true);
    setFailed(false);
    api<AuditReply>("/api/self-audit")
      .then(setData, () => setFailed(true))
      .finally(() => setBusy(false));
  };

  return (
    <section className="card stack self-audit">
      <div className="row" style={{ flexWrap: "wrap" }}>
        <h2 className="grow" style={{ minWidth: 0, overflowWrap: "anywhere" }}>{L("בדיקה עצמית", "Self-audit")}</h2>
        <button type="button" disabled={busy} onClick={run}>{busy ? L("בודק…", "Checking…") : data ? L("בדוק שוב", "Check again") : L("הפעל בדיקה", "Run audit")}</button>
      </div>
      {failed && <p className="error small" role="status">{L("הבדיקה לא הצליחה.", "The audit could not run.")}</p>}
      {data && (
        <>
          <p className="small self-audit-summary" role="status">
            {L(
              `${data.summary.confirmed} אומתו · ${data.summary.failed} לא חזרו · ${data.summary.passed} עברו את שבע השאלות`,
              `${data.summary.confirmed} confirmed · ${data.summary.failed} not reproduced · ${data.summary.passed} passed the 7-question gate`,
            )}
          </p>
          {data.findings.length === 0 && <p className="muted small">{L("לא נמצאו ממצאים.", "No findings.")}</p>}
          <ul className="self-audit-list">
            {data.findings.map((f) => (
              <li key={f.id} className="self-audit-item small">
                <div className="row" style={{ flexWrap: "wrap" }}>
                  <span className={`pill ${f.verdict === "CONFIRMED" ? "bad" : ""}`}>{f.verdict}</span>
                  <b className="grow" style={{ minWidth: 0, overflowWrap: "anywhere" }}>{f.title}</b>
                </div>
                <p className="muted" dir="ltr">{f.detail}</p>
                <ol className="self-audit-steps" dir="ltr">
                  {f.steps.map((s) => <li key={s}>{s}</li>)}
                </ol>
                <p className="muted">{L("שבע השאלות", "7-question gate")}: {f.gate.filter(Boolean).length}/7</p>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

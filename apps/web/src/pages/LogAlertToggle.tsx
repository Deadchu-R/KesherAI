import { useEffect, useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * Logs page: "Tell my phone about new errors" (Logs l-02, opt-in, off by default). While on, the PC checks KesherAI's
 * own log every 10 minutes and sends one phone note when an error pattern shows up that it never showed before
 * (core log-alerts.ts; `GET/PUT /api/logs/alert`). Works the same on the PC and from the paired phone.
 */
export function LogAlertToggle() {
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void api<{ on: boolean }>("/api/logs/alert").then((r) => setOn(r.on), () => setOn(null));
  }, []);
  if (on === null) return null;

  const change = (next: boolean) => {
    setBusy(true);
    void api<{ on: boolean }>("/api/logs/alert", { method: "PUT", body: { on: next } })
      .then((r) => setOn(r.on), (e: Error) => toast(e.message))
      .finally(() => setBusy(false));
  };

  return (
    <label className="row small logs-alert" dir="auto">
      <input type="checkbox" checked={on} disabled={busy} onChange={(e) => change(e.target.checked)} />
      <span className="grow">
        {L("הודע לטלפון על שגיאה חדשה ביומן של KesherAI", "Tell my phone about a new error in KesherAI's log")}
        <span className="muted"> · {L("בדיקה כל 10 דקות, פעם אחת לכל שגיאה; שגיאות שסימנת 'ידוע' או 'התעלם' לא נשלחות", "checked every 10 minutes, once per error; errors you marked known or ignored are not sent")}</span>
      </span>
    </label>
  );
}

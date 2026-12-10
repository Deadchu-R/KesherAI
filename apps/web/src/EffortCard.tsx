/**
 * Models → Chat: "Calibrated effort" (agent/effort.ts). When on, a chat step of a local reasoning model first runs at low
 * thinking effort; plain code checks the answer, and only a failed one runs again at high effort. Off by default.
 * Works from the phone too: it only reads and writes GET/PUT /api/chat/effort.
 */
import { useEffect, useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { toast } from "./library";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** What GET /api/chat/effort answers. */
interface EffortView { on: boolean }

/** The "Calibrated effort" card. */
export function EffortCard() {
  const [v, setV] = useState<EffortView | null>(null);
  useEffect(() => {
    void api<EffortView>("/api/chat/effort").then(setV, () => undefined);
  }, []);
  if (!v) return null;
  const put = (on: boolean) => void api<EffortView>("/api/chat/effort", { method: "PUT", body: { on } }).then(setV, (e: Error) => toast(e.message));
  return (
    <section className="card stack" aria-label={L("מאמץ מכויל", "Calibrated effort")}>
      <label className="row check-row"><input type="checkbox" checked={v.on} onChange={(e) => put(e.target.checked)} /><span className="grow"><strong>{L("מאמץ חשיבה מכויל", "Calibrated thinking effort")}</strong></span></label>
      <p className="muted small">{L("כל צעד מתחיל בחשיבה קלה ונבדק בקוד פשוט. רק תשובה שנכשלה רצה שוב בחשיבה גבוהה. חל על מודלים מקומיים שחושבים, ולא על צ'אט שבחרת בו רמת חשיבה בעצמך.", "Each step starts with light thinking and is checked by plain code. Only a failed answer runs again with high thinking. It applies to local models that think, and not to a chat where you chose a thinking level yourself.")}</p>
    </section>
  );
}

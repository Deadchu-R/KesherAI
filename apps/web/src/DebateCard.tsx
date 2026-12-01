/**
 * Models → Chat: "Team check" (debate / critic mode, stage 1). When on, every chat answer goes through a planner and a
 * critic before it is shown, within a token budget; slower but more careful. Off by default. Works from the phone too:
 * it only reads and writes GET/PUT /api/chat/debate. The helper model is the chat's own ("main"); a different model
 * can be set through the same API (a separate model catches more).
 */
import { useEffect, useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { toast } from "./library";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** What GET /api/chat/debate answers. */
interface DebateView { on: boolean; model: string; tokenBudget: number; maxRevisions: number }

/** Token budgets offered (what the planner, critic and revisions may write per answer together). */
const BUDGETS = [800, 1500, 3000];

/** The "Team check" card. */
export function DebateCard() {
  const [v, setV] = useState<DebateView | null>(null);
  useEffect(() => {
    void api<DebateView>("/api/chat/debate").then(setV, () => undefined);
  }, []);
  if (!v) return null;
  const put = (body: Partial<DebateView>) => void api<DebateView>("/api/chat/debate", { method: "PUT", body }).then(setV, (e: Error) => toast(e.message));
  return (
    <section className="card stack" aria-label={L("בדיקת צוות", "Team check")}>
      <label className="row check-row"><input type="checkbox" checked={v.on} onChange={(e) => put({ on: e.target.checked })} /><span className="grow"><strong>{L("בדיקת צוות לתשובות", "Team check for answers")}</strong></span></label>
      <p className="muted small">{L("מתכנן כותב תוכנית קצרה, המודל עונה, ומבקר בודק ומבקש תיקון אחד לכל היותר. התשובה מופיעה רק אחרי הבדיקה, לכן היא איטית יותר. תשובות שקוראות לכלים לא נבדקות.", "A planner writes a short plan, the model answers, and a critic checks it and asks for at most one fix. The answer appears only after the check, so it is slower. Answers that call tools are not checked.")}</p>
      {v.on && (
        <div className="stack">
          <span className="small">{L("תקציב טוקנים לעוזרים בכל תשובה", "Helper token budget per answer")}</span>
          <div className="seg-pills" role="radiogroup" aria-label={L("תקציב טוקנים", "Token budget")}>
            {BUDGETS.map((n) => (
              <button key={n} type="button" role="radio" aria-checked={v.tokenBudget === n} className={v.tokenBudget === n ? "on" : ""} onClick={() => put({ tokenBudget: n })}>{n}</button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

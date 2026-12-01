/**
 * Models → Chat: "Best model for each job on this computer". Shows, per task (chat, code, vision, Hebrew, quick
 * helper), the top picks that fit entirely in this computer's video memory, each with its quantisation, the context it
 * was sized for, memory need and an estimated speed; a pick that would spill into RAM is marked. Read-only: nothing is
 * downloaded or loaded from here. Logic: @kesher/shared model-recommend; data: GET /api/models/picks. Works from the
 * phone too (remote), one column at 390 px.
 */
import { useEffect, useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import type { PickTask } from "@kesher/shared";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** What GET /api/models/picks answers. */
interface PicksView {
  vramGb: number;
  ramGb: number;
  tasks: Array<{ task: PickTask; rows: Array<{ id: string; name: string; quant: string; score: number; fitsVram: boolean; contextTokens: number; needGb: number; tokensPerSecond: number }> }>;
}

/** Each task's name on the card. */
const TASK_NAME: Record<PickTask, () => string> = {
  chat: () => L("שיחה וחשיבה", "Chat and reasoning"),
  code: () => L("קוד וסוכנים", "Code and agents"),
  vision: () => L("ראייה ודפדפן", "Vision and browser"),
  hebrew: () => L("עברית", "Hebrew"),
  router: () => L("עוזר מהיר ברקע", "Quick background helper"),
};

/** The "Best model for each job" card. */
export function TaskPicksCard() {
  const [v, setV] = useState<PicksView | null>(null);
  useEffect(() => {
    void api<PicksView>("/api/models/picks").then(setV, () => undefined);
  }, []);
  if (!v) return null;
  return (
    <section className="card stack task-picks" aria-label={L("המודל הטוב לכל משימה", "Best model for each job")}>
      <h2>{L("המודל הטוב לכל משימה במחשב הזה", "The best model for each job on this computer")}</h2>
      <p className="small muted">{v.vramGb > 0 ? L(`כרטיס מסך ${v.vramGb} GB, זיכרון ${v.ramGb} GB. ההמלצות נכנסות כולן בזיכרון הכרטיס, כדי שלא יאטו.`, `Graphics card ${v.vramGb} GB, memory ${v.ramGb} GB. Picks fit entirely in the card's memory so they do not slow down.`) : L("אין כרטיס מסך: ההמלצות רצות על המעבד ויהיו איטיות.", "No graphics card: picks run on the processor and will be slow.")}</p>
      {v.tasks.map((t) => (
        <div key={t.task} className="stack">
          <strong>{TASK_NAME[t.task]()}</strong>
          {!t.rows.length && <span className="small muted">{L("אין מודל מתאים במחשב הזה.", "No model suits this computer.")}</span>}
          <ol className="task-picks-list">
            {t.rows.map((r, i) => (
              <li key={r.id} className="row">
                <span className="grow" dir="ltr">{r.name} <span className="muted small">{r.quant}</span></span>
                <span className="small muted" dir="ltr">{`${Math.round(r.contextTokens / 1024)}K · ${r.needGb} GB · ~${r.tokensPerSecond} tok/s`}</span>
                {r.fitsVram ? (i === 0 && <span className="pill small">{L("מומלץ", "Best")}</span>) : <span className="pill small warn" title={L("לא נכנס כולו בכרטיס המסך ויהיה איטי", "Does not fit in the graphics card and will be slow")}>{L("איטי", "Slow")}</span>}
              </li>
            ))}
          </ol>
        </div>
      ))}
    </section>
  );
}

/**
 * Models → Chat: "Best model for each job on this computer". Shows, per task (chat, code, vision, Hebrew, quick
 * helper), the top picks that fit entirely in this computer's video memory, each with its quantisation, the context it
 * was sized for, memory need and an estimated speed; a pick that would spill into RAM is marked. Nothing is
 * downloaded or loaded unless the user taps "Use it" on a pick (it downloads the file, with its size on the button, then
 * loads it with the shown context; POST /api/models/picks/apply). Logic: @kesher/shared model-recommend; data: GET /api/models/picks. Works from the
 * phone too (remote), one column at 390 px.
 */
import { useEffect, useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import type { PickTask } from "@kesher/shared";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** What GET /api/models/picks answers. */
interface PicksView {
  vramGb: number;
  ramGb: number;
  tasks: Array<{ task: PickTask; rows: Array<{ id: string; name: string; quant: string; score: number; fitsVram: boolean; contextTokens: number; needGb: number; tokensPerSecond: number; canApply?: boolean; downloadGb?: number }> }>;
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
  /** The pick being set up ("task:id") and the note after a tap. */
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  /** "Use it": the PC downloads the file if needed and loads it; progress shows in the downloads circle. */
  const apply = async (task: PickTask, id: string) => {
    setBusy(`${task}:${id}`);
    setNote(null);
    try {
      await api("/api/models/picks/apply", { method: "POST", body: { id, task } });
      setNote(L("ההורדה והטעינה התחילו. אפשר לעקוב בעיגול ההורדות.", "Download and loading started. Follow it in the downloads circle."));
      setBusy(null);
    } catch (e) {
      setNote(e instanceof Error ? e.message : L("לא הצלחנו להתחיל.", "Could not start."));
      setBusy(null);
    }
  };
  useEffect(() => {
    void api<PicksView>("/api/models/picks").then(setV, () => undefined);
  }, []);
  if (!v) return null;
  return (
    <Card as="section" variant="card" className="stack task-picks" aria-label={L("המודל הטוב לכל משימה", "Best model for each job")}>
      <h2>{L("המודל הטוב לכל משימה במחשב הזה", "The best model for each job on this computer")}</h2>
      <p className="small muted">{v.vramGb > 0 ? L(`כרטיס מסך ${v.vramGb} GB, זיכרון ${v.ramGb} GB. ההמלצות נכנסות כולן בזיכרון הכרטיס, כדי שלא יאטו.`, `Graphics card ${v.vramGb} GB, memory ${v.ramGb} GB. Picks fit entirely in the card's memory so they do not slow down.`) : L("אין כרטיס מסך: ההמלצות רצות על המעבד ויהיו איטיות.", "No graphics card: picks run on the processor and will be slow.")}</p>
      {note && <p className="small" role="status" dir="auto">{note}</p>}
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
                {r.canApply && <Button className="small" disabled={busy !== null} onClick={() => void apply(t.task, r.id)}>{L("השתמש בו", "Use it")}{r.downloadGb ? ` · ${r.downloadGb} GB` : ""}</Button>}
              </li>
            ))}
          </ol>
        </div>
      ))}
    </Card>
  );
}

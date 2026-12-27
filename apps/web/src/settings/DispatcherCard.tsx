/**
 * Settings › Task inbox › Dispatcher (WORK_LIST D5/D6; board DispatcherSettings in tools/design/scenarios/dispatcher.json):
 * on/off, how often it tries agents with few runs (exploration), "pause while a game runs", and the decision log
 * (the newest 20 rows of GET /api/task-inbox/dispatch/log), and D3's small model on the processor (a GGUF file name
 * in the models folder; empty = off, the plain scorer decides) with its threads. Works from the phone too.
 */
import { useEffect, useState } from "react";
import { DISPATCH_MODEL_PATTERN, dispatchConfigOf, type DispatchLogRow, type InboxState } from "@kesher/shared";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { logLine } from "../dispatch-view";
import { LoadingRows } from "../ui/StateViews";
import { Button } from "../ui/Button.js";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** How many log rows the card shows. */
const LOG_ROWS = 20;

const hhmm = (ms: number) => new Date(ms).toLocaleTimeString(getLocale() === "he" ? "he-IL" : "en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });

/**
 * The dispatcher's card.
 *
 * @param props.s - The inbox state.
 * @param props.put - Saves a settings change (PUT /api/task-inbox/settings).
 */
export function DispatcherCard({ s, put }: { s: InboxState; put: (body: Record<string, unknown>) => void }) {
  const dc = dispatchConfigOf(s.settings.dispatch);
  const [explore, setExplore] = useState(dc.exploration);
  const [log, setLog] = useState<DispatchLogRow[] | null>(null);
  const he = getLocale() === "he";
  const [model, setModel] = useState(dc.model ?? "");
  const modelOk = model.trim() === "" || DISPATCH_MODEL_PATTERN.test(model.trim());
  useEffect(() => {
    setExplore(dc.exploration);
  }, [dc.exploration]);
  useEffect(() => {
    setModel(dc.model ?? "");
  }, [dc.model]);
  useEffect(() => {
    void api<{ rows: DispatchLogRow[] }>(`/api/task-inbox/dispatch/log?limit=${LOG_ROWS}`).then((x) => setLog(x.rows), () => setLog([]));
  }, []);
  const saveExplore = () => {
    if (explore !== dc.exploration) put({ dispatch: { exploration: explore } });
  };
  return (
    <div className="stack tinbox-dispatcher">
      <div className="row">
        <h3 className="grow">🧭 {L("מתזמן המשימות", "Task dispatcher")}</h3>
        <label className="row small"><input type="checkbox" role="switch" checked={dc.on} onChange={(e) => put({ dispatch: { on: e.target.checked } })} /> {L("פעיל", "On")}</label>
      </div>
      <p className="small muted">{L("מסדר את התור ובוחר סוכן לכל משימה \"אוטו\". תמיד אפשר לבחור ידנית ב\"מי עושה\".", "Orders the queue and picks an agent for each \"auto\" task. You can always pick by hand in \"Who does it\".")}</p>
      <label className="stack small">
        <span className="row"><b className="grow">{L("לנסות סוכנים חדשים לפעמים", "Try new agents sometimes")}</b><b dir="ltr">{explore.toFixed(2)}</b></span>
        <span className="muted">{L("0 = תמיד הטוב ביותר, 1 = הרבה ניסויים", "0 = always the best, 1 = many tries")}</span>
        <input type="range" min={0} max={1} step={0.05} value={explore} disabled={!dc.on} aria-valuetext={explore.toFixed(2)}
          onChange={(e) => setExplore(Number(e.target.value))} onPointerUp={saveExplore} onKeyUp={saveExplore} onBlur={saveExplore} />
      </label>
      <div className="row wrap small">
        <span className="grow"><b>{L("מודל על המעבד", "Model on the CPU")}</b><br /><span className="muted">{L("רץ על המעבד בלבד, בלי כרטיס המסך", "Runs on the CPU only, without the graphics card")}</span></span>
        <span className="row">
          <input dir="ltr" value={model} disabled={!dc.on} placeholder={L("ריק = כבוי", "empty = off")} aria-label={L("קובץ GGUF מתיקיית המודלים", "GGUF file from the models folder")} aria-invalid={!modelOk} onChange={(e) => setModel(e.target.value)} />
          <Button type="button" disabled={!dc.on || !modelOk || model.trim() === (dc.model ?? "")} onClick={() => put({ dispatch: { model: model.trim() } })}>{L("שמור", "Save")}</Button>
        </span>
        {!modelOk && <span className="small warn" role="alert" style={{ flexBasis: "100%" }}>{L("שם קובץ בלבד מתיקיית המודלים (בלי תיקיות).", "A file name from the models folder only (no folders).")}</span>}
        <span className="small muted" style={{ flexBasis: "100%" }}>{L("בלי מודל: הציון לבדו מחליט. עם מודל: הוא ממיין משימות, מכריע בין ציונים קרובים וכותב את הסיבה; אף פעם לא עוקף כלל קשיח.", "Without a model the score alone decides. With one, it classifies tasks, breaks near-ties and writes the reason; it never overrides a hard rule.")}</span>
      </div>
      <div className="row wrap small">
        <span className="grow"><b>{L("ליבות (threads)", "Threads")}</b></span>
        <select value={dc.threads} disabled={!dc.on || !dc.model} aria-label={L("ליבות", "Threads")} onChange={(e) => put({ dispatch: { threads: Number(e.target.value) } })}>
          {[...new Set([1, 2, 4, 6, 8, 12, 16, dc.threads])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </div>
      <label className="row wrap small">
        <span className="grow"><b>{L("להשהות בזמן משחק", "Pause while a game runs")}</b><br /><span className="muted">{L("נעצר כשמשחק פתוח וממשיך כשהוא נסגר", "Stops while a game is open and goes on when it closes")}</span></span>
        <input type="checkbox" role="switch" checked={s.settings.notWhileGame} onChange={(e) => put({ notWhileGame: e.target.checked })} />
      </label>

      <h3>{L("יומן ההחלטות", "Decision log")}</h3>
      {log === null && <LoadingRows what={L("את היומן", "the log")} />}
      {log && !log.length && <p className="small muted">{L("עוד אין החלטות.", "No decisions yet.")}</p>}
      {log && !!log.length && (
        <ul className="stack tinbox-dlog" aria-label={L("יומן ההחלטות", "Decision log")}>
          {log.map((r) => {
            const x = logLine(r, he);
            return (
              <li key={`${r.at}-${r.id}-${r.what}`} className="row">
                <span className="mono small muted" dir="ltr">{hhmm(r.at)}</span>
                <span className="grow stack">
                  <span><span dir="ltr" className="mono small">{r.id}</span> {x.what} <span className="tinbox-ex"><bdi>{x.name}</bdi></span></span>
                  <span className="small muted" dir={x.ltr ? "ltr" : "auto"}>{x.reason}</span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

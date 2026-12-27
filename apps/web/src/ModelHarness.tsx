/**
 * Models: "Test this model" next to a downloaded chat model. Starts the model test on this computer (speed at three
 * context sizes, 20 tool-call checks, Hebrew, video-memory spill; 1-2 minutes) and shows its result in a dialog.
 * Everything runs on the computer through POST/GET /api/models/harness, so it works from the phone too (the page only
 * asks for the state every few seconds and never waits on one long request). No chat message is involved.
 */
import { useEffect, useState } from "react";
import { api } from "./api";
import { startVisiblePoll } from "./visible-poll";
import { getLocale, he$ } from "./i18n";
import { toast } from "./library";
import { harnessRows, type HarnessResultView } from "./harness-view";
import { Button } from "./ui/Button";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The server's state for one model file. */
type State = { state: "idle" } | { state: "running"; since: number } | { state: "done"; at: number; result: HarnessResultView } | { state: "error"; at: number; error: string };

/**
 * The button and its dialog.
 *
 * @param p.path - The model file.
 * @param p.name - Its name, for the dialog's title.
 */
export function HarnessButton({ path, name }: { path: string; name: string }) {
  const [open, setOpen] = useState(false);
  const [st, setSt] = useState<State>({ state: "idle" });
  // While the dialog is open and a test runs, ask for its state every 3 s.
  useEffect(() => {
    if (!open) return;
    let stopped = false;
    const tick = () => void api<State>(`/api/models/harness?path=${encodeURIComponent(path)}`).then((s) => !stopped && setSt(s), () => undefined);
    tick();
    const stopPoll = startVisiblePoll(tick, 3000);
    return () => { stopped = true; stopPoll(); };
  }, [open, path]);
  const start = () => {
    setSt({ state: "running", since: Date.now() });
    void api<State>("/api/models/harness", { method: "POST", body: { modelPath: path } }).then(setSt, (e: Error) => (toast(e.message), setSt({ state: "idle" })));
  };
  const short = name.replace(/\.gguf$/i, "");
  return (
    <>
      <Button type="button" className="harness-open" onClick={() => setOpen(true)} title={L("בדיקת המודל הזה במחשב: מהירות, קריאות כלים, עברית וזיכרון הכרטיס", "Test this model on this computer: speed, tool calls, Hebrew and video memory")}>{L("בדוק מודל", "Test model")}</Button>
      {open && (
        <div className="dialog-backdrop" role="presentation" onClick={() => setOpen(false)}>
          <div className="dialog card stack harness-dialog" role="dialog" aria-modal="true" aria-label={L(`בדיקת מודל: ${short}`, `Model test: ${short}`)} onClick={(e) => e.stopPropagation()}>
            <strong dir="auto" className="harness-title">{L("בדיקת מודל: ", "Model test: ")}<span dir="ltr">{short}</span></strong>
            {st.state === "idle" && <p className="muted small">{L("הבדיקה טוענת את המודל אם צריך ורצה כדקה-שתיים: מהירות בשלושה גדלי הקשר, 20 קריאות כלים, עברית ובדיקה שהמודל לא גולש מזיכרון הכרטיס. אפשר להמשיך להשתמש באפליקציה בינתיים.", "The test loads the model if needed and runs for a minute or two: speed at three context sizes, 20 tool calls, Hebrew and a check that the model does not spill out of video memory. You can keep using the app meanwhile.")}</p>}
            {st.state === "running" && <p className="muted" role="status">{L("הבדיקה רצה… (דקה-שתיים)", "Testing… (a minute or two)")}</p>}
            {st.state === "error" && <p className="error small harness-wrap" role="alert">{st.error}</p>}
            {st.state === "done" && (
              <div className="list">
                {harnessRows(st.result).map((r) => (
                  <div key={r.key} className="row harness-row">
                    <span className="grow">{L(r.he, r.en)}</span>
                    <span className={`pill ${r.tone}`} dir="ltr">{r.value}</span>
                  </div>
                ))}
                <p className="muted small">{L("מהירות: קריאת הנחיה / כתיבה, ואז זמן עד המילה הראשונה.", "Speed: reading the prompt / writing, then time to the first word.")}</p>
              </div>
            )}
            <div className="row">
              <span className="grow" />
              <Button type="button" onClick={() => setOpen(false)}>{L("סגור", "Close")}</Button>
              <Button variant="primary" type="button" disabled={st.state === "running"} onClick={start}>{st.state === "done" || st.state === "error" ? L("בדוק שוב", "Test again") : L("התחל בדיקה", "Start test")}</Button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

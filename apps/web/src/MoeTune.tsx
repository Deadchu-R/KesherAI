import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import { startVisiblePoll } from "./visible-poll";
import { getLocale } from "./i18n";
import { toast } from "./library";
import { moeTuneLine, type MoeTuningView } from "./moe-tune-text";
import { Button } from "./ui/Button";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

/** The sweep as the server reports it (routes/moe-tune.ts). */
interface RunView { model: string; status: "running" | "done" | "failed" | "stopped"; step: number; steps: number; gameStopped?: boolean; error?: string }
interface TuneState { saved: Record<string, MoeTuningView>; build: string; run: RunView | null }

/** Reads the saved tunings and the running sweep; with `poll`, again every 3 seconds. */
function useMoeTune(poll: boolean): [TuneState | null, () => void] {
  const [state, setState] = useState<TuneState | null>(null);
  const load = useCallback(() => void api<TuneState>("/api/models/moe-tune", poll ? { cache: "no-store" } : {}).then(setState, () => undefined), [poll]);
  useEffect(() => {
    load();
    if (!poll) return;
    return startVisiblePoll(load, 3000);
  }, [load, poll]);
  return [state, load];
}

/** The server's refusal in the page's language (a game running gets the plain Hebrew sentence). */
function refusal(message: string): string {
  return /game is running/i.test(message) ? L("משחק פועל: הכוונון מופסק עד כמה דקות אחרי שהוא נסגר. המודלים בענן ממשיכים לעבוד.", message) : message;
}

/**
 * The result line on a model card: what "Tune for this PC" saved for this file. Nothing when it was never tuned.
 *
 * @param p.name - The model file's name.
 */
export function MoeTuneLine({ name }: { name: string }) {
  const [state] = useMoeTune(false);
  const t = state?.saved[name];
  if (!t) return null;
  return <span className="muted small moe-tune-line" dir="auto" data-testid="moe-tune-line">{moeTuneLine(t, state.build, getLocale() === "he")}</span>;
}

/**
 * "Tune for this PC" in Models > gear: plans the expert split from the model's header (nothing loads), saves it to the
 * model's settings, and with the checkbox also measures a few values (llama-bench, a few minutes, the chat model
 * unloaded meanwhile). It starts only on a click and is refused while a game runs. Works the same from the phone.
 *
 * @param p.path - The model file.
 * @param p.name - Its file name.
 * @param p.onTuned - Called when new settings were saved, so the form above shows them.
 */
export function TuneForThisPc({ path, name, onTuned }: { path: string; name: string; onTuned: () => void }) {
  const [sweep, setSweep] = useState(false);
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState("");
  const [state, load] = useMoeTune(true);
  const run = state?.run && state.run.model === name ? state.run : null;
  const running = run?.status === "running";
  const prev = useRef<RunView["status"] | undefined>(undefined);
  // When a sweep ends, the saved value changed: refresh the form once.
  useEffect(() => {
    if (prev.current === "running" && run && run.status !== "running") onTuned();
    prev.current = run?.status;
  }, [run, prev, onTuned]);
  const tune = async () => {
    setBusy(true);
    setInfo("");
    try {
      const r = await api<{ plan: { reason: { he: string; en: string } } }>("/api/models/moe-tune", { method: "POST", body: { modelPath: path, sweep } });
      setInfo(L(r.plan.reason.he, r.plan.reason.en));
      toast(sweep ? L("נשמר. מודד כמה ערכים, זה לוקח כמה דקות.", "Saved. Measuring a few values; this takes a few minutes.") : L("נשמר למודל הזה.", "Saved for this model."));
      onTuned();
      load();
    } catch (e) {
      setInfo(refusal((e as Error).message));
    } finally {
      setBusy(false);
    }
  };
  const stop = () => void api("/api/models/moe-bench/stop", { method: "POST", body: {} }).then(load, () => undefined);
  const saved = state?.saved[name];
  return (
    <div className="stack" data-testid="moe-tune">
      <div className="row wrap">
        <Button type="button" disabled={busy || running} onClick={() => void tune()}>{running ? L(`מודד… ${run!.step}/${run!.steps}`, `Measuring… ${run!.step}/${run!.steps}`) : L("כוונון למחשב הזה", "Tune for this PC")}</Button>
        {running && <Button type="button" className="ghost" onClick={stop}>{L("עצירה", "Stop")}</Button>}
        <label className="row small">
          <input type="checkbox" checked={sweep} disabled={busy || running} onChange={(e) => setSweep(e.target.checked)} />
          <span>{L("למדוד גם (כמה דקות)", "Also measure (a few minutes)")}</span>
        </label>
      </div>
      <span className="muted small" dir="auto">{L("לדגמי MoE בלבד: קורא את כותרת הקובץ, בוחר כמה שכבות מומחים יישארו על המעבד ושומר בהגדרות. לא טוען מודל ולא רץ בזמן משחק.", "For MoE models only: reads the file header, picks how many expert layers stay on the processor and saves it in the settings. It loads no model and never runs while a game runs.")}</span>
      {info && <span className="small" role="status" dir="auto">{info}</span>}
      {run?.status === "failed" && <span className="error small" dir="auto">{refusal(run.error ?? "")}</span>}
      {run?.gameStopped && <span className="small" role="status" dir="auto">{L("משחק התחיל: המדידה נעצרה עם מה שנמדד עד כה.", "A game started: the measuring stopped with what was measured so far.")}</span>}
      {saved && <span className="muted small" dir="auto" data-testid="moe-tune-line">{moeTuneLine(saved, state!.build, getLocale() === "he")}</span>}
    </div>
  );
}

/**
 * Settings → Computer and graphics card: "Set up by itself". Two switches for the quiet set-up of the local engine:
 * install the engine build that fits this computer's card, and download the starter chat model (only up to a size the
 * user chose; "ask first" until then). Says in one line what will happen now. Data and logic: GET/PUT
 * /api/engines/auto-setup (view model `autoSetupView` in @kesher/shared). Nothing here loads a model, and a running game
 * holds the download back. Works from the phone (remote): one column, every line wraps at 390 px.
 */
import { useEffect, useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { kesherdLineText, type KesherdView } from "./kesherd-line";
import type { AutoModelState, AutoSetupView } from "@kesher/shared";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";
import { Switch } from "./ui/Switch";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The one-line answer for each state of the model download. */
function stateText(v: AutoSetupView): string {
  const name = v.starter ? `${v.starter.name} (${v.starter.sizeGb} GB)` : "";
  const t: Record<AutoModelState, string> = {
    "ask-first": L("בלי הסכמה, שום מודל לא יורד מעצמו. בחר/י גודל כדי שמודל פתיחה יורד בשקט.", "Without a size, no model downloads by itself. Pick a size and the starter model downloads quietly."),
    "no-starter": L("אין עכשיו מודל פתיחה שמתאים למחשב הזה.", "No starter model fits this computer right now."),
    "have-model": L("כבר יש מודל צ'אט, אז אין מה להוריד.", "A chat model is already set up, so there is nothing to download."),
    "too-big": L(`מודל הפתיחה (${name}) גדול מהגודל שבחרת, לכן הוא לא יורד מעצמו.`, `The starter model (${name}) is bigger than the size you chose, so it does not download by itself.`),
    "no-room": L(`אין מספיק מקום בדיסק: נשארים 5 GB פנויים אחרי ההורדה של ${name}.`, `Not enough disk space: 5 GB must stay free after downloading ${name}.`),
    "waiting-engine": L("מחכה שהמנוע יותקן, ואז יורד מודל הפתיחה.", "Waiting for the engine to install; then the starter model downloads."),
    game: L("משחק רץ עכשיו, ולכן ההורדה מחכה עד שיסתיים.", "A game is running, so the download waits until it ends."),
    ready: L(`${name} יורד בשקט בדקות הקרובות.`, `${name} downloads quietly within a few minutes.`),
  };
  return t[v.model];
}

/** A consent size as a choice label. */
const sizeLabel = (gb: number) => (gb === 0 ? L("לשאול קודם", "Ask first") : `${gb} GB`);

/** The "Set up by itself" card. */
export function AutoSetupCard() {
  const [v, setV] = useState<AutoSetupView | null>(null);
  const [err, setErr] = useState("");
  /** The day rule: no local model loads on its own from 08:00 to 23:00; the last refusal says why a model is not loaded. */
  const [rules, setRules] = useState<{ noDayLoads: boolean; lastRefusal?: { at: number; text: string } } | null>(null);
  /** kesherd (docs/KESHERD.md): the app starts it (when its program is there) and the health page shows its version (off by default). */
  const [kesherd, setKesherd] = useState<KesherdView | null>(null);
  useEffect(() => {
    let alive = true;
    void api<AutoSetupView>("/api/engines/auto-setup").then((x) => alive && setV(x), () => undefined);
    void api<NonNullable<typeof rules>>("/api/engines/load-rules").then((x) => alive && setRules(x), () => undefined);
    void api<NonNullable<typeof kesherd>>("/api/kesherd").then((x) => alive && setKesherd(x), () => undefined);
    return () => {
      alive = false;
    };
  }, []);
  /** Saves one change and shows the answer; a refusal is shown as text. */
  const put = (body: { autoInstall?: boolean; autoModelGb?: number }) => {
    setErr("");
    api<AutoSetupView>("/api/engines/auto-setup", { method: "PUT", body }).then(setV, (e: unknown) => setErr(e instanceof Error ? e.message : String(e)));
  };
  if (!v) return null;
  return (
    <Card as="section" variant="card" className="stack auto-setup" data-testid="auto-setup" aria-label={L("התקנה אוטומטית", "Set up by itself")}>
      <h3>{L("התקנה אוטומטית", "Set up by itself")}</h3>
      <Switch checked={v.installOn} onChange={(on) => put({ autoInstall: on })} label={<><span dir="auto">{L("להתקין לבד את המנוע המתאים לכרטיס המסך", "Install the engine that fits the graphics card by itself")}</span>
        {v.engineInstalled && <span className="pill small">{L("מותקן", "Installed")}</span>}</>} />
      <div className="stack">
        <span className="small" dir="auto">{L("להוריד לבד מודל פתיחה עד הגודל:", "Download a starter model by itself up to:")}</span>
        <div className="row auto-setup-sizes" role="group" aria-label={L("גודל מקסימלי", "Biggest size")}>
          {v.choices.map((gb) => (
            <Button key={gb} type="button" className={gb === v.consentGb ? "pill small active" : "pill small"} aria-pressed={gb === v.consentGb} onClick={() => put({ autoModelGb: gb })}>{sizeLabel(gb)}</Button>
          ))}
        </div>
      </div>
      {rules && (
        <div data-testid="no-day-loads"><Switch checked={rules.noDayLoads} onChange={(on) => api<NonNullable<typeof rules>>("/api/engines/load-rules", { method: "PUT", body: { noDayLoads: on } }).then(setRules, (x: unknown) => setErr(x instanceof Error ? x.message : String(x)))} label={L("בלי מודל מקומי שנטען מעצמו בין 08:00 ל-23:00, אלא אם פעלת", "No local model loads on its own from 08:00 to 23:00 unless you acted")} /></div>
      )}
      {kesherd && (
        <div data-testid="kesherd-enabled"><Switch checked={kesherd.enabled} onChange={(on) => api<NonNullable<typeof kesherd>>("/api/kesherd", { method: "PUT", body: { enabled: on } }).then(setKesherd, (x: unknown) => setErr(x instanceof Error ? x.message : String(x)))} label={<><span dir="auto">{L("להפעיל את kesherd (שירות ה-Rust הניסיוני) כשהוא מותקן, ולהראות אותו בדף בריאות המחשב", "Start kesherd (the experimental Rust service) when it is installed, and show it on the PC health page")}</span>
          {kesherd.enabled && <span className="pill small" dir="ltr">{kesherdLineText(kesherd, L)}</span>}</>} /></div>
      )}
      {kesherd?.background && (
        <div className="row" data-testid="kesherd-background">
          <span className="small" dir="auto">{L("משימות רקע ממשיכות גם אחרי סגירת KesherAI.", "Background tasks go on after KesherAI closes.")}</span>
          <Button type="button" className="pill small" onClick={() => api("/api/kesherd/stop-background", { method: "POST" }).then(() => setKesherd({ ...kesherd, background: false }), (x: unknown) => setErr(x instanceof Error ? x.message : String(x)))}>{L("עצירת משימות הרקע", "Stop background tasks")}</Button>
        </div>
      )}
      {rules?.lastRefusal && <p className="small muted" dir="auto" role="status" data-testid="load-refusal">{L("טעינה אחרונה שנדחתה: ", "Last load refused: ")}{rules.lastRefusal.text}</p>}
      <p className={v.model === "ready" || v.model === "have-model" ? "small" : "small muted"} dir="auto" role="status">{stateText(v)}</p>
      {err && <p className="small warn" dir="auto" role="alert">{err}</p>}
    </Card>
  );
}

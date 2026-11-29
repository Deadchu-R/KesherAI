import { useEffect, useState } from "react";
import { api, isRemote } from "./api";
import { getLocale, he$ } from "./i18n";
import { toast } from "./library";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** What GET /api/cpu-temp answers (cpu-temp.ts `CpuTempStatus`). */
interface TempStatus {
  supported: boolean;
  installed: boolean;
  running: boolean;
  version?: string;
  task: boolean;
  busy?: "installing" | "starting" | "stopping" | "removing";
  error?: string;
}

/** The parts of GET /api/guard the card uses. */
interface GuardView {
  config: { enabled: boolean; maxCpuPercent?: number; maxCpuTemp?: number; resumeCpuTemp?: number; cpuTempAuto?: boolean };
  /** The limits from the processor's spec (cpu-temp-limits.ts); `tjmax` is absent for an unknown processor or a laptop. */
  cpuLimits?: { tjmax?: number; slowAt: number; stopAt: number; resumeAt: number; source: "table" | "default" };
  system?: { cpu: number; cpuTemp?: number };
  cpuStage?: "ok" | "slow" | "hold";
  systemHold?: string;
}

/** The parts of GET /api/cpu-pool the card uses. */
interface PoolView {
  available: boolean;
  roles?: Array<{ role: "gate" | "chat" | "watchdog" | "translator" | "embeddings"; model?: string; state: string; threads?: number }>;
  threadsBudget?: number;
  throttle?: "none" | "half" | "pause";
  stopped?: boolean;
}

const ROLE: Record<string, () => string> = {
  gate: () => L("השער", "Gate"),
  chat: () => L("צ'אט משימות", "Task chat"),
  watchdog: () => L("שומר הריצה", "Run watchdog"),
  translator: () => L("מתרגם", "Translator"),
  embeddings: () => L("חיפוש לפי משמעות", "Search by meaning"),
};

const BUSY: Record<string, () => string> = {
  installing: () => L("מוריד ובודק את הקובץ…", "Downloading and checking the file…"),
  starting: () => L("מתחיל… אשרו את בקשת ההרשאה של Windows במחשב.", "Starting… answer Windows' permission prompt on the computer."),
  stopping: () => L("עוצר…", "Stopping…"),
  removing: () => L("מסיר…", "Removing…"),
};

/** The bar colour by how close the value is to its limit. */
function level(v: number, max: number): "good" | "warn" | "bad" {
  return v >= max ? "bad" : v >= max - 8 ? "warn" : "good";
}

/**
 * The processor card, beside the graphics card (PC Health and Settings › Computer): the temperature, or "no reader" with the
 * install button; how busy it is; each CPU model's share of the threads; the limits and what they do now (slow, wait).
 * Works from the phone too (reading only: Windows' permission prompt is answered on the computer).
 */
export function ProcessorCard() {
  const [g, setG] = useState<GuardView | null>(null);
  const [t, setT] = useState<TempStatus | null>(null);
  const [pool, setPool] = useState<PoolView | null>(null);
  const [edit, setEdit] = useState(false);
  const remote = isRemote();
  const load = () => {
    void api<GuardView>("/api/guard").then(setG, () => undefined);
    void api<TempStatus>("/api/cpu-temp").then(setT, () => undefined);
    void api<PoolView>("/api/cpu-pool").then(setPool, () => undefined);
  };
  useEffect(() => {
    load();
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, []);
  const act = (what: "install" | "start" | "stop" | "remove") => {
    // The answer comes when the step ends (the permission prompt can take a while); the status shows the busy line.
    setT((x) => (x ? { ...x, busy: what === "install" ? "installing" : what === "start" ? "starting" : what === "stop" ? "stopping" : "removing", error: undefined } : x));
    void api<TempStatus>(`/api/cpu-temp/${what}`, { method: "POST" }).then(setT, (e: Error) => {
      toast(e.message);
      load();
    });
  };
  if (!g?.system) return null;
  const c = g.config;
  const temp = g.system.cpuTemp;
  const share = (pool?.roles ?? []).filter((r) => r.threads);
  const budget = Math.max(1, pool?.threadsBudget ?? 1);
  const noReader = temp === undefined;
  const auto = c.cpuTempAuto === true && g.cpuLimits;
  // The temperature limit in force: the spec's while automatic, else the saved number.
  const maxT = auto ? g.cpuLimits!.stopAt : c.maxCpuTemp || 95;
  const setTemp = (patch: Record<string, unknown>) => {
    void api<GuardView>("/api/guard", { method: "PUT", body: patch }).then((v) => { setG(v); setEdit(false); }, (e: Error) => toast(e.message));
  };
  return (
    <section className="card stack processor-card">
      <div className="row wrap">
        <h2 className="grow">{L("מעבד", "Processor")}</h2>
        {temp !== undefined && <b dir="ltr">{temp}°C</b>}
      </div>
      <div className="row small wrap">
        <span>{L("עמוס", "Busy")} <b><bdi>{g.system.cpu}%</bdi></b></span>
        <span className={`guard-temp ${level(g.system.cpu, c.maxCpuPercent || 101)}`} title={`${g.system.cpu}%`}><span style={{ width: `${Math.min(100, g.system.cpu)}%` }} /></span>
        {temp !== undefined && (
          <>
            <span className={`guard-temp ${level(temp, maxT)}`} title={`${temp} °C`}><span style={{ width: `${Math.min(100, temp)}%` }} /></span>
          </>
        )}
      </div>

      {noReader && t?.supported !== false && (
        <div className="stack">
          <p className="small" dir="auto"><b>{L("אין קורא טמפרטורה", "No temperature reader")}</b> {L(`— כלל החום (עד ⁦${maxT}°C⁩) לא פעיל בלעדיו.`, `— the temperature limit (up to ${maxT} °C) does nothing without one.`)}</p>
          {t && !t.installed && (
            <>
              <p className="muted small" dir="auto">{L("Windows לא מוסר את חום המעבד של Ryzen. קורא קטן וחופשי (LibreHardwareMonitor) יורד מהאתר הרשמי שלו, נשמר בתיקייה של KesherAI, ורץ רק כדי למדוד את חום המעבד.", "Windows does not report a Ryzen's temperature. A small free reader (LibreHardwareMonitor) is downloaded from its official release page, kept in KesherAI's own folder, and runs only to read the processor temperature.")}</p>
              <p className="muted small" dir="auto">{L("אי אפשר בלי בקשת הרשאה אחת של Windows (UAC) — לוחצים עליה במחשב עצמו. בהפעלה הראשונה ייתכן שהקורא ישאל פעם אחת אם להתקין את מנהל ההתקן PawnIO: מאשרים.", "One Windows permission prompt (UAC) cannot be avoided: click it on the computer itself. On the first start the reader may ask once to install its PawnIO driver: accept.")}</p>
            </>
          )}
          {t?.installed && !t.running && <p className="muted small" dir="auto">{L("הקורא מותקן אבל לא רץ.", "The reader is installed but not running.")}{t.task ? "" : L(" ההפעלה הראשונה מבקשת הרשאה אחת.", " The first start asks for one permission.")}</p>}
        </div>
      )}
      {t?.busy && <p className="small" role="status" dir="auto">{BUSY[t.busy]!()}</p>}
      {t?.error && <p className="small error" dir="auto">{t.error}</p>}
      {t?.supported && !remote && (
        <div className="row wrap">
          {!t.installed && <button type="button" className="primary" disabled={!!t.busy} onClick={() => act("install")}>{L("התקנת קורא טמפרטורת מעבד", "Install processor temperature reader")}</button>}
          {t.installed && !t.running && <button type="button" className="primary" disabled={!!t.busy} onClick={() => act("start")}>{L("הפעלת הקורא", "Start the reader")}</button>}
          {t.running && <button type="button" disabled={!!t.busy} onClick={() => act("stop")}>{L("עצירה", "Stop")}</button>}
          {t.installed && <button type="button" disabled={!!t.busy} onClick={() => act("remove")}>{L("הסרה", "Remove")}</button>}
        </div>
      )}
      {t?.supported && remote && noReader && <p className="muted small" dir="auto">{L("ההתקנה נעשית במחשב עצמו.", "Installing is done on the computer itself.")}</p>}

      {share.length > 0 && (
        <ul className="cpu-roles">
          {share.map((r) => (
            <li key={r.role} className="row small">
              <span className="grow">{ROLE[r.role]!()}</span>
              <span className="muted"><bdi>{r.threads}</bdi> {L("ליבות", "threads")} · <bdi>{Math.round(((r.threads ?? 0) / budget) * 100)}%</bdi></span>
            </li>
          ))}
        </ul>
      )}
      {pool?.available && share.length === 0 && <p className="muted small">{L("אין מודלים טעונים על המעבד כרגע.", "No models are loaded on the processor right now.")}</p>}

      <p className="muted small" dir="auto">
        {c.maxCpuPercent
          ? L(`גבול עומס: עד ⁦${c.maxCpuPercent}%⁩. `, `Busy limit: up to ${c.maxCpuPercent}%. `)
          : ""}
        {auto ? (
          <>
            {L(`מגבלות אוטומטיות לפי המעבד: האטה ב-⁦${g.cpuLimits!.slowAt}°C⁩, עצירה ב-⁦${g.cpuLimits!.stopAt}°C⁩`, `Automatic limits for this processor: slow down at ${g.cpuLimits!.slowAt} °C, stop at ${g.cpuLimits!.stopAt} °C`)}
            {g.cpuLimits!.tjmax ? L(` (מקסימום של היצרן ⁦${g.cpuLimits!.tjmax}°C⁩)`, ` (maker's maximum ${g.cpuLimits!.tjmax} °C)`) : ""}
            {". "}
          </>
        ) : c.maxCpuTemp ? (
          L(`עד ⁦${c.maxCpuTemp}°C⁩ (חוזר ב-⁦${c.resumeCpuTemp ?? c.maxCpuTemp - 7}°C⁩). `, `Up to ${c.maxCpuTemp} °C (back at ${c.resumeCpuTemp ?? c.maxCpuTemp - 7} °C). `)
        ) : c.maxCpuPercent ? "" : (
          L("אין גבולות למעבד (אפשר להגדיר בהגדרות › המחשב). ", "No processor limits (set them in Settings › Computer). ")
        )}
        {(c.maxCpuPercent || c.maxCpuTemp || auto) ? L("לפני העצירה המודלים עוברים לחצי מהליבות.", "Before stopping, the models drop to half their threads.") : ""}
        {!remote && g.cpuLimits && (
          auto
            ? <> <button type="button" className="link" onClick={() => setEdit((v) => !v)}>{L("שנה", "Change")}</button></>
            : <> <button type="button" className="link" onClick={() => setTemp({ cpuTempAuto: true })}>{L("אוטומטי", "Automatic")}</button></>
        )}
      </p>
      {edit && auto && (
        <label className="field">
          <span>{L("טמפרטורת מעבד מקסימלית", "Highest processor temperature")}</span>
          <select value="" onChange={(e) => e.target.value && setTemp({ maxCpuTemp: Number(e.target.value) })}>
            <option value="">{L("אוטומטי (לפי המעבד)", "Automatic (by processor)")}</option>
            {[70, 75, 80, 85, 90, 95, 100].map((n) => <option key={n} value={n}>{`${n}°C`}</option>)}
          </select>
        </label>
      )}
      {g.cpuStage === "slow" && <p className="small" role="status" dir="auto">{L("קרוב לגבול: המודלים על המעבד עובדים בחצי מהליבות.", "Near the limit: the CPU models use half their threads.")}</p>}
      {g.cpuStage === "hold" && <p className="small" role="status" dir="auto">{L("בגבול: עבודה מקומית חדשה ממתינה עד שהמעבד יירגע.", "At the limit: new local work waits until the processor settles.")}{g.systemHold ? ` (${g.systemHold})` : ""}</p>}
      {pool?.stopped && <p className="small" role="status" dir="auto">{L("מצב משחק: המודלים על המעבד כבויים עד שהמשחק ייסגר.", "Game mode: the CPU models are off until the game closes.")}</p>}
    </section>
  );
}

import { useEffect, useState } from "react";
import { WORK_MODE_EXECUTORS, WORK_MODE_MAX_AGENTS, type WorkModeExecutor } from "@kesher/shared";
import { api } from "../api";
import { getLocale } from "../i18n";
import { toast } from "../library";
import { SwitchRow } from "../ui/Rows";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

/** What GET/PUT /api/task-inbox/work-mode answer (work-mode-keeper.ts WorkModeStatus). */
interface WorkModeView {
  settings: { on: boolean; agents: number; until?: number; executors: WorkModeExecutor[] };
  state: "off" | "on" | "ended";
  last?: { at: number; target: number; running: number; unfilled: number };
  events: Array<{ at: number; kind: string; text: string }>;
}

/** The executors' names as the page shows them. */
const NAMES: Record<WorkModeExecutor, string> = { ghostcli: "GhostCLI", opencode: "OpenCode Go", "gemini-code": "Gemini code", codex: "Codex", claude: "Claude Code" };

const hhmm = (ms: number) => new Date(ms).toLocaleTimeString(getLocale() === "he" ? "he-IL" : "en-GB", { hour: "2-digit", minute: "2-digit" });

/**
 * Settings › Task inbox › "Continuous work mode" (r-20261219-36): N agents keep working until an end time; a lane that
 * ends takes the next task at once, an idle lane gets the next waiting task, a line that died is woken again. Works on
 * the phone too (390 px: the rows wrap).
 */
export function WorkModeCard() {
  const [v, setV] = useState<WorkModeView | null>(null);
  const [until, setUntil] = useState("");
  useEffect(() => {
    let live = true;
    const load = () => void api<WorkModeView>("/api/task-inbox/work-mode").then((x) => live && setV(x), () => undefined);
    load();
    const t = setInterval(load, 30_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, []);
  if (!v) return null;
  const save = (body: Record<string, unknown>) => void api<WorkModeView>("/api/task-inbox/work-mode", { method: "PUT", body }).then(setV, (e) => toast((e as Error).message));
  const s = v.settings;
  const toggle = (ex: WorkModeExecutor, on: boolean) => {
    const next = on ? [...s.executors, ex] : s.executors.filter((x) => x !== ex);
    if (next.length) save({ executors: next });
  };
  return (
    <div className="work-mode" style={{ minWidth: 0 }}>
      <SwitchRow
        checked={s.on}
        defaultChecked={false}
        onChange={(on) => save({ on })}
        label={L("מצב עבודה רציפה", "Continuous work mode")}
        hint={L(
          "שומר על מספר הסוכנים שבחרת עובדים עד שעת הסיום: נתיב שסיים לוקח מיד את המשימה הבאה לפי סדר הקטגוריות, נתיב פנוי מקבל משימה שמחכה לספק שלא זמין, ונתיב שנתקע מתעורר שוב. לא עוצר משימה שרצה ולא מפעיל את Antigravity.",
          "Keeps the number of agents you chose working until the end time: a lane that finishes takes the next task in category order at once, a free lane gets a task waiting on a provider that is not available, and a lane that stalled is woken again. Never stops a running task and never starts Antigravity.",
        )}
      />
      <div className="row wrap small">
        <span className="grow">{L("כמה סוכנים במקביל", "Agents at once")}</span>
        <select aria-label={L("כמה סוכנים במקביל", "Agents at once")} value={s.agents} onChange={(e) => save({ agents: Number(e.target.value) })}>
          {Array.from({ length: WORK_MODE_MAX_AGENTS }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </div>
      <div className="row wrap small">
        <span className="grow">{s.until ? L(`עד ${hhmm(s.until)}`, `Until ${hhmm(s.until)}`) : L("בלי שעת סיום", "No end time")}</span>
        <input type="time" aria-label={L("שעת סיום", "End time")} value={until} onChange={(e) => setUntil(e.target.value)} />
        <button type="button" disabled={!until} onClick={() => save({ until })}>{L("קבע", "Set")}</button>
        {s.until !== undefined && <button type="button" onClick={() => save({ until: "" })}>{L("בלי סוף", "No end")}</button>}
      </div>
      <div className="row wrap small" role="group" aria-label={L("ספקים שאפשר למלא", "Providers it may fill")}>
        {WORK_MODE_EXECUTORS.map((ex) => (
          <label key={ex} className="row small">
            <input type="checkbox" checked={s.executors.includes(ex)} onChange={(e) => toggle(ex, e.target.checked)} />
            <span dir="ltr">{NAMES[ex]}</span>
          </label>
        ))}
      </div>
      {v.state === "on" && v.last && (
        <p className="small muted">
          {L(`עובדים עכשיו ${v.last.running} מתוך ${v.last.target}`, `${v.last.running} of ${v.last.target} working now`)}
          {v.last.unfilled > 0 ? L(` · ${v.last.unfilled} נתיבים פנויים בלי משימה מתאימה`, ` · ${v.last.unfilled} free lanes with no fitting task`) : ""}
        </p>
      )}
      {v.events.length > 0 && (
        <ul className="small muted" dir="ltr" style={{ overflowWrap: "anywhere" }}>
          {v.events.slice(-5).reverse().map((e) => <li key={`${e.at}-${e.text}`}>{hhmm(e.at)} {e.text}</li>)}
        </ul>
      )}
    </div>
  );
}

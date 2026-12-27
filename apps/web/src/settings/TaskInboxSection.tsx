import { useEffect, useState } from "react";
import { CLAUDE_DEFAULTS, leadAlertSettings, leadMorningSettings, cleanFailoverOrder, FAILOVER_DEFAULTS, staleChainOf, staleMoveLine, staleRunHours, type FailoverTarget, GEMINI_CHAT_DEFAULTS, GEMINI_CODE_DEFAULTS, GHOSTCLI_DEFAULTS, GHOSTCLI_MAX_PARALLEL, relayCheapFirst, OPENCODE_DEFAULTS, OPENCODE_MONTHLY_REQUESTS, opencodeModelName, type InboxState } from "@kesher/shared";
import { ClaudeQuotaLine, claudeWhen } from "../ClaudeCodeCard";
import { api, isRemote } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { AgentOverlayToggle } from "../AgentOverlayBar";
import { DispatcherCard } from "./DispatcherCard";
import { GeminiReaderCard } from "./GeminiReaderCard";
import { GhostCliHours } from "./GhostCliHours";
import { GhostCliTrialCard } from "./GhostCliTrialCard";
import { CodexCard } from "./CodexCard";
import { StaleChainList } from "./StaleChain";
import { LimitWaiting } from "./LimitFallback";
import { inboxSummaryPath } from "../inbox-delta";
import { keepIfSame } from "../poll";
import { WeeklyScheduleEditor } from "../WeeklyScheduleEditor";
import { StuckStopRow } from "./StuckStopRow";
import { CleanupPausedNote, WorktreeCleanupButtons } from "./WorktreeCleanupButtons";
import { Button } from "../ui/Button";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** A list setting edited as one entry per line. */
function ListBox({ label, value, onSave }: { label: string; value: string[]; onSave: (v: string[]) => void }) {
  const [text, setText] = useState(value.join("\n"));
  const joined = value.join("\n");
  useEffect(() => {
    setText(joined);
  }, [joined]);
  const list = text.split("\n").map((x) => x.trim()).filter(Boolean);
  return (
    <label className="stack">
      <span className="small muted">{label}</span>
      <textarea dir="ltr" rows={Math.min(8, Math.max(3, list.length + 1))} value={text} onChange={(e) => setText(e.target.value)} onBlur={() => list.join("\n") !== value.join("\n") && onSave(list)} />
    </label>
  );
}

/** Settings → Task inbox → the check after every code task: the project's own, what the user wrote, or none. */
function BaseCheckRow({ value, detected, save }: { value: string | undefined; detected: string; save: (v: string | null) => void }) {
  const [text, setText] = useState(value ?? detected);
  useEffect(() => {
    setText(value ?? detected);
  }, [value, detected]);
  return (
    <div className="stack">
      <span className="small muted">{L("בדיקה אחרי כל משימת קוד (ריק = בלי)", "Check after every code task (empty = none)")}</span>
      <div className="row wrap">
        <input className="grow" dir="ltr" value={text} maxLength={200} aria-label={L("בדיקה אחרי כל משימת קוד", "Check after every code task")} onChange={(e) => setText(e.target.value)} onBlur={() => text.trim() !== (value ?? detected) && save(text.trim())} />
        {value !== undefined && <Button onClick={() => save(null)}>{L("לפי הפרויקט", "Use the project's")}</Button>}
      </div>
      <span className="small muted">
        {value !== undefined
          ? L("פקודה שכתבת: היא רצה רק אם היא ברשימת הפקודות.", "Your own command: it runs only when it is on the commands list.")
          : detected
            ? L("זוהתה מקובצי הפרויקט, ו-KesherAI מריץ אותה גם אם אינה ברשימת הפקודות.", "Detected from the project's files; KesherAI runs it even when it is not on the commands list.")
            : L("לא זוהתה בפרויקט פקודת בדיקה.", "No check command was found in the project.")}
      </span>
    </div>
  );
}

/**
 * Settings → Task inbox → OpenCode Go: the flat coding plan that takes S/M code tasks by itself while Antigravity is out
 * (its quota or today's cap). On/off, the model for small tasks and the one for medium and large ones (from the
 * connection's own list), its daily limit with today's count, and its plan's limit after a 429. Works from the phone.
 *
 * @param p - The inbox's state and the settings writer.
 */
function OpencodeSettings({ s, put }: { s: InboxState; put: (body: Record<string, unknown>) => void }) {
  const c = { ...OPENCODE_DEFAULTS, ...s.settings.opencode };
  const st = s.opencode;
  const models = [...new Set([...(st?.models ?? []), c.small, c.strong])];
  const set = (v: Record<string, unknown>) => put({ opencode: v });
  const pick = (key: "small" | "strong", he: string, en: string) => (
    <label className="row wrap small">
      <span className="grow">{L(he, en)}</span>
      <select dir="ltr" value={c[key]} disabled={!c.enabled} onChange={(e) => set({ [key]: e.target.value })} aria-label={L(he, en)}>
        {models.map((m) => <option key={m} value={m}>{opencodeModelName(m)}</option>)}
      </select>
    </label>
  );
  const cool = st?.cooldowns ?? {};
  const when = (ms: number) => new Date(ms).toLocaleString(getLocale() === "he" ? "he-IL" : "en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  // Same day: just the time; later: the day too, so a weekly block is not read as today.
  const hhmm = (ms: number) => (new Date(ms).toDateString() === new Date().toDateString() ? new Date(ms).toLocaleTimeString(getLocale() === "he" ? "he-IL" : "en-GB", { hour: "2-digit", minute: "2-digit", hour12: false }) : when(ms));
  return (
    <div className="stack tinbox-ocgo">
      <div className="row">
        <h3 className="grow">◈ OpenCode Go</h3>
        <label className="row small"><input type="checkbox" checked={c.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> {L("פעיל", "On")}</label>
      </div>
      <p className="small muted">{L("כש-Antigravity נגמר (מכסה או סף יומי), משימות קוד קטנות ובינוניות עוברות לכאן ורצות לבד. משימות גדולות נשארות ל-Claude. העבודה בענף ocgo/*, אף פעם לא ב-main, ומחכה לבדיקה של Claude.", "When Antigravity is out (quota or daily limit), small and medium code tasks come here and run by themselves. Big tasks stay with Claude. The work goes to an ocgo/* branch, never main, and waits for Claude's review.")}</p>
      {!st?.ready && <p className="small tinbox-err">{L("אין חיבור OpenCode Go עם מפתח: הוסף אותו בהגדרות › חיבורים.", "No OpenCode Go connection with a key: add it in Settings › Connections.")}</p>}
      {st?.until && <p className="small tinbox-err">⏸ {L(`הגעת למגבלה של OpenCode Go עד ${when(st.until)}`, `OpenCode Go limit reached until ${when(st.until)}`)}</p>}
      <ul className="small stack tinbox-ocmodels" dir="ltr">
        {OPENCODE_MONTHLY_REQUESTS.map((m) => (
          <li key={m.id} className="row wrap">
            <span className="grow">{m.name} <span className="muted">· ~{m.requests.toLocaleString("en-US")} {L("בקשות/חודש", "requests/month")}</span></span>
            {cool[m.id] !== undefined && <span className="tinbox-err">⏸ {L(`חסום עד ${hhmm(cool[m.id]!)}`, `blocked until ${hhmm(cool[m.id]!)}`)}</span>}
          </li>
        ))}
        {Object.entries(cool).filter(([id]) => !OPENCODE_MONTHLY_REQUESTS.some((m) => m.id === id)).map(([id, u]) => (
          <li key={id} className="row wrap"><span className="grow">{opencodeModelName(id)}</span><span className="tinbox-err">⏸ {L(`חסום עד ${hhmm(u)}`, `blocked until ${hhmm(u)}`)}</span></li>
        ))}
      </ul>
      <label className="row wrap small">
        <input type="checkbox" checked={c.useFree !== false} disabled={!c.enabled} onChange={(e) => set({ useFree: e.target.checked })} />
        <span className="grow">{L("קודם המודלים החינמיים (Beam Free): לא נספרים בסף היומי", "Free models first (Beam Free): they don't count toward the daily limit")}</span>
      </label>
      {(s.free ?? []).length > 0 && (
        <ul className="small stack" dir="ltr">
          {(s.free ?? []).map((f) => (
            <li key={f.id} className="row wrap">
              <span className="grow">{f.name} ({L("חינם", "free")}): {f.used}{f.limit !== undefined ? `/${f.limit}` : ""} {L("היום", "today")}</span>
              {f.until !== undefined && <span className="tinbox-err">⏸ {L(`חסום עד ${hhmm(f.until)}`, `blocked until ${hhmm(f.until)}`)}</span>}
            </li>
          ))}
        </ul>
      )}
      <label className="row wrap small">
        <input type="checkbox" checked={c.freeTrainingOk !== false} disabled={!c.enabled} onChange={(e) => set({ freeTrainingOk: e.target.checked })} />
        <span className="grow">{L("אפשר שירותים חינמיים שעשויים לאמן על הקוד שלי (נשלחות רק משימות בסיכון נמוך ולא-אבטחתיות)", "Allow free services that may train on my code (only low-risk, non-security tasks are sent)")}</span>
      </label>
      {pick("small", "מודל למשימות קטנות (S): זול ומהיר", "Model for small tasks (S): cheap and fast")}
      {pick("strong", "מודל למשימות בינוניות וגדולות (M/L): חזק", "Model for medium and large tasks (M/L): strong")}
      <label className="row wrap small">
        <span className="grow">{L("חשיבה", "Reasoning")}</span>
        <select value={c.thinking ?? "low"} disabled={!c.enabled} onChange={(e) => set({ thinking: e.target.value })} aria-label={L("חשיבה למשימות OpenCode Go", "Reasoning for OpenCode Go tasks")}>
          <option value="low">{L("נמוכה (ברירת מחדל)", "Low (default)")}</option>
          <option value="high">{L("גבוהה", "High")}</option>
          <option value="">{L("של המודל", "The model's own")}</option>
        </select>
      </label>
      <label className="row wrap small">
        <span className="grow">{L(`סף יומי למודלים בתשלום (היום ${st?.used ?? 0})`, `Daily limit for paid models (today ${st?.used ?? 0})`)}</span>
        <select value={c.dailyCap} disabled={!c.enabled} onChange={(e) => set({ dailyCap: Number(e.target.value) })} aria-label={L("סף יומי ל-OpenCode Go", "OpenCode Go daily limit")}>
          {[...new Set([5, 10, 15, 20, 30, 50, c.dailyCap])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </label>
    </div>
  );
}

/**
 * Settings → Task inbox → GhostCLI: the flat-rate relay as its own executor (Roee, 27.11: not part of OpenCode Go).
 * On/off, heavy tasks to it, its daily limit with today's count, the model order (tap to move a model to the front, or
 * to take it out), its models cooling down after "too many requests", and whether its last check answered. Code and
 * research tasks, never sensitive ones. Works from the phone.
 *
 * @param p - The inbox's state and the settings writer.
 */
function GhostcliSettings({ s, put }: { s: InboxState; put: (body: Record<string, unknown>) => void }) {
  const c = { ...GHOSTCLI_DEFAULTS, ...s.settings.ghostcli };
  const st = s.ghostcli;
  const set = (v: Record<string, unknown>) => put({ ghostcli: v });
  const heavy = c.takeHeavy ?? s.settings.opencode?.useRelay !== false;
  const name = (m: string) => m.replace(/^ghostcli\//, "");
  const order = c.models.length ? c.models : relayCheapFirst(st?.models ?? []);
  const rest = (st?.models ?? []).filter((m) => !order.includes(m));
  const cool = st?.cooldowns ?? {};
  const hhmm = (ms: number) => new Date(ms).toLocaleTimeString(getLocale() === "he" ? "he-IL" : "en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });
  return (
    <div className="stack tinbox-gcli">
      <div className="row">
        <h3 className="grow">👻 GhostCLI</h3>
        <label className="row small"><input type="checkbox" checked={c.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> {L("פעיל", "On")}</label>
      </div>
      <p className="small muted">{L("ריליי בתשלום חודשי: משימות קוד ומחקר בלי מידע רגיש רצות עליו לבד, עם הסף והמונים שלו (לא של OpenCode Go). העבודה בענף gcli/*.", "A monthly-paid relay: code and research tasks without sensitive content run on it by themselves, with its own limit and counters (not OpenCode Go's). Work goes to gcli/* branches.")}</p>
      {!st?.ready && <p className="small tinbox-err">{L("GhostCLI עצר: אין חיבור עם מפתח, או ש-GhostCLI דחה את המפתח (401). בדוק את המפתח והכתובת בחיבורים; המשימות מחכות עד שזה עובד.", "GhostCLI is stopped: no connection with a key, or GhostCLI refused the key (401). Check the key and address in Connections; tasks wait until it works.")}</p>}
      <p className="small"><a href="#/connections">{L("מפתח וכתובת של GhostCLI: לחיבורים", "GhostCLI key and address: Connections")}</a></p>
      {st?.answering !== undefined && <p className={`small ${st.answering ? "" : "tinbox-err"}`}>● {st.answering ? L("עונה", "Answering") : L("לא עונה (נבדק כל 15 דק׳)", "Not answering (checked every 15 min)")}</p>}
      {st?.until && <p className="small tinbox-err">⏸ {L(`כל המודלים חסומים עד ${hhmm(st.until)}`, `Every model is blocked until ${hhmm(st.until)}`)}</p>}
      <label className="row wrap small">
        <input type="checkbox" checked={heavy} disabled={!c.enabled} onChange={(e) => set({ takeHeavy: e.target.checked })} />
        <span className="grow">{L("משימות קוד כבדות (M/L) בלי מידע רגיש עוברות מ-OpenCode Go ל-GhostCLI כשהוא עונה", "Heavy (M/L) code tasks without sensitive content move from OpenCode Go to GhostCLI while it answers")}</span>
      </label>
      <label className="row wrap small">
        <span className="grow">{L(`סף יומי (היום ${st?.used ?? 0})`, `Daily limit (today ${st?.used ?? 0})`)}</span>
        <select value={c.dailyCap} disabled={!c.enabled} onChange={(e) => set({ dailyCap: Number(e.target.value) })} aria-label={L("סף יומי ל-GhostCLI", "GhostCLI daily limit")}>
          {[...new Set([10, 30, 80, 120, 200, 300, 500, 1000, c.dailyCap])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </label>
      <label className="row wrap small">
        <span className="grow">{L("משימות במקביל (אחת בכל פעם לשעה אחרי שגיאת עומס)", "Tasks at once (one at a time for an hour after a too-many-requests answer)")}</span>
        <select value={c.parallel ?? 3} disabled={!c.enabled} onChange={(e) => set({ parallel: Number(e.target.value) })} aria-label={L("משימות GhostCLI במקביל", "GhostCLI tasks at once")}>
          {Array.from({ length: GHOSTCLI_MAX_PARALLEL }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </label>
      {(c.parallel ?? 3) > 3 && <p className="small warn">{L("יותר מ-3 במקביל נדחו בעבר (\"יותר מדי בקשות\"), והן גם מעמיסות על המחשב.", "More than 3 at once was refused before (\"too many requests\"), and it also loads this PC.")}</p>}
      <label className="row wrap small">
        <span className="grow">{L("חשיבה", "Reasoning")}</span>
        <select value={c.thinking ?? "low"} disabled={!c.enabled} onChange={(e) => set({ thinking: e.target.value })} aria-label={L("חשיבה למשימות GhostCLI", "Reasoning for GhostCLI tasks")}>
          <option value="low">{L("נמוכה (ברירת מחדל)", "Low (default)")}</option>
          <option value="high">{L("גבוהה", "High")}</option>
          <option value="">{L("של המודל", "The model's own")}</option>
        </select>
      </label>
      <span className="small muted">{L("סדר המודלים (הקש כדי להעביר לראש הרשימה)", "Model order (tap to move to the front)")}</span>
      <ul className="small stack tinbox-ocmodels" dir="ltr">
        {[...order, ...rest].map((m, i) => (
          <li key={m} className="row wrap">
            <button type="button" className="chip-text grow" disabled={!c.enabled || i === 0} onClick={() => set({ models: [m, ...[...order, ...rest].filter((x) => x !== m)].slice(0, 10) })}>
              {i + 1}. {name(m)}
            </button>
            {cool[m] !== undefined && <span className="tinbox-err">⏸ {L(`חסום עד ${hhmm(cool[m]!)}`, `blocked until ${hhmm(cool[m]!)}`)}</span>}
          </li>
        ))}
        {!order.length && !rest.length && <li className="muted">{L("עוד לא ידוע (צריך חיבור)", "Not known yet (needs the connection)")}</li>}
      </ul>
      {c.models.length > 0 && <button type="button" className="chip-text" disabled={!c.enabled} onClick={() => set({ models: [] })}>{L("חזרה לסדר ברירת המחדל (Sonnet תחילה)", "Back to the default order (Sonnet first)")}</button>}
    </div>
  );
}

/**
 * Settings → Task inbox → Gemini code: the free AI Studio Gemini key as a code executor (S/M tasks without sensitive
 * content). On/off, the daily limit with today's count, the Flash model, and whether tasks may go to the free tier
 * (which may train on prompts). Shows when its model is blocked after "too many requests". Works from the phone.
 *
 * @param p - The inbox's state and the settings writer.
 */
function GeminiCodeSettings({ s, put }: { s: InboxState; put: (body: Record<string, unknown>) => void }) {
  const c = { ...GEMINI_CODE_DEFAULTS, ...s.settings.geminiCode };
  const st = s.geminiCode;
  const set = (v: Record<string, unknown>) => put({ geminiCode: v });
  const hhmm = (ms: number) => new Date(ms).toLocaleTimeString(getLocale() === "he" ? "he-IL" : "en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });
  return (
    <div className="stack tinbox-gcli">
      <div className="row">
        <h3 className="grow">✧ {L("Gemini קוד", "Gemini code")}</h3>
        <label className="row small"><input type="checkbox" checked={c.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> {L("פעיל", "On")}</label>
      </div>
      <p className="small muted">{L("מפתח ה-Gemini החינמי שלך מריץ גם משימות קוד קטנות ובינוניות (S/M) בלי מידע רגיש, כדי לחסוך ב-Claude. המפתח נשאר בחיבורים ולא נכתב לשום קובץ.", "Your free Gemini key also runs small and medium (S/M) code tasks without sensitive content, to save Claude. The key stays in Connections and is never written to a file.")}</p>
      {st && !st.ready && <p className="small tinbox-err">{L("אין חיבור Gemini עם מפתח: הוסף אותו בהגדרות › חיבורים.", "No Gemini connection with a key: add it in Settings › Connections.")}</p>}
      {st?.until && <p className="small tinbox-err">⏸ {L(`המכסה החינמית מלאה עד ${hhmm(st.until)}`, `The free limit is reached until ${hhmm(st.until)}`)}</p>}
      <label className="row wrap small">
        <span className="grow">{L(`סף יומי (היום ${st?.used ?? 0})`, `Daily limit (today ${st?.used ?? 0})`)}</span>
        <select value={c.dailyCap} disabled={!c.enabled} onChange={(e) => set({ dailyCap: Number(e.target.value) })} aria-label={L("סף יומי ל-Gemini קוד", "Gemini code daily limit")}>
          {[...new Set([10, 20, 30, 50, 100, c.dailyCap])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </label>
      <label className="row wrap small">
        <span className="grow">{L("מודל (Flash)", "Model (Flash)")}</span>
        <input dir="ltr" defaultValue={c.model} maxLength={120} disabled={!c.enabled} aria-label={L("מודל Gemini קוד", "Gemini code model")} onBlur={(e) => e.target.value.trim() !== c.model && /^gemini\/[\w.:-]+$/.test(e.target.value.trim()) && set({ model: e.target.value.trim() })} />
      </label>
      <label className="row wrap small">
        <span className="grow">{L("חשיבה", "Reasoning")}</span>
        <select value={c.thinking ?? "low"} disabled={!c.enabled} onChange={(e) => set({ thinking: e.target.value })} aria-label={L("חשיבה למשימות Gemini קוד", "Reasoning for Gemini code tasks")}>
          <option value="low">{L("נמוכה (ברירת מחדל)", "Low (default)")}</option>
          <option value="high">{L("גבוהה", "High")}</option>
          <option value="">{L("של המודל", "The model's own")}</option>
        </select>
      </label>
      <label className="row wrap small">
        <input type="checkbox" checked={c.freeTrainingOk !== false} disabled={!c.enabled} onChange={(e) => set({ freeTrainingOk: e.target.checked })} />
        <span className="grow">{L("לאפשר שליחה לשכבה החינמית (עלולה לאמן על הבקשות): רק משימות בסיכון נמוך שאינן אבטחה", "Allow the free tier (it may train on prompts): only low-risk, non-security tasks")}</span>
      </label>
    </div>
  );
}

/**
 * Settings → Task inbox → Gemini chat (docs/GEMINI_MCP.md, "Code"): a Gemini chat agent with the KesherAI connector takes ONE
 * small low-risk code task (`kesher_next_code`) and sends back a diff; KesherAI checks it, applies it on its own `gem/*`
 * branch, runs the task's checks and pushes that branch for review (never merged). On by default, low-risk tasks only; the
 * daily limit with today's count. Works from the phone.
 *
 * @param p - The inbox's state and the settings writer.
 */
function GeminiChatSettings({ s, put }: { s: InboxState; put: (body: Record<string, unknown>) => void }) {
  const c = { ...GEMINI_CHAT_DEFAULTS, ...s.settings.geminiChat };
  const st = s.geminiChat;
  const set = (v: Record<string, unknown>) => put({ geminiChat: v });
  return (
    <div className="stack tinbox-gcli">
      <div className="row">
        <h3 className="grow">✧ {L("צ'אט Gemini (קוד)", "Gemini chat (code)")}</h3>
        <label className="row small"><input type="checkbox" checked={c.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> {L("פעיל", "On")}</label>
      </div>
      <p className="small muted">{L("צ'אט של Gemini עם מחבר KesherAI לוקח משימת קוד קטנה אחת בסיכון נמוך (עד 4 קבצים, בלי סודות, מידע פרטי, אבטחה, הצפנה או המחבר) ושולח תיקון אחד. KesherAI בודק אותו, מחיל אותו על ענף gem/* משלו, מריץ את הבדיקות ודוחף את הענף לבדיקה שלך. אף פעם לא ממזג.", "A Gemini chat with the KesherAI connector takes ONE small low-risk code task (up to 4 files, no secrets, private data, security, encryption or the connector) and sends one diff. KesherAI checks it, applies it on its own gem/* branch, runs the checks and pushes the branch for your review. It never merges.")}</p>
      <label className="row wrap small">
        <span className="grow">{L(`סף יומי (היום ${st?.used ?? 0})`, `Daily limit (today ${st?.used ?? 0})`)}</span>
        <select value={c.dailyCap} disabled={!c.enabled} onChange={(e) => set({ dailyCap: Number(e.target.value) })} aria-label={L("סף יומי לצ'אט Gemini", "Gemini chat daily limit")}>
          {[...new Set([5, 10, 20, 40, 60, 100, 200, c.dailyCap])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </label>
      {!!st?.offered && <p className="small muted">{L(`${st.offered} משימות שמורות לצ'אט עכשיו`, `${st.offered} task(s) held for a chat now`)}</p>}
    </div>
  );
}

/**
 * Settings → Task inbox → Claude Code: Claude Code on this PC with the user's own subscription (the same limits as
 * the Claude app). On/off, a Run tap per task (default on), the daily limit with today's count, the 5-hour and weekly
 * thresholds above which no task starts until the reset, and the model. Works from the phone.
 *
 * @param p - The inbox's state and the settings writer.
 */
function ClaudeSettingsCard({ s, put }: { s: InboxState; put: (body: Record<string, unknown>) => void }) {
  const c = { ...CLAUDE_DEFAULTS, ...s.settings.claude };
  const st = s.claude;
  const set = (v: Record<string, unknown>) => put({ claude: v });
  const pick = (key: "fiveHourMax" | "weekMax", options: number[], he: string, en: string, suffix = "") => (
    <label className="row wrap small">
      <span className="grow">{L(he, en)}</span>
      <select value={c[key]} disabled={!c.enabled} onChange={(e) => set({ [key]: Number(e.target.value) })} aria-label={L(he, en)}>
        {[...new Set([...options, c[key]])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n}{suffix}</option>)}
      </select>
    </label>
  );
  return (
    <div className="stack tinbox-claude">
      <div className="row">
        <h3 className="grow">✳ Claude Code</h3>
        <label className="row small"><input type="checkbox" checked={c.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> {L("פעיל", "On")}</label>
      </div>
      <p className="small muted">{L("משימות קוד רצות ב-Claude Code במחשב, עם המנוי שלך: אותן מגבלות Max כמו אפליקציית Claude. העבודה בענף claude/*, אף פעם לא ב-main, ומחכה לבדיקה.", "Code tasks run in Claude Code on this PC with your own subscription: the same Max limits as your Claude app. The work goes to a claude/* branch, never main, and waits for review.")}</p>
      {!st?.installed && <p className="small tinbox-err">{L("Claude Code לא מותקן או לא מחובר: הגדרות › חיבורים › Claude Code.", "Claude Code is not installed or not signed in: Settings › Connections › Claude Code.")} <a href="#/connections">{L("לחיבורים", "Connections")}</a></p>}
      {st && <ClaudeQuotaLine s={st} max={{ fiveHour: c.fiveHourMax, week: c.weekMax }} />}
      {st?.blocked && <p className="small tinbox-err" dir="auto">⏸ {st.blocked.why}{st.blocked.until ? L(` (עד ${claudeWhen(st.blocked.until)})`, ` (until ${claudeWhen(st.blocked.until)})`) : ""}</p>}
      <label className="row wrap small">
        <input type="checkbox" checked={c.askRun} disabled={!c.enabled} onChange={(e) => set({ askRun: e.target.checked })} />
        <span className="grow">{L('כל משימה מחכה ללחיצה שלי על "הפעל" (מומלץ)', "Each task waits for my Run tap (recommended)")}</span>
      </label>
      <label className="row wrap small">
        <input type="checkbox" checked={c.pullUnstarted !== false} disabled={!c.enabled} onChange={(e) => set({ pullUnstarted: e.target.checked })} />
        <span className="grow">{L("Claude לוקח משימות שלא התחילו מהתורים האחרים", "Claude takes unstarted tasks from the other queues")}</span>
      </label>
      <label className="row wrap small">
        <input type="checkbox" checked={c.cheapSmall !== false} disabled={!c.enabled} onChange={(e) => set({ cheapSmall: e.target.checked })} />
        <span className="grow">{L("משימות קטנות (מסמכים, עיצוב, קובץ אחד) רצות על מודל Claude קטן ברמת מאמץ נמוכה", "Small tasks (docs, style, one file) run on the small Claude model at low effort")}</span>
      </label>
      {pick("fiveHourMax", [50, 60, 70, 80, 90, 95, 100], "לא להתחיל משימה כשחלון 5 השעות מעל", "Start no task while the 5-hour window is above", "%")}
      {pick("weekMax", [50, 60, 70, 80, 85, 90, 95, 100], "לא להתחיל משימה כשהחלון השבועי מעל", "Start no task while the weekly window is above", "%")}
      <label className="row wrap small">
        <span className="grow">{L("עצירה אחרי כך וכך סבבים בריצה אחת", "Stop a run after this many turns")}</span>
        <select value={c.maxTurns} disabled={!c.enabled} onChange={(e) => set({ maxTurns: Number(e.target.value) })} aria-label={L("מקסימום סבבים", "Max turns")}>
          {[...new Set([20, 40, 60, 80, 120, 200, c.maxTurns])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </label>
      <label className="row wrap small">
        <span className="grow">{L("עצירה אחרי כך וכך טוקנים בריצה אחת (כולל קריאות מטמון)", "Stop a run after this many tokens (cache reads included)")}</span>
        <select value={c.maxTokens} disabled={!c.enabled} onChange={(e) => set({ maxTokens: Number(e.target.value) })} aria-label={L("מקסימום טוקנים", "Max tokens")}>
          {[...new Set([0, 5_000_000, 10_000_000, 25_000_000, 50_000_000, 100_000_000, c.maxTokens])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n ? `${n / 1_000_000}M` : L("ללא הגבלה", "No cap")}</option>)}
        </select>
      </label>
      <label className="row wrap small">
        <span className="grow">{L("עצירה כשאותה בדיקה נכשלת באותה שגיאה כך וכך פעמים (0: כבוי)", "Stop when the same check fails the same way this many times (0: off)")}</span>
        <select value={c.sameFailureStop} disabled={!c.enabled} onChange={(e) => set({ sameFailureStop: Number(e.target.value) })} aria-label={L("עצירה על כשל חוזר", "Stop on a repeated failure")}>
          {[...new Set([0, 2, 3, 4, c.sameFailureStop])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </label>
      <label className="row wrap small">
        <span className="grow">{L("מודל וחשיבה (ריק: ברירת המחדל של Claude Code)", "Model and reasoning (empty: Claude Code's default)")}</span>
        <input dir="ltr" defaultValue={c.model} placeholder="sonnet / opus" maxLength={80} disabled={!c.enabled} onBlur={(e) => e.target.value.trim() !== c.model && set({ model: e.target.value.trim() })} aria-label={L("מודל ל-Claude Code", "Claude Code model")} />
        <select value={c.effort ?? ""} disabled={!c.enabled} onChange={(e) => set({ effort: e.target.value })} aria-label={L("חשיבה למשימות Claude Code", "Reasoning for Claude Code tasks")}>
          <option value="">{L("ברירת מחדל", "default")}</option>
          <option value="low">{L("נמוכה", "low")}</option>
          <option value="medium">{L("בינונית", "medium")}</option>
          <option value="high">{L("גבוהה (יקר)", "high (costly)")}</option>
        </select>
      </label>
    </div>
  );
}

/** Names of the fallback executors, as the chips of the Tasks page show them. */
const TARGET_NAME: Record<FailoverTarget, () => string> = {
  ghostcli: () => "👻 GhostCLI",
  opencode: () => L("◈ OpenCode Go (חינמיים קודם)", "◈ OpenCode Go (free models first)"),
  antigravity: () => L("✦ Antigravity (ממתין להפעלה שלך)", "✦ Antigravity (waits for your Run)"),
  local: () => L("◆ מודל מקומי (משימות S)", "◆ Local model (S tasks)"),
  gemini: () => L("✧ Gemini (מפתח חינמי)", "✧ Gemini (free key)"),
  "gemini-code": () => L("✧ Gemini קוד (מפתח חינמי, S/M)", "✧ Gemini code (free key, S/M)"),
};

/**
 * Settings → Task inbox → When a quota runs out (quota-failover.ts): move waiting tasks to an executor with quota left
 * (on by default), also the ones picked by hand (on by default; off: the PC asks), and the fallback order per kind with
 * up/down buttons (big enough to tap on a 390 px phone; works from the phone too). Safety is fixed and shown: nothing
 * sensitive goes to a relay or a service that may train, and nothing that costs extra.
 *
 * @param p - The inbox's state and the settings writer.
 */
/**
 * "Alerts to Claude" (lead-alerts.ts): when failures repeat, one summary goes into the lead channel. Off by default.
 * The settings travel through the same route in remote as on the PC; the note says when Claude reads the channel.
 */
function LeadAlertsCard({ s, put }: { s: InboxState; put: (body: Record<string, unknown>) => void }) {
  const a = leadAlertSettings(s.settings.leadAlerts);
  const set = (v: Record<string, unknown>) => put({ leadAlerts: v });
  const pick = (key: "count" | "windowMin", value: number, options: number[], unit: (n: number) => string) => (
    <select value={value} disabled={!a.on} aria-label={key === "count" ? L("כמות כשלונות", "Number of failures") : L("חלון בדקות", "Window in minutes")} onChange={(e) => set({ [key]: Number(e.target.value) })}>
      {[...new Set([...options, value])].sort((x, y) => x - y).map((n) => <option key={n} value={n}>{unit(n)}</option>)}
    </select>
  );
  return (
    <div className="stack tinbox-lead-alerts">
      <div className="row">
        <h3 className="grow">🔔 {L("התראות ל-Claude", "Alerts to Claude")}</h3>
        <label className="row small"><input type="checkbox" role="switch" checked={a.on} onChange={(e) => set({ on: e.target.checked })} /> {L("פעיל", "On")}</label>
      </div>
      <p className="small muted" dir="auto">{L("כשמשימות נכשלות שוב ושוב, נשלחת הודעה אחת מסכמת לערוץ המנהל: מזהי המשימות, הספק וסיבת הכישלון האחרון, עם הפרדה בין מגבלה של הספק, שומר הפרטיות שלנו ומודל שלא החזיר כלום. משימה שנכשלה אצל רוב הספקים נשלחת לבד, וגם בנייה או בדיקת אבטחה שנכשלו ב-GitHub (אם חשבון מחובר).", "When tasks keep failing, ONE summary goes to the lead channel: the task ids, the provider and the last failure reason, telling apart a provider's limit, our own privacy guard and a model that returned nothing. A task that failed on most providers is sent alone, and so is a failed release build or security check on GitHub (when an account is connected).")}</p>
      <div className="row small">
        <span>{L("התראה אחרי", "Alert after")}</span>
        {pick("count", a.count, [2, 3, 5, 8, 10], (n) => L(`${n} כשלונות`, `${n} failures`))}
        <span>{L("בתוך", "within")}</span>
        {pick("windowMin", a.windowMin, [15, 30, 60, 120, 360], (n) => (n >= 60 && n % 60 === 0 ? L(`${n / 60} שעות`, `${n / 60} h`) : L(`${n} דק׳`, `${n} min`)))}
        <span>{L("או אותו ספק כך ברצף.", "or the same provider in a row.")}</span>
      </div>
      <p className="small muted" dir="auto">{L("הערוץ נקרא רק כש-Claude בשיחה פעילה או כשמשימה מתוזמנת בודקת אותו; אין בו התראת דחיפה לטלפון.", "The channel is read only while Claude is in an active session or a scheduled task checks it; it does not send a phone push.")}</p>
    </div>
  );
}

/**
 * "Morning pass" (lead-morning.ts): once a day at the set time the lead looks at the board and proposes re-ordering,
 * splitting and closing as approval cards in the lead chat. Proposals only; off by default. Same route in remote.
 */
function LeadMorningCard({ s, put }: { s: InboxState; put: (body: Record<string, unknown>) => void }) {
  const m = leadMorningSettings(s.settings.leadMorning);
  const set = (v: Record<string, unknown>) => put({ leadMorning: v });
  return (
    <div className="stack tinbox-lead-morning">
      <div className="row">
        <h3 className="grow">☀ {L("סבב בוקר של המנהל", "Morning pass")}</h3>
        <label className="row small"><input type="checkbox" role="switch" checked={m.on} onChange={(e) => set({ on: e.target.checked })} /> {L("פעיל", "On")}</label>
      </div>
      <p className="small muted" dir="auto">{L("פעם ביום המנהל עובר על הלוח ומציע: לסדר מחדש לפי סדר הקטגוריות, לפצל משימה גדולה, לסגור כפילות או משימה שמחכה שבועות. הכול הצעות בכרטיסי אישור בשיחת הניהול; שום דבר לא קורה בלי אישור שלך, והתשובות (אשר / דחה / אחר כך) נשמרות רק במחשב כדי שלא ישאל שוב אותו דבר.", "Once a day the lead looks at the board and proposes: re-order by the category order, split a big task, close a duplicate or a task that has waited for weeks. They are approval cards in the lead chat; nothing happens without your approval, and your answers (approve / reject / later) are kept only on this PC so the same thing is not asked twice.")}</p>
      <label className="row small">
        <span>{L("שעה", "Time")}</span>
        <input type="time" value={m.time} disabled={!m.on} aria-label={L("שעת הסבב", "Time of the pass")} onChange={(e) => e.target.value && set({ time: e.target.value })} />
      </label>
    </div>
  );
}

function FailoverSettingsCard({ s, put }: { s: InboxState; put: (body: Record<string, unknown>) => void }) {
  const f = { ...FAILOVER_DEFAULTS, ...s.settings.failover };
  /** The hours field as typed (before it is saved on blur), so the preview follows each key. */
  const [staleDraft, setStaleDraft] = useState<string | undefined>(undefined);
  const staleHours = staleRunHours(staleDraft === undefined ? s.settings.moveStaleHours : Math.floor(Number(staleDraft) || 0));
  const chain = staleChainOf(s.settings.staleChain, f.code);
  const set = (v: Record<string, unknown>) => put({ failover: v });
  const order = (kind: "code" | "research") => {
    const list = cleanFailoverOrder(kind, f[kind]);
    const move = (i: number, by: -1 | 1) => {
      const next = [...list];
      [next[i], next[i + by]] = [next[i + by]!, next[i]!];
      set({ [kind]: next });
    };
    return (
      <div className="stack">
        <span className="small muted">{kind === "code" ? L("סדר למשימות קוד", "Order for code tasks") : L("סדר למשימות מחקר", "Order for research tasks")}</span>
        <ol className="small stack tinbox-fo-order" aria-label={kind === "code" ? L("סדר למשימות קוד", "Order for code tasks") : L("סדר למשימות מחקר", "Order for research tasks")}>
          {list.map((x, i) => (
            <li key={x} className="row tinbox-fo-item">
              <span className="mono">{i + 1}.</span>
              <span className="grow" dir="auto">{TARGET_NAME[x]()}</span>
              <button type="button" className="chip-text" disabled={!f.enabled || i === 0} onClick={() => move(i, -1)} aria-label={L(`העבר למעלה: ${x}`, `Move up: ${x}`)}>▲</button>
              <button type="button" className="chip-text" disabled={!f.enabled || i === list.length - 1} onClick={() => move(i, 1)} aria-label={L(`העבר למטה: ${x}`, `Move down: ${x}`)}>▼</button>
            </li>
          ))}
        </ol>
      </div>
    );
  };
  return (
    <div className="stack tinbox-failover">
      <div className="row">
        <h3 className="grow">↪ {L("כשנגמרת מכסה", "When a quota runs out")}</h3>
        <label className="row small"><input type="checkbox" role="switch" checked={f.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> {L("פעיל", "On")}</label>
      </div>
      <p className="small muted">{L("משימה שממתינה למבצע שנגמרה לו המכסה (נגמרה, הגיעה לסף, הגבלת קצב, צינון) עוברת למבצע הבא בסדר שיש לו מכסה עכשיו, ורצה שם לפי הכללים הרגילים. משימה שכבר רצה לא זזה. כשהמכסה חוזרת, משימות חדשות הולכות שוב למבצע הראשון.", "A task waiting on an executor that ran out of quota (used up, at its cap, rate-limited, cooling down) moves to the next executor in the order that has quota now, and runs there by the usual rules. A running task never moves. When the quota is back, new tasks go to the first executor again.")}</p>
      <label className="row wrap small">
        <input type="checkbox" role="switch" checked={f.moveManual} disabled={!f.enabled} onChange={(e) => set({ moveManual: e.target.checked })} />
        <span className="grow">{L("להעביר גם משימות שבחרתי להן מבצע (כבוי: המחשב שואל)", "Move my tasks too (ones I gave an executor by hand; off: the PC asks)")}</span>
      </label>
      <label className="row wrap small">
        <input type="checkbox" role="switch" checked={f.askFirst !== false} disabled={!f.enabled} onChange={(e) => set({ askFirst: e.target.checked })} />
        <span className="grow">{L("לשאול אותי בצ'אט הראשי לפני העברת משימות מספק תקוע (כבוי: מעבירים אוטומטית)", "Ask me in the lead chat before moving tasks off a stuck provider (off: move automatically)")}</span>
      </label>
      {order("code")}
      {order("research")}
      {/* A limit hit in the middle of work (limit-fallback.ts): who waits for a reset, and until when. */}
      <span className="small muted">{L("ספקים שמחכים לאיפוס אחרי שהגיעו למגבלה", "Providers waiting for a reset after hitting a limit")}</span>
      <LimitWaiting limits={s.limits} />
      <p className="small muted">🔒 {L("תמיד: משימה עם מידע רגיש לא עוברת לריליי או לשירות שעשוי לאמן; משימת אבטחה רק ל-Antigravity; משימת L לא עוברת ל-OpenCode Go; שום מעבר לא עולה כסף מעבר למה שכבר משולם.", "Always: a task with sensitive content never moves to a relay or a service that may train; a security task only to Antigravity; an L task never to OpenCode Go; no move ever costs more than you already pay.")}</p>
      <label className="row wrap small tinbox-stale-set">
        <span className="grow">{L("להעביר משימות שמחכות ל-Run יותר מדי (שעות, 0 = כבוי)", "Move tasks that wait for Run too long (hours, 0 = off)")}</span>
        <input type="number" inputMode="numeric" min={0} max={168} step={1} style={{ width: "5rem" }} defaultValue={s.settings.moveStaleHours ?? 12} key={s.settings.moveStaleHours ?? 12}
          aria-label={L("שעות המתנה ל-Run", "Hours waiting for Run")}
          onChange={(e) => setStaleDraft(e.target.value)}
          onBlur={(e) => { const n = Math.min(168, Math.max(0, Math.floor(Number(e.target.value) || 0))); setStaleDraft(undefined); if (n !== (s.settings.moveStaleHours ?? 12)) put({ moveStaleHours: n }); }} />
      </label>
      {/* The backup chain (reorderable) and a live preview of the history line the move writes (the same text: staleMoveLine). */}
      <StaleChainList chain={chain} disabled={staleHours <= 0} onChange={(next) => put({ staleChain: next })} />
      <p className="small muted tinbox-stale-preview" dir="auto">
        {staleHours <= 0 ? L("כבוי: משימות מחכות ל-Run בלי הגבלה.", "Off: tasks wait for Run with no limit.")
          : <>{L("שורת ההיסטוריה", "History line")}: <bdi dir="ltr" className="mono">{staleMoveLine(staleHours, chain[0]!)}</bdi></>}
      </p>
      <p className="small muted">{L("אחרי הזמן הזה משימה של Antigravity עוברת לצעד הראשון בשרשרת שיכול לקחת אותה (בלי התראה); אם אף סוכן לא יכול, היא נשלחת פעם אחת ל-Claude בערוץ המנהל. משימות עם מידע פרטי או אבטחה הולכות רק ל-Claude; Antigravity לא מתחיל בלי הלחיצה שלך.", "After this time an Antigravity task moves to the first step in the chain that can take it (no notification); if no agent can, it is sent once to Claude in the lead channel. Private and security tasks go only to Claude; Antigravity never starts without your tap.")}</p>
      <label className="row wrap small tinbox-handoff-set">
        <span className="grow">{L("חשיבה של המודל המקומי בעבודה עצמית", "Local model reasoning in self-work runs")}</span>
        <select value={s.settings.localThinking ?? "low"} onChange={(e) => put({ localThinking: e.target.value })} aria-label={L("חשיבה של המודל המקומי בעבודה עצמית", "Local model reasoning in self-work runs")}>
          <option value="low">{L("נמוכה (ברירת מחדל)", "Low (default)")}</option>
          <option value="high">{L("גבוהה", "High")}</option>
          <option value="">{L("של המודל", "The model's own")}</option>
        </select>
      </label>
      <label className="row wrap small tinbox-handoff-set">
        <input type="checkbox" role="switch" checked={s.settings.handoff !== false} onChange={(e) => put({ handoff: e.target.checked })} />
        <span className="grow">{L("להעביר עבודה חלקית לסוכן הבא", "Hand partial work to the next agent")}</span>
      </label>
      <p className="small muted">{L("ריצה שנעצרה באמצע (או נכשלה אחרי שינויים או דוח מועיל) עוברת לסוכן הבא בסדר עם פתק: מה נעשה, מה נשאר, מה השתבש, ומאיזה ענף להמשיך. שארית קטנה למודל המקומי או ל-OpenCode Go החינמי, גדולה ל-Antigravity או GhostCLI; לא לאותו סוכן אחרי שתי עצירות ברצף.", "A run that stopped part way (or failed after changes or a useful report) goes to the next agent in the order with a note: what was done, what is left, what went wrong and the branch to continue from. A small leftover goes to the local model or free OpenCode Go, a bigger one to Antigravity or GhostCLI; never the same agent after two stops in a row.")}</p>
      <label className="row wrap small tinbox-handoff-set">
        <input type="checkbox" role="switch" checked={s.settings.autoDesign !== false} onChange={(e) => put({ autoDesign: e.target.checked })} />
        <span className="grow">{L("שינוי במסך פותח משימת עיצוב", "A screen change opens a design task")}</span>
      </label>
      <p className="small muted">{L("כשמשימה או קומיט משנים מסך (דפים, רכיבים או CSS), נפתחת משימת עיצוב אחת לכל מסך ביום, לסוכן עיצוב שאינו Claude (Antigravity או סוכן עיצוב של Gemini). שינויים מאחורי הקלעים (בדיקות, לוגיקה, שרת) לא פותחים משימה.", "When a task or a commit changes a screen (pages, components or CSS), one design task a day per screen opens for a design agent that is not Claude (Antigravity or a Gemini design agent). Behind-the-scenes changes (tests, logic, server) open none.")}</p>
    </div>
  );
}

/**
 * Settings → Task inbox (packages/core/src/inbox-runner.ts): on/off (the kill switch also stops fetching), the project
 * and its inbox branch, how often to look, the daily limit for Antigravity (default 10) and the minutes per task, the
 * model inside Antigravity (empty: Gemini's default), who does each kind of task, what KesherAI may push, the paths and
 * commands, the secrets scan, "not while the PC is busy" and the quota failover. Antigravity runs only on the user's Run: the automatic
 * mode stays locked. Works from the phone too, except choosing the project folder.
 */
export function TaskInboxSection() {
  const [s, setS] = useState<InboxState | null>(null);
  const [repo, setRepo] = useState("");
  const load = () =>
    void api<InboxState>(inboxSummaryPath()).then((x) => {
      setS((old) => keepIfSame(old, x));
      setRepo((r) => r || x.settings.repo || "");
    }, () => undefined);
  useEffect(() => {
    load();
  }, []);
  if (!s) return null;
  const c = s.settings;
  const put = (body: Record<string, unknown>) => void api<InboxState>("/api/task-inbox/settings", { method: "PUT", body }).then(setS, (e) => toast((e as Error).message));
  const num = (key: string, value: number, options: number[], suffix: string) => (
    <select value={value} onChange={(e) => put({ [key]: Number(e.target.value) })}>
      {[...new Set([...options, value])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n} {suffix}</option>)}
    </select>
  );
  const check = (key: "notWhileGame" | "notWhileEditor", he: string, en: string) => (
    <label className="row small"><input type="checkbox" checked={c[key]} onChange={(e) => put({ [key]: e.target.checked })} /> {L(he, en)}</label>
  );
  return (
    <section className="card stack tinbox tinbox-settings" id="task-inbox">
      <div className="row">
        <h2 className="grow">📥 {L("תיבת משימות", "Task inbox")}</h2>
        <label className="row small"><input type="checkbox" checked={c.enabled} onChange={(e) => put({ enabled: e.target.checked })} /> {L("פעילה", "On")}</label>
      </div>
      <p className="muted">{L(`Claude כותב משימות לענף ${c.branch}. KesherAI מושך אותן, מריץ, בודק, ומחזיר ענף לבדיקה של Claude.`, `Claude writes tasks to the ${c.branch} branch. KesherAI fetches them, runs them, checks the work, and returns a branch for Claude to review.`)}</p>

      <h3>{L("הפרויקט", "The project")}</h3>
      <label className="stack">
        <span className="small muted">{L("תיקיית הפרויקט (git, עם origin ב-GitHub)", "Project folder (git, with an origin on GitHub)")}</span>
        <div className="row">
          <input className="grow" dir="ltr" value={repo} disabled={isRemote()} onChange={(e) => setRepo(e.target.value)} aria-label={L("תיקיית הפרויקט", "Project folder")} />
          <Button disabled={isRemote() || repo.trim() === (c.repo ?? "")} onClick={() => put({ repo: repo.trim() })}>{L("שמור", "Save")}</Button>
        </div>
        {isRemote() && <span className="small muted">{L("את התיקייה בוחרים במחשב עצמו.", "The folder is chosen on the computer itself.")}</span>}
      </label>

      <h3>{L("התיבה", "The inbox")}</h3>
      <label className="row wrap small"><span className="grow">{L("בדיקת משימות חדשות", "Look for new tasks")}</span>{num("fetchMinutes", c.fetchMinutes, [1, 5, 10, 15, 30, 60], L("דק׳", "min"))}</label>
      <label className="row wrap small"><span className="grow">{L(`סף יומי ל-Antigravity (היום ${s.today.used})`, `Daily limit for Antigravity (today ${s.today.used})`)}</span>{num("dailyCap", c.dailyCap, [3, 5, 10, 15, 20, 30], "")}</label>
      <label className="row wrap small"><span className="grow">{L("לעצור כשכלום לא משתנה במשך", "Stop when nothing changes for")}</span>{num("stallMinutes", c.stallMinutes ?? 10, [3, 5, 10, 15, 20, 30, 60], L("דק׳", "min"))}</label>
      <label className="row wrap small"><span className="grow">{L("תקציב בקשות למשימה", "Request budget per task")}</span>{num("maxRequests", c.maxRequests ?? 80, [20, 40, 80, 120, 200, 400], "")}</label>
      <label className="row wrap small"><span className="grow">{L("לעצור משימה תקועה אחרי (0 = כבוי)", "Stop a hung task after (0 = off)")}</span>{num("hangMinutes", c.hangMinutes ?? 45, [0, 15, 30, 45, 60, 120, 240], L("דק׳", "min"))}</label>
      <p className="small muted">{L(`משימה ממשיכה כל עוד יש התקדמות (קובץ ששונה או צעד חדש). תקרת בטיחות: ${Math.max(c.maxMinutes, 120)} דק׳. עצירה בלי התקדמות שומרת את העבודה כענף חלקי, והניסיון הבא ממשיך ממנו.`, `A task keeps going while it makes progress (a changed file or a new step). Safety limit: ${Math.max(c.maxMinutes, 120)} min. A stop keeps the work as a partial branch, and the next attempt continues from it.`)}</p>
      <label className="row small">
        <input type="checkbox" checked={c.loop !== false} onChange={(e) => put({ loop: e.target.checked })} />
        <span>
          <b>{L("להשאיר את לולאת העבודה פועלת", "Keep the work loop running")}</b>
          <br />
          <span className="muted">{L("כל 5 דק׳: משימות ממחקרים ומ-docs/research/BACKLOG.md ממלאות את התורים (עד 3 בכל תור), שאלה \"להריץ את מה לחקור הבא?\" כשהרשימה ריקה (פעם ביום), עצירה עד שהמכסה מתאפסת, וסיכום לטלפון ב-21:00. משימות Antigravity ממתינות ללחיצת Run/Start שלך (הטלפון והמחשב שואלים); מחקר במפתח Gemini החינמי ומשימות OpenCode Go ומקומיות רצים מעצמם.", "Every 5 min: tasks from research reports and docs/research/BACKLOG.md fill the lines (up to 3 each), \"Run what to research next?\" when the list is empty (once a day), a pause until the quota resets, and a summary on the phone at 21:00. Antigravity tasks wait for your Run/Start tap (the phone and the PC ask); Gemini-key research and OpenCode Go/local tasks run by themselves.")}</span>
        </span>
      </label>
      <label className="row small">
        <input type="checkbox" checked={c.feeder === true && c.loop !== false} disabled={c.loop === false} onChange={(e) => put({ feeder: e.target.checked })} />
        <span>
          <b>{L("להזין את הסוכנים מרשימת העבודה", "Feed the agents from the work list")}</b>
          <br />
          <span className="muted">{L("כל 5 דק׳, כשל-Codex, ל-GhostCLI או ל-Claude Code יש מקום, נוספת להם משימה מ-docs/READY_TASKS.md או מ-docs/WORK_LIST.md, והם מתחילים אותה לבד (עד 200 ביום). בלי Antigravity ובלי מודלים מקומיים; נושאי אבטחה ומידע פרטי רק ל-Claude Code. פועל רק כשלולאת העבודה פועלת.", "Every 5 min, when Codex, GhostCLI or Claude Code has room, it gets a task from docs/READY_TASKS.md or docs/WORK_LIST.md and starts it by itself (up to 200 a day). No Antigravity and no local models; security and private data go only to Claude Code. Works only while the work loop is on.")}</span>
        </span>
      </label>
      <p className="small">
        <b>{L("ניקוי אוטומטי של worktrees וענפים (פועל תמיד)", "Worktrees and branches are cleaned up automatically (always on)")}</b>
        <span className="muted"> {L("כשהמחשב פנוי (בלי משימה רצה ובלי משחק): מסיר עותקי עבודה שכבר מוזגו ל-main, ריצות ריקות וכפילויות זהות. עבודה שכבר נמצאת בענף העבודה הנוכחי נחשבת ממוזגת. כשמשימה נגמרת, או כשהמקום אוזל, נמחקות רק תיקיות שנבנות מחדש (node_modules, תוצרי בנייה). אף פעם לא קוד, עבודה שלא נשמרה או תיקייה של משימה שרצה.", "While the PC is idle (no task running, no game): removes work folders already merged into main or the current work branch, empty runs and exact duplicates. When a task ends, or space runs low, only rebuildable folders (node_modules, build output) go. Never source, unsaved work or a running task's folder.")}</span>
        {s.cleanup ? <span className="muted"> {L(`ניקוי אחרון: ${s.cleanup.removed} הוסרו (מוזגו ${s.cleanup.merged}, ריקות ${s.cleanup.empty}, כפילויות ${s.cleanup.duplicate}), ${s.cleanup.kept} נשארו, ${new Date(s.cleanup.at).toLocaleString()}.`, `Last cleanup: ${s.cleanup.removed} removed (merged ${s.cleanup.merged}, empty ${s.cleanup.empty}, duplicate ${s.cleanup.duplicate}), ${s.cleanup.kept} kept, ${new Date(s.cleanup.at).toLocaleString()}.`)}</span> : null}
      </p>
      {s.cleanupPaused ? <CleanupPausedNote /> : null}
      <WorktreeCleanupButtons />
      <label className="row small">
        <input type="checkbox" checked={c.batchApi === true} onChange={(e) => put({ batchApi: e.target.checked })} />
        <span>
          <b>{L("מחקר לילי דרך Batch API (חצי מחיר)", "Night research through the Batch API (half price)")}</b>
          <br />
          <span className="muted">{L("משימות מחקר בלי תוכן רגיש נשלחות יחד ל-Batch של Anthropic או Gemini, והתשובות נאספות בתוך יום. עולה כסף ב-API וצריך מפתח בתשלום בחיבור. כבוי כברירת מחדל.", "Research tasks without sensitive content go together to the Anthropic or Gemini batch, answers are collected within a day. Spends API money and needs a paid key in that connection. Off by default.")}</span>
          {s.batch ? <span className="muted"> {L(`פתוחים: ${s.batch.open} (${s.batch.tasks} משימות) · נחסך כ-$${s.batch.batchSavedUsd.toFixed(2)}`, `Open: ${s.batch.open} (${s.batch.tasks} tasks) · saved about $${s.batch.batchSavedUsd.toFixed(2)}`)}</span> : null}
        </span>
      </label>
      <label className="row small">
        <input type="checkbox" checked={c.leadAutoResume === true} onChange={(e) => put({ leadAutoResume: e.target.checked })} />
        <span>
          <b>{L("להחזיר את שיחת הניהול אחרי הפעלה מחדש", "Bring the lead session back after a restart")}</b>
          <br />
          <span className="muted">{L("אם שיחת הניהול עבדה לפני ש-KesherAI הופעל מחדש ולא חזרה תוך 10 דקות, KesherAI מפעיל אותה שוב כריצת Claude Code ברקע, עד שעתיים, על המנוי שלך.", "If the lead session was working before KesherAI restarted and is not back within 10 minutes, KesherAI starts it again as a background Claude Code run, up to two hours, on your plan.")}</span>
        </span>
      </label>
      <label className="row small">
        <input type="checkbox" checked={c.nightSelfCheck !== false} onChange={(e) => put({ nightSelfCheck: e.target.checked })} />
        <span>
          <b>{L("בדיקה עצמית בלילה", "Night self-check")}</b>
          <br />
          <span className="muted">{L("בין 23:00 ל-08:00, כל 20 דקות, בלי מודל: מפעיל משימה ממתינה ב-Claude Code פנוי, מעביר משימות תקועות, מריץ שוב משימה שנכשלה על אישור בדיקה ומחזיר משימות שנעלמו. סיכום קצר זמין ל-Claude ב-kesher_night_report.", "Between 23:00 and 08:00, every 20 minutes, no model: starts a waiting task on an idle Claude Code, moves stuck tasks, re-runs a task that failed on a test approval and restores tasks that vanished. A short summary is available to Claude in kesher_night_report.")}</span>
        </span>
      </label>
      <p className="small muted">{L('"כבה" עוצר גם את המשיכה מ-GitHub, מיד.', '"Off" also stops fetching from GitHub, at once.')}</p>

      <h3>✦ Antigravity</h3>
      <p className="small"><b>{L("משימה נקייה מתחילה לבד", "A clean task starts by itself")}</b><br /><span className="muted">{L('משימה מקובץ שאינה רגישה או פרטית מתחילה בלי "הפעל", אחת בכל פעם. משימה רגישה או פרטית, או הודעה מצ\'אט, מחכה ללחיצה שלך. כשהמכסה נגמרת היא עוברת ל-GhostCLI.', "A task from a file that is not sensitive or private starts without Run, one at a time. A sensitive or private task, or a chat message, waits for your tap. Out of quota, it goes to GhostCLI.")}</span></p>
      <label className="row wrap small">
        <span className="grow">{L("מודל (ריק: ברירת המחדל של Gemini)", "Model (empty: Gemini's default)")}</span>
        <input dir="ltr" defaultValue={c.model} placeholder="Gemini" maxLength={80} onBlur={(e) => e.target.value.trim() !== c.model && put({ model: e.target.value.trim() })} aria-label={L("מודל", "Model")} />
      </label>

      <OpencodeSettings s={s} put={put} />

      <GhostcliSettings s={s} put={put} />
      <GeminiCodeSettings s={s} put={put} />
      <GeminiChatSettings s={s} put={put} />

      <GhostCliHours s={s} put={put} />
      <GhostCliTrialCard s={s} />

      <ClaudeSettingsCard s={s} put={put} />
      <CodexCard s={s} put={put} />

      <DispatcherCard s={s} put={put} />
      <GeminiReaderCard />
      <FailoverSettingsCard s={s} put={put} />
      <LeadAlertsCard s={s} put={put} />
      <LeadMorningCard s={s} put={put} />

      <h3>{L("מבצע לכל סוג משימה", "Who does each kind of task")}</h3>
      <div className="small stack">
        <span><span className="tinbox-ex local">{L("◆ מודל מקומי", "◆ Local model")}</span> {L("עבודה עצמית לוקחת אותן מלוח המשימות כשהמחשב פנוי.", "Self-work takes them from the task board when the PC is free.")}</span>
        <span><span className="tinbox-ex agy">✦ Antigravity</span> {L('רק ב"הפעל".', "Only on Run.")}</span>
        <span><span className="tinbox-ex ocgo">◈ OpenCode Go</span> {L("רץ לבד, משימות קוד קטנות ובינוניות כש-Antigravity נגמר.", "Runs by itself: small and medium code tasks while Antigravity is out.")}</span>
        <span><span className="tinbox-ex gcli">👻 GhostCLI</span> {L("רץ לבד: קוד ומחקר בלי מידע רגיש, עם הסף שלו.", "Runs by itself: code and research without sensitive content, with its own limit.")}</span>
        <span><span className="tinbox-ex claude">✳ Claude Code</span> {L('רק משימות שנשלחו אליו, ב"הפעל" (ברירת מחדל), עם המנוי שלך.', "Only tasks sent to it, on Run (default), with your subscription.")}</span>
        <span><span className="tinbox-ex ocgo">◎ Codex</span> {L("רק משימות שנשלחו אליו, לבד, עם ChatGPT שלך; בלי מידע רגיש. כבוי עד שתפעיל.", "Only tasks sent to it, by itself, with your ChatGPT; no sensitive content. Off until you turn it on.")}</span>
        <span><span className="tinbox-ex opus">{L("✷ סוכן Opus", "✷ Opus agent")}</span> {L("של Claude, לא רץ במחשב. Claude מחליט.", "Claude's own, not on this PC. Claude decides.")}</span>
      </div>

      <h3>Git</h3>
      <p className="small">{L(`KesherAI דוחף רק ענפי agy/*, ocgo/*, gcli/*, claude/* ו-codex/* ואת ${c.branch}.`, `KesherAI pushes only agy/*, ocgo/*, gcli/*, claude/* and codex/* branches and ${c.branch}.`)}</p>
      <p className="small">✕ {L("אף פעם לא: main, תגיות, מחיקת ענפים, force push.", "Never: main, tags, deleting branches, force push.")}</p>
      <p className="small">✕ {L("לסוכן עצמו אין הרשאת push: רק KesherAI, אחרי הבדיקות.", "The agent itself cannot push: only KesherAI, after its checks.")}</p>

      <h3>{L("נתיבים ופקודות", "Paths and commands")}</h3>
      <ListBox label={L("מותר (שורה לכל נתיב)", "Allowed (one path per line)")} value={c.allowedPaths} onSave={(v) => put({ allowedPaths: v })} />
      <ListBox label={L("אסור", "Forbidden")} value={c.forbiddenPaths} onSave={(v) => put({ forbiddenPaths: v })} />
      <ListBox label={L("פקודות שהסוכן מריץ בלי לשאול (והיחידות ש-KesherAI מריץ כבדיקה)", "Commands the agent runs without asking (and the only ones KesherAI runs as a check)")} value={c.commands} onSave={(v) => put({ commands: v })} />
      <BaseCheckRow value={c.baseCheck} detected={s.detectedCheck ?? ""} save={(v) => put({ baseCheck: v })} />
      <label className="row small"><input type="checkbox" checked disabled /> {L("סריקת סודות ופרטיות לפני כל קומיט (תמיד)", "Secrets and privacy scan before every commit (always)")}</label>

      <AgentOverlayToggle />
      <h3>{L("לא כשהמחשב עסוק", "Not while the PC is busy")}</h3>
      {check("notWhileGame", `לא בזמן משחק${s.busy.games ? ` (מזהה ${s.busy.games} משחקים מותקנים)` : ""}`, `Not while a game runs${s.busy.games ? ` (${s.busy.games} installed games found)` : ""}`)}
      {check("notWhileEditor", "לא כש-Unreal, Unity, Godot או Blender פתוחים", "Not while Unreal, Unity, Godot or Blender is open")}
      <label className="row small">
        <input type="checkbox" checked={c.gpuBusyPercent > 0} onChange={(e) => put({ gpuBusyPercent: e.target.checked ? 40 : 0 })} />
        {L("לא כשכרטיס המסך מעל", "Not while the graphics card is above")} {c.gpuBusyPercent > 0 ? num("gpuBusyPercent", c.gpuBusyPercent, [20, 30, 40, 50, 60, 80], "%") : "40%"} {L("במשך 2 דק׳", "for 2 min")}
      </label>
      <h3>{L("שעות עבודה אוטונומית", "Autonomous work hours")}</h3>
      <p className="small muted">{L("השעות הן למודלים שרצים על המחשב הזה (כרטיס מסך או מעבד): לבדם הם מתחילים רק בחלון הזה, לפי שעון המחשב. מבצעים בענן (Claude Code, Codex, GhostCLI, Gemini), מזין המשימות ולולאת המחקר מתחילים בכל שעה. פתיחת PR, מיזוג ושחרור עצמי עדיין רק בחלון. משימה שאתה מריץ ידנית תמיד מותרת.", "The hours are for models that run on this computer (GPU or CPU): by themselves they start only in this window, by the PC's clock. Cloud executors (Claude Code, Codex, GhostCLI, Gemini), the work feeder and the research loop start at any hour. Opening PRs, merging and self-release still happen only in the window. A task you run by hand is always allowed.")}</p>
      <WeeklyScheduleEditor value={c.autonomousHours} masterLabel={L("רק בשעות האלה", "Only in these hours")} onChange={(next) => put({ autonomousHours: next })} />
      <StuckStopRow value={c.stuckStop} save={put} />
      <p className={`small ${s.busy.free ? "" : "tinbox-err"}`}>● {s.busy.free ? L("עכשיו: פנוי.", "Now: free.") : L("עכשיו: עסוק.", "Now: busy.")} {s.busy.reasons.join(", ")}{s.busy.gpu !== undefined ? ` GPU ${s.busy.gpu}%` : ""}</p>
    </section>
  );
}

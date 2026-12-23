import { useState } from "react";
import { CODEX_EFFORTS, CODEX_MAX_PARALLEL, CODEX_MODELS, codexSettingsOf, type CodexEffort, type CodexState, type InboxState } from "@kesher/shared";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { codexHead, codexTrialNumbers, type CodexTrialNumbers } from "./codex-trial";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** A time in the user's locale (the clock today, the day with it otherwise). */
function when(ms: number): string {
  const d = new Date(ms);
  const opts: Intl.DateTimeFormatOptions = new Date().toDateString() === d.toDateString() ? { hour: "2-digit", minute: "2-digit", hour12: false } : { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false };
  return d.toLocaleString(getLocale() === "he" ? "he-IL" : "en-GB", opts);
}

/** One line of the trial's numbers: done of tasks, the success on Codex's side, and what was not counted. */
function trialLine(n: CodexTrialNumbers): string {
  return L(
    `${n.done} מתוך ${n.tasks} משימות הושלמו${n.pct !== undefined ? ` · הצלחה בצד של Codex: ${n.pct}%` : ""} · ${n.theirs} נכשלו אצל Codex · ${n.stopped} נעצרו על ידי KesherAI או על ידך (לא נספרות)`,
    `${n.done} of ${n.tasks} tasks done${n.pct !== undefined ? ` · Codex's side: ${n.pct}%` : ""} · ${n.theirs} failed on Codex's side · ${n.stopped} stopped by KesherAI or you (not counted)`,
  );
}

/**
 * Settings → Task inbox → Codex (the ChatGPT Plus trial, 14.12): OpenAI Codex CLI on this PC with Roee's ChatGPT plan,
 * off by default. Shows whether it is installed and signed in with ChatGPT (never an API key), on/off, the daily limit
 * with today's count, the model (empty: Codex's default) and "take heavy tasks"; then the trial's numbers per task
 * (only failures on Codex's side count). Works from the phone (390 px: everything wraps).
 *
 * @param p - The inbox's state and the settings writer.
 */
export function CodexCard({ s, put }: { s: InboxState; put: (body: Record<string, unknown>) => void }) {
  const [checked, setChecked] = useState<CodexState | undefined>();
  const [busy, setBusy] = useState(false);
  const st = checked && (!s.codex?.checkedAt || (checked.checkedAt ?? 0) >= s.codex.checkedAt) ? checked : s.codex;
  if (!st) return null;
  const c = codexSettingsOf(s.settings.codex);
  const set = (v: Record<string, unknown>) => put({ codex: v });
  const head = codexHead(st, c.enabled, c.dailyCap, Date.now());
  const check = () => {
    setBusy(true);
    void api<CodexState>("/api/task-inbox/codex/check", { method: "POST" }).then(setChecked, (e) => toast((e as Error).message)).finally(() => setBusy(false));
  };
  const headText: Record<NonNullable<typeof head>, [string, string, string]> = {
    "not-installed": ["Codex לא מותקן במחשב. התקנה: npm i -g @openai/codex (הורדה, באישורך).", "Codex is not installed on this PC. Install: npm i -g @openai/codex (a download, your call).", "tinbox-err"],
    "signed-out": ["Codex לא מחובר: הרץ codex login והתחבר עם ChatGPT.", "Codex is not signed in: run codex login and sign in with ChatGPT.", "tinbox-err"],
    "api-key": ["Codex מחובר במפתח API: לא בשימוש. התחבר עם ChatGPT (codex logout, ואז codex login).", "Codex is signed in with an API key: not used. Sign in with ChatGPT (codex logout, then codex login).", "tinbox-err"],
    "unknown-login": ["לא ברור איך Codex מחובר: התחבר עם ChatGPT.", "Codex's sign-in method is not clear: sign in with ChatGPT.", "tinbox-err"],
    off: ["מותקן ומחובר עם ChatGPT. כבוי: שום משימה לא רצה עד שתפעיל.", "Installed and signed in with ChatGPT. Off: no task runs until you turn it on.", "muted"],
    limit: [`הגיע למגבלת השימוש; חוזר ב-${st.until ? when(st.until) : "?"}.`, `Usage limit reached; back at ${st.until ? when(st.until) : "?"}.`, "tinbox-err"],
    cap: [`הגיע לסף היומי (${c.dailyCap}).`, `Today's limit (${c.dailyCap}) is reached.`, "tinbox-err"],
    ready: ["מוכן: משימות שנשלחות ל-Codex רצות לבד.", "Ready: tasks given to Codex run by themselves.", ""],
    running: ["רץ עכשיו משימה.", "Running a task now.", ""],
  };
  const h = head ? headText[head] : undefined;
  const n = codexTrialNumbers(st);
  return (
    <div className="stack tinbox-codex">
      <div className="row wrap">
        <h3 className="grow">◎ Codex</h3>
        {st.installed && st.version && <span className="small muted" dir="ltr">v{st.version}</span>}
        <label className="row small"><input type="checkbox" checked={c.enabled} disabled={!st.installed} onChange={(e) => set({ enabled: e.target.checked })} /> {L("פעיל", "On")}</label>
      </div>
      <p className="small muted">{L("ניסיון ChatGPT Plus (מ-14.12): משימות קוד בלי מידע רגיש רצות ב-Codex במחשב, עם החשבון שלך. ChatGPT עלול ללמוד מהן אם \"שיפור המודל לכולם\" פעיל, לכן רק משימות שמותר לשלוח לשירות כזה. העבודה בענף codex/*, אף פעם לא ב-main.", "ChatGPT Plus trial (from 14.12): code tasks without sensitive content run in Codex on this PC, with your account. ChatGPT may train on them while \"Improve the model for everyone\" is on, so only tasks that may go to such a service. Work goes to a codex/* branch, never main.")}</p>
      {h && <p className={`small ${h[2]}`} dir="auto">{L(h[0], h[1])}</p>}
      {st.blocked && head === "ready" && <p className="small tinbox-err" dir="auto">⏸ {st.blocked.why}</p>}
      <button type="button" className="chip-text" disabled={busy} onClick={check}>{busy ? L("בודק…", "Checking…") : L("בדוק שוב", "Check again")}</button>
      <label className="row wrap small">
        <span className="grow">{L(`סף יומי (היום ${st.used})`, `Daily limit (today ${st.used})`)}</span>
        <select value={c.dailyCap} disabled={!c.enabled} onChange={(e) => set({ dailyCap: Number(e.target.value) })} aria-label={L("סף יומי ל-Codex", "Codex daily limit")}>
          {[...new Set([10, 20, 50, 100, 200, 300, 500, 1000, c.dailyCap])].sort((a, b) => a - b).map((x) => <option key={x} value={x}>{x}</option>)}
        </select>
      </label>
      <label className="row wrap small">
        <span className="grow">{L("משימות במקביל (אחת בכל פעם לשעה אחרי שגיאת עומס)", "Tasks at once (one at a time for an hour after a too-many-requests answer)")}</span>
        <select value={c.parallel} disabled={!c.enabled} onChange={(e) => set({ parallel: Number(e.target.value) })} aria-label={L("משימות Codex במקביל", "Codex tasks at once")}>
          {Array.from({ length: CODEX_MAX_PARALLEL }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </label>
      {c.parallel > 3 && <p className="small warn">{L("כל משימה מריצה גם בדיקות במחשב הזה: הרבה במקביל מעמיסות אותו, וגומרות את המכסה מהר.", "Each task also runs checks on this PC: many at once load it, and use the plan's quota faster.")}</p>}
      <label className="row wrap small">
        <input type="checkbox" checked={c.pull} disabled={!c.enabled} onChange={(e) => set({ pull: e.target.checked })} />
        <span className="grow">{L("לוקח משימות מהתור לבד, לפי סדר הקטגוריות (רק קוד, בלי אבטחה ובלי תוכן רגיש)", "Takes tasks from the queue by itself, in category order (code only, no security or sensitive content)")}</span>
      </label>
      <label className="row wrap small">
        <input type="checkbox" checked={c.takeHeavy} disabled={!c.enabled} onChange={(e) => set({ takeHeavy: e.target.checked })} />
        <span className="grow">{L("לקחת גם משימות כבדות (L); כבוי: משימה גדולה עוברת ל-Claude", "Take heavy (L) tasks too; off: a large task goes to Claude")}</span>
      </label>
      <datalist id="codex-models">
        {CODEX_MODELS.map((m) => (
          <option key={m.id} value={m.id}>{L(m.he, m.en)}</option>
        ))}
      </datalist>
      <label className="row wrap small">
        <span className="grow">{L("משימות קוד: מודל וחשיבה (משימה אחת יכולה לבחור אחרת, למשל gpt-6.3-astra@high)", "Code tasks: model and reasoning (one task may choose another, e.g. gpt-6.3-astra@high)")}</span>
        <input dir="ltr" list="codex-models" defaultValue={c.model} placeholder="gpt-6.2-sol" maxLength={80} disabled={!c.enabled} onBlur={(e) => e.target.value.trim() !== c.model && set({ model: e.target.value.trim() })} aria-label={L("מודל למשימות קוד", "Model for code tasks")} />
        <select value={c.effort} disabled={!c.enabled} onChange={(e) => set({ effort: e.target.value as CodexEffort })} aria-label={L("חשיבה למשימות קוד", "Reasoning for code tasks")}>
          {CODEX_EFFORTS.map((x) => (
            <option key={x} value={x}>{effortWord(x)}</option>
          ))}
        </select>
      </label>
      <label className="row wrap small">
        <span className="grow">{L("שאלות מהירות: מודל (ריק: כמו משימות הקוד) וחשיבה", "Quick answers: model (empty: as for code tasks) and reasoning")}</span>
        <input dir="ltr" list="codex-models" defaultValue={c.askModel} placeholder={c.model || "gpt-6.2-sol"} maxLength={80} disabled={!c.enabled} onBlur={(e) => e.target.value.trim() !== c.askModel && set({ askModel: e.target.value.trim() })} aria-label={L("מודל לשאלות מהירות", "Model for quick answers")} />
        <select value={c.askEffort} disabled={!c.enabled} onChange={(e) => set({ askEffort: e.target.value as CodexEffort })} aria-label={L("חשיבה לשאלות מהירות", "Reasoning for quick answers")}>
          {CODEX_EFFORTS.map((x) => (
            <option key={x} value={x}>{effortWord(x)}</option>
          ))}
        </select>
      </label>
      <label className="row wrap small">
        <span className="grow">{L("שאלות מהירות ביום (0: כבוי)", "Quick answers a day (0: off)")}</span>
        <select value={c.askCap} disabled={!c.enabled} onChange={(e) => set({ askCap: Number(e.target.value) })} aria-label={L("סף יומי לשאלות מהירות של Codex", "Codex quick answers daily limit")}>
          {[...new Set([0, 100, 300, 600, 1000, 2000, c.askCap])].sort((x, y) => x - y).map((x) => <option key={x} value={x}>{x}</option>)}
        </select>
      </label>
      {/astra/i.test(c.model) && <p className="small warn">{L("Astra הוא המודל היקר: הוא גמר את חלון 5 השעות בשעתיים (14.12). עדיף Sol, ו-Astra רק למשימה גדולה אחת.", "Astra is the expensive model: it used the 5-hour window in two hours (14.12). Prefer Sol, and Astra only for one large task.")}</p>}
      {(n.today || n.all) && (
        <ul className="small tinbox-trial-facts" dir="auto">
          {n.today && <li><b>{L("היום: ", "Today: ")}</b>{trialLine(n.today)}</li>}
          {n.all && <li className="muted">{L("מאז ההתחלה: ", "Since the start: ")}{trialLine(n.all)}{st.report?.avgMinutes !== undefined ? L(` · ממוצע ${st.report.avgMinutes} דק׳`, ` · avg ${st.report.avgMinutes} min`) : ""}</li>}
          {st.tokensToday ? <li className="muted">{L(`טוקנים היום: ${st.tokensToday}`, `Tokens today: ${st.tokensToday}`)}</li> : null}
        </ul>
      )}
    </div>
  );
}

/** A reasoning level in the reader's language. */
function effortWord(x: CodexEffort): string {
  const he = getLocale() === "he";
  return x === "low" ? (he ? "נמוכה" : "low") : x === "medium" ? (he ? "בינונית" : "medium") : he ? "גבוהה (יקר)" : "high (costly)";
}

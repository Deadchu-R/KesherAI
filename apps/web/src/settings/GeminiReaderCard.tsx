/**
 * The Gemini research reader's card (packages/core/src/gemini-reader.ts; boards GeminiResearchReader): on/off, how often, the
 * two title prefixes, the project folder, the status (signed in / sign-in needed), the last read, "Read now" and the
 * latest saved results. It is in Settings › Task inbox and, as the same component, in the chat's side panel. All of it
 * goes through the PC's API, so it works the same from the phone in remote. The reader only reads Gemini; nothing is sent.
 */
import { useCallback, useEffect, useState } from "react";
import { api, isRemote } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { SHOW_BROWSER_EVENT, showBrowserPage } from "../open-in-browser";
import { GeminiConnectorCard } from "./GeminiConnectorCard";
import { GeminiBatchLimit } from "../pages/GeminiBatchLimit";
import { parseReader, statusText, type ReaderData, type ReaderSettingsData } from "../research-reader-surface";
import { clipboardWrite } from "../clipboard";
import { startPolling } from "../poll";
import { Button } from "../ui/Button.js";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
const when = (ms?: number) => (ms ? new Date(ms).toLocaleString(getLocale() === "he" ? "he-IL" : "en-GB", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }) : "—");

/** @returns Whether the text was put on the clipboard (a toast says so either way). */
async function copy(text: string): Promise<void> {
  try {
    await clipboardWrite(text);
    toast(L("הועתק", "Copied"));
  } catch {
    toast(L("ההעתקה נחסמה: סמנו את הטקסט והעתיקו ידנית.", "Copying was blocked: select the text and copy it by hand."));
  }
}

/**
 * Makes a prompt and a title ("KesherAI#<n> …") for a NEW Gemini chat: Copy prompt, Copy title and Open Gemini (the PC's
 * built-in browser; from the phone the remote browser shows it). The reader then finds the chat by its id.
 *
 * @param props.topic - The topic to start with (a work-list category or task).
 * @param props.refText - What asks for it (kept with the id, shown in the research log).
 * @param props.compact - A small button first (inside a work-list row); the form opens on tap.
 */
export function ResearchPrompt({ topic = "", refText, compact }: { topic?: string; refText?: string; compact?: boolean }) {
  const [open, setOpen] = useState(!compact);
  const [text, setText] = useState(topic);
  const [kind, setKind] = useState<"research" | "plan">("research");
  const [made, setMade] = useState<{ id: number; title: string; prompt: string } | undefined>();
  const [busy, setBusy] = useState(false);
  const build = async () => {
    setBusy(true);
    try {
      setMade(await api<{ id: number; title: string; prompt: string }>("/api/gemini-reader/prompt", { method: "POST", body: { topic: text, kind, ...(refText ? { ref: refText } : {}) } }));
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const openGemini = async () => {
    try {
      await api("/api/gemini-reader/open", { method: "POST" });
      // The PC's pane is now on Gemini. On the phone, and on the computer outside a chat, the Browser page shows it; in a chat
      // on the computer the pane opens beside the chat.
      if (!isRemote() && location.hash.startsWith("#/c/")) window.dispatchEvent(new Event(SHOW_BROWSER_EVENT));
      else showBrowserPage();
    } catch (e) {
      toast((e as Error).message);
    }
  };
  if (!open) return <Button type="button" className="ghost small" onClick={() => setOpen(true)}>✦ {L("פרומפט למחקר", "Research prompt")}</Button>;
  return (
    <div className="stack small gread-prompt" dir="auto">
      <b>✦ {L("פרומפט למחקר חדש ב-Gemini", "Research prompt for a new Gemini chat")}</b>
      <div className="row wrap">
        <input className="grow" value={text} maxLength={300} placeholder={L("על מה לחקור", "What to research")} aria-label={L("נושא", "Topic")} onChange={(e) => setText(e.target.value)} />
        <select value={kind} aria-label={L("סוג", "Kind")} onChange={(e) => setKind(e.target.value as "research" | "plan")}>
          <option value="research">{L("מחקר", "Research")}</option>
          <option value="plan">{L("תוכנית (סדר משימות)", "Plan (task order)")}</option>
        </select>
        <Button type="button" disabled={busy || (kind === "research" && !text.trim())} onClick={() => void build()}>{L("צור", "Make")}</Button>
      </div>
      {made && (
        <>
          <div className="row wrap"><b>{L("כותרת", "Title")}:</b> <code dir="ltr" className="grow"><bdi>{made.title}</bdi></code></div>
          <textarea readOnly rows={5} dir="auto" value={made.prompt} aria-label={L("הפרומפט", "The prompt")} />
          <div className="row wrap">
            <Button type="button" onClick={() => void copy(made.prompt)}>{L("העתק פרומפט", "Copy prompt")}</Button>
            <Button type="button" onClick={() => void copy(made.title)}>{L("העתק כותרת", "Copy title")}</Button>
            <Button type="button" onClick={() => void openGemini()}>{L("פתח את Gemini", "Open Gemini")}</Button>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * @param props.initial - A state to show before the first answer (the chat's item).
 */
export function GeminiReaderCard({ initial }: { initial?: ReaderData }) {
  const [d, setD] = useState<ReaderData | undefined>(initial);
  const [err, setErr] = useState("");
  const [prefix, setPrefix] = useState(initial?.settings.prefix ?? "");
  const [planPrefix, setPlanPrefix] = useState(initial?.settings.planPrefix ?? "");
  const [dir, setDir] = useState(initial?.settings.targetDir ?? "");
  const load = useCallback(async () => {
    try {
      const v = parseReader(await api<unknown>("/api/gemini-reader"));
      if (v) setD(v);
      setErr("");
    } catch (e) {
      setErr((e as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  // While a read runs the state is asked again every few seconds (a read takes about a minute).
  useEffect(() => {
    if (!d?.running) return;
    const t = startPolling(() => void load(), 4000, { whenHidden: "pause", skipFirst: true });
    return t;
  }, [d?.running, load]);
  useEffect(() => {
    if (!d) return;
    setPrefix(d.settings.prefix);
    setPlanPrefix(d.settings.planPrefix);
    setDir(d.settings.targetDir);
  }, [d?.settings.prefix, d?.settings.planPrefix, d?.settings.targetDir]);
  const put = async (patch: Partial<ReaderSettingsData>) => {
    try {
      const v = parseReader(await api<unknown>("/api/gemini-reader", { method: "PUT", body: patch }));
      if (v) setD(v);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const readNow = async () => {
    try {
      await api("/api/gemini-reader/run", { method: "POST" });
      setD((x) => (x ? { ...x, running: true } : x));
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  if (!d) return <p className="small muted">{err || L("טוען…", "Loading…")}</p>;
  const st = statusText(d);
  const bad = d.status === "sign-in-needed" || d.status === "chats-hidden" || d.status === "error";
  return (
    <div className="stack gread" dir="auto">
      <div className="row wrap">
        <h3 className="grow">✦ {L("קורא מחקרי Gemini", "Gemini research reader")}</h3>
        <label className="row small"><input type="checkbox" role="switch" checked={d.settings.on} onChange={(e) => void put({ on: e.target.checked })} /> {L("פעיל", "On")}</label>
      </div>
      <p className="small muted">{L("פותח את רשימת הצ'אטים של Gemini בדפדפן של קשר וקורא רק צ'אטים שההודעה הראשונה שלהם (או הכותרת) מתחילה בקידומת. רק לוחץ וקורא: לא כותב ולא שולח כלום ל-Gemini, ושום דבר לא יוצא מהמחשב.", "Opens Gemini's chat list in KesherAI's browser and reads only chats whose first message (or title) starts with the prefix. It only clicks and reads: it never writes or sends anything to Gemini, and nothing leaves this computer.")}</p>
      <div className="row wrap small" role="status">
        <b className={bad ? "danger" : ""}>{L(st.he, st.en)}</b>
        <span className="muted">· {L("נקרא לאחרונה", "Last read")}: <bdi>{when(d.lastRunAt)}</bdi></span>
        <span className="grow" />
        <Button type="button" disabled={d.running || !d.pane} onClick={() => void readNow()}>{d.running ? L("קורא…", "Reading…") : L("קרא עכשיו", "Read now")}</Button>
      </div>
      {d.status === "sign-in-needed" && <p className="small">{L("יש להתחבר ל-Gemini בדפדפן של קשר (מהטלפון: הדפדפן המרוחק), ואז ללחוץ \"קרא עכשיו\".", "Sign in to Gemini in KesherAI's browser (from the phone: the remote browser), then press \"Read now\".")}</p>}
      {d.lastNote && <p className="small muted" dir="auto"><bdi>{d.lastNote}</bdi></p>}
      <label className="stack small">
        <b>{L("כל כמה שעות", "Every how many hours")}</b>
        <input type="number" min={1} max={24} value={d.settings.intervalHours} onChange={(e) => void put({ intervalHours: Number(e.target.value) })} />
      </label>
      <label className="stack small">
        <b>{L("קידומת מחקר", "Research prefix")}</b>
        <input dir="ltr" value={prefix} maxLength={60} onChange={(e) => setPrefix(e.target.value)} onBlur={() => prefix !== d.settings.prefix && void put({ prefix })} />
      </label>
      <label className="row small"><input type="checkbox" checked={d.settings.planOn} onChange={(e) => void put({ planOn: e.target.checked })} /> <span className="grow">{L("לקרוא גם הצעות סדר משימות (תוכנית)", "Also read task-order suggestions (plan)")}</span></label>
      <label className="stack small">
        <b>{L("קידומת תוכנית", "Plan prefix")}</b>
        <input dir="ltr" value={planPrefix} maxLength={60} disabled={!d.settings.planOn} onChange={(e) => setPlanPrefix(e.target.value)} onBlur={() => planPrefix !== d.settings.planPrefix && void put({ planPrefix })} />
      </label>
      <label className="stack small">
        <b>{L("תיקיית הפרויקט", "Project folder")}</b>
        <input dir="ltr" value={dir} placeholder={L("ריק: תיקיית הנתונים של קשר (מומלץ)", "Empty: KesherAI's data folder (recommended)")} onChange={(e) => setDir(e.target.value)} onBlur={() => dir !== d.settings.targetDir && void put({ targetDir: dir })} />
        <span className="muted">{L("עכשיו נשמר ב", "Saving to")}: <bdi>{d.targetName}</bdi></span>
        <span className="muted">{L("פרויקט כאן יקבל קבצים לא שמורים ב-docs/ שעלולים להיכנס לקומיט.", "A project here gets uncommitted files in its docs/ that could end up in a commit.")}</span>
      </label>
      {d.plan && <p className="small">{L("הצעת סדר אחרונה", "Latest plan suggestion")}: <bdi>{d.plan.title}</bdi> · {d.plan.items} · {d.plan.model === "cpu" ? L("מודל המעבד", "CPU model") : L("מודל כרטיס המסך", "GPU model")} · <bdi>{d.plan.file}</bdi></p>}
      <ResearchPrompt />
      <h4>{L("תוצאות אחרונות", "Latest results")}</h4>
      {d.results.length === 0 && <p className="small muted">{L("עוד אין תוצאות.", "No results yet.")}</p>}
      {[...d.results].reverse().slice(0, 5).map((r) => (
        <div key={`${r.file}-${r.at}`} className="small" dir="auto">
          <b><bdi>{r.title}</bdi></b>{r.reqId !== undefined && <> · <bdi dir="ltr">#{r.reqId}</bdi></>} · {L(`${r.tasks} משימות`, `${r.tasks} tasks`)} · <span className="muted"><bdi>{when(r.at)}</bdi></span>
          <div className="muted" dir="ltr"><bdi>{r.file}</bdi></div>
        </div>
      ))}
      <GeminiConnectorCard />
      <div className="stack"><b>{L("שליחה מרוכזת ל-Gemini", "Sending many to Gemini")}</b><GeminiBatchLimit /></div>
      {err && <p className="small danger">{err}</p>}
    </div>
  );
}

/**
 * Tasks › Research ("מחקרים"): the Gemini research loop without the chat. Prompts to paste (copy, copy with a schedule,
 * a new one from a topic), each prompt's status as the Gemini reader sees it (not sent → sent → scheduled → done), and
 * the recognised Gemini chats with suggestions to delete them by hand. KesherAI never deletes in Gemini (the reader is
 * read-only): "Open" shows the chat in KesherAI's browser, and the owner marks it deleted or keep. Every action is the
 * page's own API call (routes/gemini-reader.ts).
 *
 * Research batches (30.11): tick several waiting prompts → "Copy as one batch" (one prompt for a standing chat; each
 * section is read as its own research). Settings: the research notifications toggle, the standing chats (any number,
 * picked from the recognised chats; each read by its new parts only, with "Read from here"), and how many of a standing
 * chat's last prompts are read per run.
 *
 * Design prompt (30.11): a prompt for a Gemini screen design with KesherAI's design rules (GeminiDesigns.tsx).
 *
 * Research agents and the research queue (30.11, ResearchAgents.tsx): recurring Gemini chats pull the queue's prompts.
 */
import { useEffect, useState } from "react";
import { api } from "../api";
import { getLocale } from "../i18n";
import { toast } from "../library";
import { openInBrowser } from "../open-in-browser";
import { refreshResearchWaiting } from "../research-waiting";
import { MadeTasks, type MadeTask } from "./ResearchLibraryPage";
import { DesignPromptCard } from "./GeminiDesigns";
import { ResearchAgents } from "./ResearchAgents";
import { clipboardWrite } from "../clipboard";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

type PromptStatus = "not-sent" | "sent" | "scheduled" | "done";
interface PromptItem { id: number; kind: "research" | "plan"; title: string; topic: string; ref?: string; at: number; prompt: string; status: PromptStatus; file?: string; tasks?: MadeTask[]; needsRoee?: string[] }
interface ReaderSettingsLite { notifyOn: boolean; megaChatIds: string[]; megaTail: number }
interface ChatItem { id: string; title: string; reqId?: number; at: number; scheduled?: boolean; file?: string; mark?: "deleted" | "keep"; status: PromptStatus; hint?: "saved-old" | "duplicate" | "schedule-done-elsewhere" }

const STATUS: Record<PromptStatus, [string, string]> = { "not-sent": ["לא נשלח", "Not sent"], sent: ["נשלח", "Sent"], scheduled: ["מתוזמן", "Scheduled"], done: ["הושלם", "Done"] };
const HINT: Record<NonNullable<ChatItem["hint"]>, [string, string]> = {
  "saved-old": ["הדוח כבר שמור ועבר זמן — מומלץ למחוק", "Report already saved and old — recommended to delete"],
  duplicate: ["כפילות של אותה בקשה — מומלץ למחוק", "Duplicate of the same prompt — recommended to delete"],
  "schedule-done-elsewhere": ["רק אישור תזמון, והדוח הגיע במקום אחר — מומלץ למחוק", "Scheduling only; the report arrived elsewhere — recommended to delete"],
};

/** The saved report's id in the library (`#/research/<id>`), from its file path. */
export const reportId = (file: string): string => file.replace(/^.*\//, "").replace(/\.md$/, "");

/** The scheduling line before a prompt (the server's research-status.ts `withSchedule`, the same text). */
export function withSchedule(prompt: string, time: string): string {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return prompt;
  return `Schedule this task: run it once at ${time} (Israel time). Title the chat exactly as the next line.\n${prompt}`;
}

const copy = (text: string) => void clipboardWrite(text).then(() => toast(L("הועתק", "Copied")), () => toast(L("ההעתקה נכשלה", "Copy failed")));

/** One prompt card: its status, the full text, Copy and Copy with schedule. */
function PromptCard({ p, next, picked, onPick }: { p: PromptItem; next: boolean; picked?: boolean; onPick?: (on: boolean) => void }) {
  const [time, setTime] = useState("");
  const [open, setOpen] = useState(p.status === "not-sent");
  return (
    <div className={`card stack research-prompt${next ? " research-next" : ""}`}>
      <div className="row wrap">
        {onPick && <input type="checkbox" checked={!!picked} onChange={(e) => onPick(e.target.checked)} aria-label={L("לצרף לאצווה", "Add to a batch")} title={L("לצרף לאצווה", "Add to a batch")} />}
        <b className="grow">{p.title}</b>
        <span className={`tinbox-chip research-st-${p.status}`}>{L(...STATUS[p.status])}</span>
        {next && <span className="tinbox-chip">▶ {L("הבא בתור", "Next")}</span>}
      </div>
      {p.ref && <span className="small muted">{L("קשור ל:", "For:")} {p.ref}{p.status === "done" ? ` · ${L("שוחרר", "unblocked")}` : ""}</span>}
      {open ? <pre className="research-text" dir="ltr">{p.prompt}</pre> : <button type="button" className="chip-text" onClick={() => setOpen(true)}>{L("הצג את הבקשה", "Show the prompt")}</button>}
      <div className="row wrap">
        <button type="button" onClick={() => copy(p.prompt)}>📋 {L("העתק", "Copy")}</button>
        <label className="row small">
          <input type="time" value={time} onChange={(e) => setTime(e.target.value)} aria-label={L("שעה לתזמון", "Time to schedule")} />
          <button type="button" disabled={!time} onClick={() => copy(withSchedule(p.prompt, time))}>⏰ {L("העתק עם תזמון", "Copy with schedule")}</button>
        </label>
        {p.status === "done" && p.file && <a className="button" href={`#/research/${encodeURIComponent(reportId(p.file))}`}>📚 {L("לדוח", "Report")}</a>}
      </div>
      {p.status === "done" && <MadeTasks tasks={p.tasks} needsRoee={p.needsRoee} />}
    </div>
  );
}

/** "Copy as one batch": the picked prompts as one prompt (the server builds it and marks each one sent). */
function BatchBar({ ids, done }: { ids: number[]; done: () => void }) {
  const [time, setTime] = useState("");
  const [busy, setBusy] = useState(false);
  const make = async (withTime: boolean) => {
    setBusy(true);
    try {
      const r = await api<{ prompt: string; ids: number[] }>("/api/gemini-reader/batch", { method: "POST", body: { ids, ...(withTime ? { time } : {}) } });
      copy(r.prompt);
      done();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card row wrap research-batch">
      <b className="grow">📦 {L(`${ids.length} נבחרו לאצווה`, `${ids.length} picked for a batch`)}</b>
      <button type="button" className="primary" disabled={busy || ids.length < 2} onClick={() => void make(false)}>📋 {L("העתק כאצווה אחת", "Copy as one batch")}</button>
      <label className="row small">
        <input type="time" value={time} onChange={(e) => setTime(e.target.value)} aria-label={L("שעה לתזמון", "Time to schedule")} />
        <button type="button" disabled={busy || !time || ids.length < 2} onClick={() => void make(true)}>⏰ {L("העתק עם תזמון", "Copy with schedule")}</button>
      </label>
      {ids.length < 2 && <span className="small muted">{L("בחרו לפחות שתיים", "Pick at least two")}</span>}
    </div>
  );
}

/** The research settings: notifications, the standing chats (with "Read from here"), how much of their tail is read. */
function ResearchSettings({ chats }: { chats: ChatItem[] }) {
  const [s, setS] = useState<ReaderSettingsLite | null>(null);
  useEffect(() => {
    void api<{ settings: ReaderSettingsLite }>("/api/gemini-reader").then((v) => setS(v.settings), () => undefined);
  }, []);
  const put = (patch: Partial<ReaderSettingsLite>) => void api<{ settings: ReaderSettingsLite }>("/api/gemini-reader", { method: "PUT", body: patch }).then((v) => setS(v.settings), (e) => toast((e as Error).message));
  const fromHere = (id: string) => void api(`/api/gemini-reader/standing/${encodeURIComponent(id)}/from-here`, { method: "POST", body: {} }).then(() => toast(L("מהקריאה הבאה — רק מה שנוסף מעכשיו", "From the next read on: only what is added from now")), (e) => toast((e as Error).message));
  if (!s) return null;
  const standing = new Set(s.megaChatIds);
  const shown = chats.filter((c) => c.mark !== "deleted" || standing.has(c.id));
  return (
    <details className="card stack research-settings">
      <summary>⚙ {L("הגדרות מחקר", "Research settings")}</summary>
      <label className="row">
        <input type="checkbox" checked={s.notifyOn} onChange={(e) => put({ notifyOn: e.target.checked })} />
        <span>🔔 {L("התראות מחקר (מחשב וטלפון): בקשות שמחכות, Gemini סיים, מחקר מתוזמן שלא ענה", "Research notifications (computer and phone): prompts waiting, Gemini finished, a scheduled research that hasn't answered")}</span>
      </label>
      <b>{L("צ'אטים קבועים למחקר", "Standing research chats")}</b>
      <p className="small muted">{L("צ'אט Gemini אחד (או כמה) שמדביקים בו הרבה בקשות. KesherAI קורא בו רק את החלקים החדשים. צ'אט שכותרתו מתחילה ב-\"KesherAI hub\" נחשב קבוע גם בלי לבחור.", "One (or more) Gemini chats you paste many prompts into. KesherAI reads only their new parts. A chat titled \"KesherAI hub…\" counts as standing without picking it.")}</p>
      {!shown.length && <p className="small muted">{L("עוד אין צ'אטים מזוהים.", "No recognised chats yet.")}</p>}
      {shown.map((c) => (
        <div key={c.id} className="row wrap research-standing">
          <label className="row grow">
            <input type="checkbox" checked={standing.has(c.id)} onChange={(e) => put({ megaChatIds: e.target.checked ? [...s.megaChatIds, c.id] : s.megaChatIds.filter((x) => x !== c.id) })} />
            <span dir="auto">{c.title}</span>
          </label>
          {standing.has(c.id) && <button type="button" className="chip-text" onClick={() => fromHere(c.id)}>⤓ {L("קרא מכאן", "Read from here")}</button>}
        </div>
      ))}
      <label className="row small">
        <span>{L("כמה בקשות אחרונות לקרוא בכל פעם", "Last prompts read each time")}</span>
        <input type="number" min={2} max={50} value={s.megaTail} onChange={(e) => put({ megaTail: Number(e.target.value) })} style={{ width: "5em" }} />
      </label>
    </details>
  );
}

/** The research tab. */
export function ResearchTab() {
  const [prompts, setPrompts] = useState<{ prompts: PromptItem[]; next?: number } | null>(null);
  const [chats, setChats] = useState<ChatItem[]>([]);
  const [topic, setTopic] = useState("");
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<number[]>([]);
  const load = () => {
    refreshResearchWaiting();
    void api<{ prompts: PromptItem[]; next?: number }>("/api/gemini-reader/prompts").then(setPrompts, () => undefined);
    void api<{ chats: ChatItem[] }>("/api/gemini-reader/chats").then((r) => setChats(r.chats), () => undefined);
  };
  useEffect(() => {
    load();
    const t = setInterval(load, 15_000);
    return () => clearInterval(t);
  }, []);
  const add = async () => {
    if (!topic.trim()) return;
    setBusy(true);
    try {
      const r = await api<{ prompt: string }>("/api/gemini-reader/prompts", { method: "POST", body: { topic } });
      setTopic("");
      copy(r.prompt);
      load();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const check = () => void api("/api/gemini-reader/run", { method: "POST", body: {} }).then(() => { toast(L("הקורא בודק עכשיו…", "The reader is checking now…")); setTimeout(load, 60_000); }, (e) => toast((e as Error).message));
  const mark = (id: string, m: "deleted" | "keep") => void api(`/api/gemini-reader/chats/${encodeURIComponent(id)}/mark`, { method: "POST", body: { mark: m } }).then(load, (e) => toast((e as Error).message));
  const list = prompts?.prompts ?? [];
  const waiting = list.filter((p) => p.status !== "done");
  const done = list.filter((p) => p.status === "done");
  const [filter, setFilter] = useState<"all" | "not-sent" | "sent" | "done">("all");
  const inFilter = (p: PromptItem) => filter === "all" || (filter === "sent" ? p.status === "sent" || p.status === "scheduled" : p.status === filter);
  const count = (f: "not-sent" | "sent" | "done") => list.filter((p) => (f === "sent" ? p.status === "sent" || p.status === "scheduled" : p.status === f)).length;
  const FILTERS: Array<["all" | "not-sent" | "sent" | "done", string, string]> = [["all", "הכול", "All"], ["not-sent", "לא נשלח", "Not sent"], ["sent", "נשלח", "Sent"], ["done", "הושלם", "Done"]];
  const shown = chats.filter((c) => c.mark !== "deleted");

  return (
    <div className="stack research-tab">
      <div className="row wrap">
        <input className="grow" value={topic} onChange={(e) => setTopic(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void add()} placeholder={L("נושא למחקר חדש…", "Topic for a new research…")} aria-label={L("נושא למחקר חדש", "New research topic")} />
        <button type="button" className="primary" disabled={busy || !topic.trim()} onClick={() => void add()}>＋ {L("מחקר חדש", "New research")}</button>
        <button type="button" onClick={check}>🔄 {L("בדוק עכשיו", "Check now")}</button>
        <a className="button" href="#/research">📚 {L("ספריית מחקרים", "Research library")}</a>
      </div>

      <DesignPromptCard />

      <ResearchAgents />

      <div className="row wrap" role="group" aria-label={L("סינון לפי מצב", "Filter by status")}>
        {FILTERS.map(([f, he, en]) => (
          <button key={f} type="button" className={`chip-text${filter === f ? " on" : ""}`} aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {L(he, en)}{f !== "all" ? ` (${count(f)})` : ` (${list.length})`}
          </button>
        ))}
      </div>
      {filter !== "all" && (
        <div className="stack">
          {list.filter(inFilter).map((p) => <PromptCard key={p.id} p={p} next={p.id === prompts?.next} />)}
          {!list.some(inFilter) && <p className="muted">{L("אין בקשות במצב הזה.", "No prompts in this state.")}</p>}
        </div>
      )}
      {filter === "all" && <>
      <h2>{L("ממתינים למחקר", "Waiting for research")} ({waiting.length})</h2>
      {!prompts && <p className="muted">{L("טוען…", "Loading…")}</p>}
      {prompts && !waiting.length && <p className="muted">{L("אין בקשות שממתינות. כתבו נושא למעלה.", "Nothing waiting. Write a topic above.")}</p>}
      {picked.length > 0 && <BatchBar ids={picked} done={() => { setPicked([]); load(); }} />}
      {waiting.map((p) => <PromptCard key={p.id} p={p} next={p.id === prompts?.next} {...(p.kind === "research" ? { picked: picked.includes(p.id), onPick: (on: boolean) => setPicked((x) => (on ? [...x, p.id].slice(0, 6) : x.filter((i) => i !== p.id))) } : {})} />)}

      {done.length > 0 && (
        <details>
          <summary>{L("הושלמו", "Done")} ({done.length})</summary>
          <div className="stack">{done.map((p) => <PromptCard key={p.id} p={p} next={false} />)}</div>
        </details>
      )}
      </>}

      <ResearchSettings chats={chats} />

      <h2>{L("צ'אטים ב-Gemini", "Gemini chats")} ({shown.length})</h2>
      <p className="small muted">{L("רק צ'אטים ש-KesherAI זיהה כשלו. KesherAI לא מוחק ב-Gemini: פתחו ומחקו בעצמכם, ואז סמנו.", "Only chats KesherAI recognised as its own. KesherAI never deletes in Gemini: open, delete it yourself, then mark it.")}</p>
      {shown.map((c) => (
        <div key={c.id} className={`card stack research-chat${c.hint && !c.mark ? " research-del" : ""}`}>
          <div className="row wrap">
            <b className="grow">{c.title}</b>
            <span className={`tinbox-chip research-st-${c.status}`}>{L(...STATUS[c.status])}</span>
          </div>
          <span className="small muted">{new Date(c.at).toLocaleString(getLocale() === "he" ? "he-IL" : "en-GB")}{c.mark === "keep" ? ` · ${L("נשמר", "kept")}` : ""}</span>
          {c.hint && !c.mark && <span className="small research-hint">🗑 {L(...HINT[c.hint])}</span>}
          <div className="row wrap">
            <button type="button" onClick={() => void openInBrowser(`https://gemini.google.com/app/${encodeURIComponent(c.id)}`)}>↗ {L("פתח", "Open")}</button>
            {c.file && <a className="button" href={`#/research/${encodeURIComponent(reportId(c.file))}`}>📚 {L("לדוח", "Report")}</a>}
            <button type="button" onClick={() => mark(c.id, "deleted")}>✓ {L("מחקתי", "Deleted")}</button>
            {c.mark !== "keep" && <button type="button" onClick={() => mark(c.id, "keep")}>📌 {L("להשאיר", "Keep")}</button>}
          </div>
        </div>
      ))}
    </div>
  );
}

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
import { LoadState } from "../ui/LoadState";
import { EmptyState } from "../ui/StateViews";
import { WindowedRows } from "../ShowMoreRows";
import { useEffect, useState } from "react";
import { api } from "../api";
import { getLocale } from "../i18n";
import { toast } from "../library";
import { openInBrowser } from "../open-in-browser";
import { refreshResearchWaiting } from "../research-waiting";
import { MadeTasks } from "./ResearchLibraryPage";
import { DesignPromptCard } from "./GeminiDesigns";
import { CopyNextForGemini } from "./CopyNextForGemini";
import { ResearchAgents } from "./ResearchAgents";
import { clipboardWrite } from "../clipboard";
import { batchable, cardBatchIds, MAX_BATCH } from "../research-batch-pick";
import { RefreshNow } from "../RefreshNow";
import { INBOX_REF, shownResearchTitle } from "../research-title";
import { deepStepsHint, submittedLine } from "../research-submitted";
import { modeChip } from "../research-deep-toggle";
import { ChipRow } from "../ui/ChipRow";
import { CardHead } from "../ui/Rows";
import { researchTone } from "../task-status-tone";
import { ResearchMoveButton, ResearchMoveUndo } from "./ResearchMove";
import { keepIfSame, startPolling } from "../poll";
import { safeReaderSettings, safeResearchChats, safeResearchPrompts, type ChatItem, type PromptItem, type PromptStatus, type ReaderSettingsLite } from "../research-safe";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

// The answers' shapes and their safe readers: research-safe.ts (every /api/gemini-reader answer goes through one).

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

/**
 * A Deep Research prompt's two steps, each with its own copy button (Google blocks Deep Research together with the
 * connector): 1 = the standalone research for a new chat with Deep Research on and the connector off; 2 = the short
 * submit prompt for the connected agent chat. Step 1 copied shows "working" until the prompt is done.
 */
/** The "Submitted: report saved · N tasks on the board" line of a done research (research-submitted.ts). */
function SubmittedChip({ p }: { p: PromptItem }) {
  const line = submittedLine(p, getLocale() === "he");
  return line ? <span className="small tinbox-chip research-st-done research-submitted" dir="auto" role="status">✓ {line}</span> : null;
}

function DeepSteps({ p, submit }: { p: PromptItem; submit: string }) {
  const [started, setStarted] = useState(false);
  return (
    <div className="stack research-deep-steps">
      <div className="row wrap">
        <b className="small">{L("שלב 1 · דיפ ריסרצ'", "Step 1 · Deep Research")}</b>
        <button type="button" onClick={() => { copy(p.prompt); setStarted(true); }}>📋 {L("העתק שלב 1", "Copy step 1")}</button>
        {started && p.status !== "done" && <span className="tinbox-chip research-st-sent">{L("בעבודה", "In progress")}</span>}
      </div>
      <span className="small muted" dir="auto">{deepStepsHint(getLocale() === "he")}</span>
      <div className="row wrap">
        <b className="small">{L("שלב 2 · שליחה לקשר", "Step 2 · Send to Kesher")}</b>
        <button type="button" onClick={() => copy(submit)}>📋 {L("העתק שלב 2", "Copy step 2")}</button>
        {p.status === "done" && p.file && <a className="button" href={`#/research/${encodeURIComponent(reportId(p.file))}`}>📚 {L("לדוח", "Report")}</a>}
      </div>
      <SubmittedChip p={p} />
    </div>
  );
}

/** The design tasks waiting for a Gemini design agent (design-queue.ts), with the same filters as research. */
function DesignSection({ filter }: { filter: "all" | "not-sent" | "sent" | "done" }) {
  const [q, setQ] = useState<Array<{ id: string; title: string; prompt: string }>>([]);
  const [props, setProps] = useState<Array<{ id: string; title: string; state: string }>>([]);
  useEffect(() => {
    const load = () => {
      void api<{ designs?: Array<{ id: string; title: string; prompt: string }> }>("/api/gemini-reader/agents").then((r) => setQ(Array.isArray(r?.designs) ? r.designs.filter((d) => d && typeof d.id === "string").map((d) => ({ id: d.id, title: typeof d.title === "string" ? d.title : d.id, prompt: typeof d.prompt === "string" ? d.prompt : "" })) : []), () => undefined);
      void api<{ items: Array<{ id: string; title: string; state: string }> }>("/api/design-proposals?fields=summary").then((r) => setProps((old) => keepIfSame(old, Array.isArray(r?.items) ? r.items.filter((p) => p && typeof p.id === "string") : [])), () => undefined);
    };
    load();
    const t = startPolling(load, 20_000, { whenHidden: "pause", skipFirst: true });
    return t;
  }, []);
  // Not sent: waiting for an agent. Sent: an agent's design waits for a decision. Done: decided.
  const sent = props.filter((p) => p.state === "new");
  const done = props.filter((p) => p.state === "accepted" || p.state === "rejected" || p.state === "closed");
  const rows: Array<{ id: string; title: string; st: PromptStatus; prompt?: string }> = [
    ...(filter === "all" || filter === "not-sent" ? q.map((d) => ({ id: d.id, title: d.title, st: "not-sent" as const, prompt: d.prompt })) : []),
    ...(filter === "all" || filter === "sent" ? sent.map((d) => ({ id: d.id, title: d.title, st: "sent" as const })) : []),
    ...(filter === "all" || filter === "done" ? done.map((d) => ({ id: d.id, title: d.title, st: "done" as const })) : []),
  ];
  return (
    <section className="stack research-design" aria-label={L("עיצוב", "Design")}>
      <h2>🎨 {L("עיצוב", "Design")} ({rows.length})</h2>
      {!rows.length && <EmptyState icon="palette" text={L("אין משימות עיצוב במצב הזה.", "No design tasks in this state.")} />}
      {rows.map((d) => (
        <div key={`${d.st}-${d.id}`} className={`card row wrap research-design-row stripe-start tone-${researchTone(d.st)}`}>
          <b className="grow" dir="auto">{d.title}</b>
          <span className={`tinbox-chip research-st-${d.st}`}>{L(...STATUS[d.st])}</span>
          {d.prompt && <button type="button" onClick={() => copy(d.prompt!)}>📋 {L("העתק", "Copy")}</button>}
          {d.st !== "not-sent" && <a className="button" href="#/task-inbox?design">🎨 {L("לעיצובים", "Designs")}</a>}
        </div>
      ))}
    </section>
  );
}

/**
 * Builds a batch prompt on the server (which marks each prompt sent) and copies it.
 *
 * @param ids - The prompt ids, in order.
 * @param time - A time to schedule it at ("HH:MM"), if any.
 * @returns Whether it was copied.
 */
async function copyBatch(ids: number[], time?: string): Promise<boolean> {
  try {
    const r = await api<{ prompt: string; ids: number[] }>("/api/gemini-reader/batch", { method: "POST", body: { ids, ...(time ? { time } : {}) } });
    copy(r.prompt);
    return true;
  } catch (e) {
    toast((e as Error).message);
    return false;
  }
}

/** The prompts of the tab (regular or Deep Research: ResearchTab splits them), one card each. */
function PromptSections({ list, nextId, picked, setPicked, onLoad }: { list: PromptItem[]; nextId?: number; picked?: number[]; setPicked?: (f: (x: number[]) => number[]) => void; onLoad?: () => void }) {
 const card = (p: PromptItem) => <PromptCard key={p.id} p={p} next={p.id === nextId} {...(setPicked && picked && batchable(p) ? { picked: picked.includes(p.id), onPick: (on: boolean) => setPicked((x) => (on ? [...x, p.id].slice(0, MAX_BATCH) : x.filter((i) => i !== p.id))) } : {})} {...(batchable(p) ? { batchIds: cardBatchIds(p, list, picked ?? []), onBatched: () => { setPicked?.(() => []); onLoad?.(); } } : {})} onLoad={onLoad} />;
 return <>{list.map(card)}</>;
 }

 /**
  * One prompt card: its status, the full text, Copy, Copy with schedule and, for a regular research, its own
  * "Copy as batch" (`batchIds`: this prompt with the ticked ones, else with the next ones; `onBatched` after a copy).
  */
 function PromptCard({ p, next, picked, onPick, onLoad, batchIds, onBatched }: { p: PromptItem; next: boolean; picked?: boolean; onPick?: (on: boolean) => void; onLoad?: () => void; batchIds?: number[]; onBatched?: () => void }) {
  const [time, setTime] = useState("");
  const [open, setOpen] = useState(p.status === "not-sent");
  const [batching, setBatching] = useState(false);
  const batch = async () => {
    if (!batchIds) return;
    setBatching(true);
    const ok = await copyBatch(batchIds);
    setBatching(false);
    if (ok) onBatched?.();
  };
  return (
    <div className={`card stack research-prompt stripe-start tone-${researchTone(p.status)}${next ? " research-next" : ""}`}>
      <div className="row">
        {onPick && <input type="checkbox" checked={!!picked} onChange={(e) => onPick(e.target.checked)} aria-label={L("לצרף לאצווה", "Add to a batch")} title={L("לצרף לאצווה", "Add to a batch")} />}
        <div className="grow research-title">
          {/* The number comes first in the name (shownResearchTitle); the state is a word in the head, its colour is the stripe. */}
          <CardHead level={3} title={shownResearchTitle(p.title)} state={L(...STATUS[p.status])} tone={researchTone(p.status)} />
        </div>
      </div>
      <div className="row wrap">
        {p.kind === "research" && <span className={`tinbox-chip research-mode-chip${p.deep ? " research-deep-badge" : ""}`}>{modeChip(p.deep, getLocale() === "he")}</span>}
        {next && <span className="tinbox-chip">▶ {L("הבא בתור", "Next")}</span>}
      </div>
      {p.ref && <span className="small muted">{INBOX_REF.test(p.ref) ? L("ממתין בתיבת המשימות · אפשר לשלוח עכשיו ל-Gemini", "Waiting in the task inbox · you can send it to Gemini now") : <>{L("קשור ל:", "For:")} {p.ref}</>}{p.status === "done" ? ` · ${L("שוחרר", "unblocked")}` : ""}</span>}
      {open ? <pre className="research-text" dir="ltr">{p.prompt}</pre> : <button type="button" className="chip-text" onClick={() => setOpen(true)}>{L("הצג את הבקשה", "Show the prompt")}</button>}
      <ResearchMoveButton p={p} {...(onLoad ? { onLoad } : {})} />
      {p.deep && p.deepSubmit ? <DeepSteps p={p} submit={p.deepSubmit} /> : <div className="row wrap">
                <button type="button" onClick={() => copy(p.prompt)}>📋 {L("העתק", "Copy")}</button>
                {p.status === "not-sent" && <button type="button" onClick={() => void openInBrowser("https://gemini.google.com/app")}>↗ {L("פתח את Gemini", "Open Gemini")}</button>}
                {p.status === "not-sent" && !p.deep && <button type="button" onClick={() => void api(`/api/gemini-reader/phone-run`, { method: "POST", body: { id: p.id } }).then(() => toast(L("נשלח לטלפון — עוקבים אחרי השלבים בטלפון", "Sent to the phone — follow the steps on it")), (e) => toast((e as Error).message))}>📱 {L("שלח לטלפון", "Send to phone")}</button>}
                {p.status === "not-sent" && <button type="button" onClick={() => void api(`/api/gemini-reader/prompts/${p.id}/sent`, { method: "POST", body: {} }).then(() => onLoad?.(), (e) => toast((e as Error).message))}>✔ {L("סמן כנשלח", "Mark as sent")}</button>}
                {batchIds && <button type="button" className="research-card-batch" disabled={batching || batchIds.length < 2} onClick={() => void batch()} title={batchIds.length < 2 ? L("אין עוד בקשות ממתינות לאצווה", "No other waiting prompts for a batch") : batchIds.map((i) => `KesherAI#${i}`).join(" ")}>📦 {L(`העתק כאצווה (${batchIds.length})`, `Copy as batch (${batchIds.length})`)}</button>}
                <label className="row small">
                  <input type="time" value={time} onChange={(e) => setTime(e.target.value)} aria-label={L("שעה לתזמון", "Time to schedule")} />
                  <button type="button" disabled={!time} onClick={() => copy(withSchedule(p.prompt, time))}>⏰ {L("העתק עם תזמון", "Copy with schedule")}</button>
                </label>
                {p.status === "not-sent" && <button type="button" onClick={() => void api(`/api/gemini-reader/prompts/${p.id}`, { method: "DELETE" }).then(() => onLoad?.(), (e) => toast((e as Error).message))}>✕ {L("בטל מחקר", "Cancel research")}</button>}
                {p.status === "done" && p.file && <a className="button" href={`#/research/${encodeURIComponent(reportId(p.file))}`}>📚 {L("לדוח", "Report")}</a>}
              </div>}
      {!(p.deep && p.deepSubmit) && <SubmittedChip p={p} />}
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
    const ok = await copyBatch(ids, withTime ? time : undefined);
    setBusy(false);
    if (ok) done();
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
    void api<{ settings?: unknown }>("/api/gemini-reader").then((v) => setS(safeReaderSettings(v?.settings) ?? null), () => undefined);
  }, []);
  const put = (patch: Partial<ReaderSettingsLite>) => void api<{ settings?: unknown }>("/api/gemini-reader", { method: "PUT", body: patch }).then((v) => setS((old) => safeReaderSettings(v?.settings) ?? old), (e) => toast((e as Error).message));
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

/**
 * The research tab ("מחקרים") or, with `mode="deep"`, the Deep Research tab ("מחקרים מעמיקים"): each shows only its own
 * prompts, so "copy all" (the batch bar) stays regular-only.
 *
 * @param props.mode - "regular" (default) or "deep".
 */
export function ResearchTab({ mode = "regular" }: { mode?: "regular" | "deep" }) {
  const deepMode = mode === "deep";
  const [prompts, setPrompts] = useState<{ prompts: PromptItem[]; next?: number } | null>(null);
  const [chats, setChats] = useState<ChatItem[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [topic, setTopic] = useState("");
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<number[]>([]);
  const load = () => {
    refreshResearchWaiting();
    void api<unknown>("/api/gemini-reader/prompts").then((r) => { setPrompts(safeResearchPrompts(r)); setLoadFailed(false); }, () => setLoadFailed(true));
    void api<{ chats?: unknown }>("/api/gemini-reader/chats").then((r) => setChats(safeResearchChats(r?.chats)), () => undefined);
  };
  useEffect(() => {
    load();
    const t = startPolling(load, 15_000, { whenHidden: "pause", skipFirst: true });
    return t;
  }, []);
  const add = async () => {
    if (!topic.trim()) return;
    setBusy(true);
    try {
      const r = await api<{ prompt: string }>("/api/gemini-reader/prompts", { method: "POST", body: { topic, ...(deepMode ? { deep: true } : {}) } });
      setTopic("");
      copy(r.prompt);
      load();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const mark = (id: string, m: "deleted" | "keep") => void api(`/api/gemini-reader/chats/${encodeURIComponent(id)}/mark`, { method: "POST", body: { mark: m } }).then(load, (e) => toast((e as Error).message));
  const list = (prompts?.prompts ?? []).filter((p) => !!p.deep === deepMode);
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
        <button type="button" className="primary" disabled={busy || !topic.trim()} onClick={() => void add()}>＋ {L("מחקר חדש", "New research")}{deepMode ? " 🔭" : ""}</button>
        <RefreshNow onRefreshed={load} />
        <a className="button" href="#/research">📚 {L("ספריית מחקרים", "Research library")}</a>
      </div>

      <CopyNextForGemini kind={deepMode ? "deep" : "research"} version={prompts} onChanged={load} />

      {!deepMode && <DesignPromptCard />}

      {!deepMode && <ResearchAgents />}

      <ChipRow label={L("סינון לפי מצב", "Filter by status")} selected={[filter]} onToggle={(f) => setFilter(f as typeof filter)}
        options={FILTERS.map(([f, he, en]) => ({ id: f, label: L(he, en), count: f !== "all" ? count(f) : list.length }))} />
      <ResearchMoveUndo onLoad={load} />
      {filter !== "all" && (
        <div className="stack">
          <PromptSections list={list.filter(inFilter)} {...(prompts?.next !== undefined ? { nextId: prompts.next } : {})} onLoad={load} />
          {!list.some(inFilter) && <EmptyState icon="flow" text={L("אין בקשות במצב הזה.", "No prompts in this state.")} />}
        </div>
      )}
      {filter === "all" && <>
      <h2>{deepMode ? L("מחקרים מעמיקים ממתינים", "Deep Research waiting") : L("ממתינים למחקר", "Waiting for research")} ({waiting.length})</h2>
      {!prompts && <LoadState failed={loadFailed} what={L("המחקרים", "the research list")} onRetry={load} />}
      {prompts && !waiting.length && <EmptyState icon="microscope" text={deepMode ? L("אין מחקרים מעמיקים ממתינים — הוסף מחקר חדש", "No Deep Research waiting — add a new research") : L("אין בקשות שממתינות. כתבו נושא למעלה.", "Nothing waiting. Write a topic above.")} />}
      {picked.length > 0 && <BatchBar ids={picked} done={() => { setPicked([]); load(); }} />}
      <PromptSections list={waiting} picked={picked} setPicked={setPicked} {...(prompts?.next !== undefined ? { nextId: prompts.next } : {})} onLoad={load} />

      {done.length > 0 && (
        <details>
          <summary>{L("הושלמו", "Done")} ({done.length})</summary>
          <div className="stack">{done.map((p) => <PromptCard key={p.id} p={p} next={false} />)}</div>
        </details>
      )}
      </>}

      {!deepMode && <DesignSection filter={filter} />}

      {!deepMode && <ResearchSettings chats={chats} />}

      {!deepMode && <>
      <h2>{L("צ'אטים ב-Gemini", "Gemini chats")} ({shown.length})</h2>
      <p className="small muted">{L("רק צ'אטים ש-KesherAI זיהה כשלו. KesherAI לא מוחק ב-Gemini: פתחו ומחקו בעצמכם, ואז סמנו.", "Only chats KesherAI recognised as its own. KesherAI never deletes in Gemini: open, delete it yourself, then mark it.")}</p>
      <WindowedRows items={shown} render={(c) => (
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
      )} />
      </>}
    </div>
  );
}

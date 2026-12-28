/**
 * The research library ("מחקרים", #/research and #/research/<id>): every saved research report (read from Gemini by the
 * reader, or sent through the Gemini connector's kesher_submit_research) with its title, date, source, task count and a
 * short summary (the report's first paragraph, never the prompt); search; and the full report with its tasks and where
 * each stands in the task inbox; the prompt KesherAI sent stays hidden until "Show the prompt". Reads `GET /api/research` and
 * `GET /api/research/:id` (routes/gemini-reader.ts). Also opens inside the chat as an app page (page-surface.ts).
 * `#/research/designs` is the "עיצובים מ-Gemini" view (GeminiDesigns.tsx): screen designs sent with kesher_submit_design.
 */
import { useEffect, useState } from "react";
import { WindowedRows } from "../ShowMoreRows";
import { api } from "../api";
import { getLocale } from "../i18n";
import { RichText } from "../RichText";
import { GeminiDesigns } from "./GeminiDesigns";
import { LoadingRows } from "../ui/StateViews";
import { Button } from "../ui/Button";
import { Card } from "../ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

interface Entry { id: string; title: string; date: string; source: "reader" | "connector" | "reader-agent"; tasks: number; summary: string; queued?: number; open?: number; needsRoee?: number }
/** One inbox task a report made (research-status.ts `linkedTasks`). */
export interface MadeTask { id: string; title: string; status: string }
/** One task line of the report and where it stands in the task inbox (research-status.ts `tasksInInbox`). */
interface ReportTask { size: "S" | "M" | "L"; title: string; check: string; state: "task" | "listed" | "saved" | "none"; status?: string; inboxId?: string }
interface Full extends Omit<Entry, "needsRoee"> { text: string; prompt?: string; report?: string; taskList?: ReportTask[]; prompts: number[]; created?: MadeTask[]; needsRoee?: string[] }

const STATUS_WORDS: Record<string, [string, string]> = {
  waiting: ["ממתינה", "Waiting"], queued: ["בתור", "Queued"], running: ["רצה", "Running"], "needs-approval": ["מחכה לאישור", "Needs approval"],
  done: ["הושלמה", "Done"], partial: ["חלקית", "Partial"], failed: ["נכשלה", "Failed"], declined: ["נדחתה", "Declined"],
  "deferred-quota": ["נדחתה למכסה", "Waiting for quota"], skipped: ["דולגה", "Skipped"], gone: ["הוסרה מהתיבה", "Removed from the inbox"],
};

/**
 * The words for an inbox task's status.
 *
 * @param status - The status ("gone" when the task left the inbox).
 */
export function statusWord(status: string): string {
  const w = STATUS_WORDS[status];
  return w ? L(...w) : status;
}

/**
 * The inbox tasks a report made (each opens its task) and the tasks only Roee can do (an account, a purchase).
 * Shared by the library's report view and the research tab's done prompts.
 */
export function MadeTasks({ tasks, needsRoee }: { tasks?: readonly MadeTask[]; needsRoee?: readonly string[] }) {
  if (!tasks?.length && !needsRoee?.length) return null;
  return (
    <div className="stack research-made">
      {!!tasks?.length && (
        <>
          <b className="small">{L(`משימות שנוצרו בתיבה (${tasks.length})`, `Tasks made in the inbox (${tasks.length})`)}</b>
          {tasks.map((t) => (
            <a key={t.id} className="row wrap small research-made-task" href={`#/task-inbox/${encodeURIComponent(t.id)}`}>
              <span className={`tinbox-chip research-made-${t.status}`}>{statusWord(t.status)}</span>
              <span className="grow">{t.title}</span>
              <span className="muted" dir="ltr">{t.id}</span>
            </a>
          ))}
        </>
      )}
      {!!needsRoee?.length && (
        <>
          <b className="small">{L(`מחכות לך (${needsRoee.length})`, `Waiting for you (${needsRoee.length})`)}</b>
          {needsRoee.map((t, i) => <span key={i} className="small">👤 {t}</span>)}
        </>
      )}
    </div>
  );
}

/**
 * The words for a task's inbox state.
 *
 * @param t - The task.
 */
export function inboxLabel(t: Pick<ReportTask, "state" | "status">): string {
  if (t.state === "task") return L(`בתיבה: ${t.status ?? ""}`, `In the inbox: ${t.status ?? ""}`).trim();
  if (t.state === "listed") return L("ברשימת המחקר בתיבה", "Listed in the inbox research item");
  if (t.state === "saved") return L("ברשימת העבודה, לא משימה בתיבה", "In the work list, not an inbox task");
  return L("לא בתיבה", "Not in the inbox");
}

const SOURCE: Record<Entry["source"], [string, string]> = { reader: ["קורא Gemini", "Gemini reader"], connector: ["Gemini MCP", "Gemini MCP"], "reader-agent": ["סוכן מחקר (נקרא מהצ'אט)", "Research agent (read from its chat)"] };

/**
 * Whether an entry matches a search (title, summary or date; any case).
 *
 * @param e - The entry.
 * @param q - The search text.
 */
export function entryMatches(e: Pick<Entry, "title" | "summary" | "date">, q: string): boolean {
  const s = q.trim().toLowerCase();
  return !s || `${e.title}\n${e.summary}\n${e.date}`.toLowerCase().includes(s);
}

/** One report, rendered whole. */
function ReportView({ id }: { id: string }) {
  const [r, setR] = useState<Full | null | undefined>();
  const [showPrompt, setShowPrompt] = useState(false);
  useEffect(() => void api<Full>(`/api/research/${encodeURIComponent(id)}`).then(setR, () => setR(null)), [id]);
  if (r === undefined) return <LoadingRows what={L("את המחקר", "the research")} />;
  if (r === null) return <p className="muted">{L("הדוח לא נמצא.", "Report not found.")}</p>;
  return (
    <div className="stack research-report">
      <a href="#/research">← {L("כל המחקרים", "All research")}</a>
      <div className="row wrap small muted">
        <span>{r.date}</span><span>· {L(...SOURCE[r.source])}</span><span>· {L(`${r.tasks} משימות`, `${r.tasks} tasks`)}</span>
        {r.prompts.map((p) => <span key={p}>· KesherAI#{p}</span>)}
        <a href="#/task-inbox">· {L("משימות בתיבה", "Tasks in the inbox")}</a>
      </div>
      {/* The summary is pinned above the details (tasks, prompt, full report), as the library board shows it. */}
      {!!r.summary && (
        <Card variant="card" className="stack research-summary">
          <b className="small">{L("תקציר", "Summary")}</b>
          <span dir="auto">{r.summary}</span>
        </Card>
      )}
      {(!!r.created?.length || !!r.needsRoee?.length) && <Card variant="card"><MadeTasks tasks={r.created} needsRoee={r.needsRoee} /></Card>}
      {!!r.taskList?.length && (
        <Card variant="card" className="stack research-tasks">
          <b>{L(`משימות מהדוח (${r.taskList.length})`, `Tasks from the report (${r.taskList.length})`)}</b>
          {r.taskList.map((t, i) => (
            <div key={i} className="stack research-task">
              <span><b>{t.size}</b> · {t.title}</span>
              {t.check && <span className="small muted">{L("איך בודקים: ", "How to check: ")}{t.check}</span>}
              <a className={`small chip research-task-${t.state}`} href="#/task-inbox">{inboxLabel(t)}</a>
            </div>
          ))}
        </Card>
      )}
      {!!r.prompt && (
        <div className="stack">
          <Button className="ghost small" aria-expanded={showPrompt} onClick={() => setShowPrompt((v) => !v)}>
            {showPrompt ? L("הסתר את הבקשה", "Hide the prompt") : L("הצג את הבקשה", "Show the prompt")}
          </Button>
          {showPrompt && <Card variant="card" className="muted research-prompt"><RichText text={r.prompt} /></Card>}
        </div>
      )}
      <Card variant="card" className="research-body"><RichText text={r.report ?? r.text} /></Card>
    </div>
  );
}

/** The library page; with an id, that report. */
export function ResearchLibraryPage({ id }: { id?: string }) {
  const [items, setItems] = useState<Entry[] | null>(null);
  const [q, setQ] = useState("");
  useEffect(() => {
    if (!id) void api<{ items: Entry[] }>("/api/research").then((r) => setItems(r.items), () => setItems([]));
  }, [id]);
  return (
    <div className="page stack research-lib">
      <h1>📚 {L("מחקרים", "Research")}</h1>
      {id === "designs" ? <GeminiDesigns /> : id ? <ReportView id={id} /> : (
        <>
          <div className="row wrap">
            <input className="grow" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={L("חיפוש…", "Search…")} aria-label={L("חיפוש מחקרים", "Search research")} />
            <a className="button" href="#/task-inbox">🔬 {L("בקשות מחקר", "Research prompts")}</a>
            <a className="button" href="#/research/designs">🎨 {L("עיצובים מ-Gemini", "Designs from Gemini")}</a>
          </div>
          {!items && <LoadingRows what={L("את המחקרים", "the research")} />}
          {items && !items.length && <p className="muted">{L("עוד אין מחקרים שמורים.", "No saved research yet.")}</p>}
          {items && <WindowedRows items={items.filter((e) => entryMatches(e, q))} resetKey={q} render={(e) => (
            <Card as="a" variant="card" key={e.id} className="stack research-item" href={`#/research/${encodeURIComponent(e.id)}`}>
              <b>{e.title}</b>
              <span className="small muted">
                {e.date} · {L(...SOURCE[e.source])} · {L(`${e.tasks} משימות`, `${e.tasks} tasks`)}
                {e.queued ? ` · ${L(`${e.queued} בתיבה (${e.open ?? 0} פתוחות)`, `${e.queued} in the inbox (${e.open ?? 0} open)`)}` : ""}
                {e.needsRoee ? ` · ${L(`${e.needsRoee} מחכות לך`, `${e.needsRoee} waiting for you`)}` : ""}
              </span>
              {e.summary && <span className="small">{e.summary}</span>}
            </Card>
          )} />}
        </>
      )}
    </div>
  );
}

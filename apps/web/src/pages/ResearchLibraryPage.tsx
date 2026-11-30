/**
 * The research library ("מחקרים", #/research and #/research/<id>): every saved research report (read from Gemini by the
 * reader, or sent through the Gemini connector's kesher_submit_research) with its title, date, source, task count and a
 * short summary (the report's first paragraph, never the prompt); search; and the full report with its tasks and where
 * each stands in the task inbox; the prompt KesherAI sent stays hidden until "Show the prompt". Reads `GET /api/research` and
 * `GET /api/research/:id` (routes/gemini-reader.ts). Also opens inside the chat as an app page (page-surface.ts).
 */
import { useEffect, useState } from "react";
import { api } from "../api";
import { getLocale } from "../i18n";
import { RichText } from "../RichText";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

interface Entry { id: string; title: string; date: string; source: "reader" | "connector"; tasks: number; summary: string }
/** One task line of the report and where it stands in the task inbox (research-status.ts `tasksInInbox`). */
interface ReportTask { size: "S" | "M" | "L"; title: string; check: string; state: "task" | "listed" | "saved" | "none"; status?: string; inboxId?: string }
interface Full extends Entry { text: string; prompt?: string; report?: string; taskList?: ReportTask[]; prompts: number[] }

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

const SOURCE: Record<Entry["source"], [string, string]> = { reader: ["קורא Gemini", "Gemini reader"], connector: ["Gemini MCP", "Gemini MCP"] };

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
  if (r === undefined) return <p className="muted">{L("טוען…", "Loading…")}</p>;
  if (r === null) return <p className="muted">{L("הדוח לא נמצא.", "Report not found.")}</p>;
  return (
    <div className="stack research-report">
      <a href="#/research">← {L("כל המחקרים", "All research")}</a>
      <div className="row wrap small muted">
        <span>{r.date}</span><span>· {L(...SOURCE[r.source])}</span><span>· {L(`${r.tasks} משימות`, `${r.tasks} tasks`)}</span>
        {r.prompts.map((p) => <span key={p}>· KesherAI#{p}</span>)}
        <a href="#/task-inbox">· {L("משימות בתיבה", "Tasks in the inbox")}</a>
      </div>
      {!!r.taskList?.length && (
        <div className="card stack research-tasks">
          <b>{L(`משימות מהדוח (${r.taskList.length})`, `Tasks from the report (${r.taskList.length})`)}</b>
          {r.taskList.map((t, i) => (
            <div key={i} className="stack research-task">
              <span><b>{t.size}</b> · {t.title}</span>
              {t.check && <span className="small muted">{L("איך בודקים: ", "How to check: ")}{t.check}</span>}
              <a className={`small chip research-task-${t.state}`} href="#/task-inbox">{inboxLabel(t)}</a>
            </div>
          ))}
        </div>
      )}
      {!!r.prompt && (
        <div className="stack">
          <button type="button" className="ghost small" aria-expanded={showPrompt} onClick={() => setShowPrompt((v) => !v)}>
            {showPrompt ? L("הסתר את הבקשה", "Hide the prompt") : L("הצג את הבקשה", "Show the prompt")}
          </button>
          {showPrompt && <div className="card muted research-prompt"><RichText text={r.prompt} /></div>}
        </div>
      )}
      <div className="card research-body"><RichText text={r.report ?? r.text} /></div>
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
      {id ? <ReportView id={id} /> : (
        <>
          <div className="row wrap">
            <input className="grow" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={L("חיפוש…", "Search…")} aria-label={L("חיפוש מחקרים", "Search research")} />
            <a className="button" href="#/task-inbox">🔬 {L("בקשות מחקר", "Research prompts")}</a>
          </div>
          {!items && <p className="muted">{L("טוען…", "Loading…")}</p>}
          {items && !items.length && <p className="muted">{L("עוד אין מחקרים שמורים.", "No saved research yet.")}</p>}
          {items?.filter((e) => entryMatches(e, q)).map((e) => (
            <a key={e.id} className="card stack research-item" href={`#/research/${encodeURIComponent(e.id)}`}>
              <b>{e.title}</b>
              <span className="small muted">{e.date} · {L(...SOURCE[e.source])} · {L(`${e.tasks} משימות`, `${e.tasks} tasks`)}</span>
              {e.summary && <span className="small">{e.summary}</span>}
            </a>
          ))}
        </>
      )}
    </div>
  );
}

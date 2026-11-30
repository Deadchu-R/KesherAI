/**
 * The Runs page (#/runs): the task inbox's agent runs, kept out of the chat list (RESEARCH_LOG "Where agent task runs
 * live", 29.11). The list is grouped by state (working, needs approval, done, failed); a row opens the run's transcript,
 * read-only, beside the list on a wide screen and as its own page on a narrow one (the phone, the chat's side panel).
 * "Continue as a chat" takes the run's mark off, so it joins the chat list, and opens it there.
 *
 * Two client-side rules live in runs-view.ts (pure, tested): runs of one task (a retry, a failover to another
 * executor/model) are one row with an expandable "Attempts (n)" list, and the archive toggle loads `?archived=1` to
 * show the archived runs read-only, each with its archive date.
 *
 * The same page opens inside the chat (page-surface.ts, APP_PAGES), and over remote it asks the PC like every page.
 * {@link RunWidget} is the task card's small run link (TaskInboxPage.tsx).
 */
import "../runs-page.css";
import { useEffect, useState } from "react";
import { describeStep, EXECUTOR_NAMES, RUN_STATES, type RunLine, type RunState, type RunView } from "@kesher/shared";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { FailureChip, WhyTasksFail } from "../FailureViews";
import { dayLabel, dayOf } from "../chat-archive";
import { groupRuns, runsUrl } from "./runs-view";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** Each state's heading and dot class. */
const STATE_TEXT: Record<RunState, { he: string; en: string; cls: string }> = {
  working: { he: "עובדות עכשיו", en: "Working", cls: "run" },
  approval: { he: "מחכות לאישור", en: "Needs approval", cls: "ask" },
  done: { he: "הסתיימו", en: "Done", cls: "good" },
  failed: { he: "נכשלו", en: "Failed", cls: "bad" },
};

/** One state's short name, for a chip ("עובדת", "Working"). */
const STATE_ONE: Record<RunState, { he: string; en: string }> = {
  working: { he: "עובדת", en: "Working" },
  approval: { he: "מחכה לאישור", en: "Needs approval" },
  done: { he: "הסתיימה", en: "Done" },
  failed: { he: "נכשלה", en: "Failed" },
};

/** The executor's name (OpenCode Go, GhostCLI, …). */
const agentName = (ex: string): string => (EXECUTOR_NAMES as Record<string, string>)[ex] ?? ex;
/** A model id without its service prefix (`opencode-go/mimo-v2.6-pro` → `mimo-v2.6-pro`). */
const modelName = (m: string): string => m.split("/").pop() || m;
/** When a run was archived ("2 בנובמבר" / "2 November"), for the row's archive mark. */
const archDate = (at: number): string => dayLabel(dayOf(new Date(at).toISOString()) ?? "", new Date(), getLocale() === "he");
/** When an attempt ran ("29 בנוב׳, 14:32" / "29 Nov, 14:32"), for each line of "Attempts (n)". */
const clock = (t: number | string): string => {
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return "";
  const s = d.toLocaleString(getLocale() === "he" ? "he-IL" : "en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return getLocale() === "he" ? he$(s) : s;
};

/**
 * How long a run took or has taken so far.
 *
 * @param r - The run; `now` - the current time in ms.
 * @returns For example "12 דק׳" or "1:05 h".
 */
function elapsed(r: Pick<RunView, "startedAt" | "endedAt">, now: number): string {
  const min = Math.max(0, Math.round(((r.endedAt ?? now) - r.startedAt) / 60_000));
  if (min < 60) return L(`${min} דק׳`, `${min} min`);
  return L(`${Math.floor(min / 60)}:${String(min % 60).padStart(2, "0")} שע׳`, `${Math.floor(min / 60)}:${String(min % 60).padStart(2, "0")} h`);
}

/**
 * The runs of the list asked for — the archived runs only when `archived` (they need `archived=1`) — polled while the
 * page is open (every 4 s while one works, else every 15 s).
 *
 * @param archived - True to load the archived runs instead of the others.
 */
function useRuns(archived = false): { runs: RunView[] | null; failed: boolean; reload: () => void } {
  const [runs, setRuns] = useState<RunView[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  const key = runsUrl(archived);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const get = () =>
      api<RunView[]>(key).then(
        (r) => {
          if (!live) return;
          setRuns(r);
          setFailed(false);
          timer = setTimeout(get, r.some((x) => x.state === "working" || x.state === "approval") ? 4000 : 15_000);
        },
        () => {
          if (!live) return;
          setFailed(true);
          timer = setTimeout(get, 15_000);
        },
      );
    get();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [key, tick]);
  return { runs, failed, reload: () => setTick((t) => t + 1) };
}

/**
 * The Runs page.
 *
 * @param props - `id`: the run to open (from `#/runs/<id>`).
 */
export function RunsPage({ id }: { id?: string }) {
  const [archived, setArchived] = useState(false);
  const { runs, failed, reload } = useRuns(archived);
  const [picked, setPicked] = useState<string | undefined>(id);
  const [openTask, setOpenTask] = useState<string | undefined>(undefined);
  useEffect(() => {
    setPicked(id);
  }, [id]);
  // On its own page the address follows the open run (the phone's back button closes it); inside the chat it is the page's own state.
  const routed = typeof location !== "undefined" && location.hash.startsWith("#/runs");
  const open = (rid: string | undefined) => {
    if (routed) location.hash = rid ? `#/runs/${encodeURIComponent(rid)}` : "#/runs";
    else setPicked(rid);
  };
  const run = runs?.find((r) => r.id === picked);
  const now = Date.now();
  // The archive loads its own list; switching closes the open run and any open attempts list.
  const toggleArchive = () => {
    setArchived((a) => !a);
    setOpenTask(undefined);
    open(undefined);
  };
  // One row per task: its newest attempt on top, the older ones inside "Attempts (n)" (runs-view.ts).
  const groups = runs ? groupRuns(runs) : [];
  return (
    <div className={`page stack runs${picked ? " runs-picked" : ""}`}>
      <div className="row wrap runs-head">
        <h1 className="grow">▶ {L("ריצות", "Runs")}</h1>
        <button type="button" className={`runs-arch${archived ? " on" : ""}`} aria-pressed={archived} onClick={toggleArchive}>🗄 {L("ארכיון", "Archived")}</button>
        <a className="small" href="#/task-inbox">📥 {L("תיבת משימות", "Task inbox")}</a>
      </div>
      <p className="small muted runs-intro" dir="auto">{archived ? L("ריצות ישנות שהועברו לארכיון — לקריאה בלבד.", "Older runs kept in the archive — read only.") : L("משימות שסוכנים מריצים לבד. הן לא נכנסות לרשימת הצ'אטים; ״המשך כצ'אט״ מעביר ריצה לשם.", "Tasks agents run on their own. They stay out of the chat list; \"Continue as a chat\" moves one there.")}</p>
      {!archived && !!runs?.some((r) => r.state === "failed") && <WhyTasksFail />}
      {failed && !runs && <p className="small warn" role="alert">{L("אין חיבור למחשב. מנסה שוב…", "Cannot reach the PC. Trying again…")}</p>}
      {!runs && !failed && <p className="muted small" role="status">…</p>}
      {runs && (
        <div className="runs-body">
          <div className="runs-list">
            {!runs.length && <p className="muted small runs-empty" dir="auto">{archived ? L("אין ריצות בארכיון.", "No archived runs.") : L("עוד אין ריצות. משימה מתיבת המשימות שסוכן מריץ תופיע כאן.", "No runs yet. A task-inbox task an agent runs shows up here.")}</p>}
            {RUN_STATES.map((st) => {
              const rows = groups.filter((g) => g.head.state === st);
              if (!rows.length) return null;
              return (
                <section key={st} className="runs-group" aria-label={L(STATE_TEXT[st].he, STATE_TEXT[st].en)}>
                  <h2 className="small"><span className={`runs-dot ${STATE_TEXT[st].cls}`} aria-hidden />{L(STATE_TEXT[st].he, STATE_TEXT[st].en)} <span className="muted">· {rows.length}</span></h2>
                  {rows.map((g) => {
                    const r = g.head;
                    const expanded = !!r.taskId && openTask === r.taskId;
                    return (
                      <div key={r.id} className={`runs-entry${expanded ? " open" : ""}`}>
                        <button type="button" className={`runs-row${r.id === picked ? " on" : ""}`} aria-pressed={r.id === picked} onClick={() => open(r.id)}>
                          <span className="runs-row-top">
                            <b className="grow" dir="auto">{r.title}</b>
                            <span className="small muted runs-time">{elapsed(r, now)}</span>
                          </span>
                          <span className="small muted runs-who" dir="ltr">{agentName(r.executor)} · {modelName(r.model)}</span>
                          {r.failure && <FailureChip f={r.failure} flat />}
                          {r.lastStep && <span className="small runs-last" dir="auto">{describeStep(r.lastStep, getLocale() === "he")}</span>}
                          {r.branch && <span className="small muted runs-branch" dir="ltr">⎇ {r.branch}</span>}
                          {r.archivedAt !== undefined && <span className="small muted runs-arch-mark">🗄 {archDate(r.archivedAt)}</span>}
                        </button>
                        {g.attempts.length > 1 && (
                          <div className="runs-attempts">
                            <button type="button" className="small runs-attempts-toggle" aria-expanded={expanded} onClick={() => setOpenTask(expanded ? undefined : r.taskId)}>
                              ⤨ {L(`ניסיונות (${g.attempts.length})`, `Attempts (${g.attempts.length})`)} <span aria-hidden>{expanded ? "▴" : "▾"}</span>
                            </button>
                            {expanded && (
                              <ul className="runs-attempts-list">
                                {g.attempts.map((a, i) => (
                                  <li key={a.id}>
                                    <button type="button" className={`runs-attempt${a.id === picked ? " on" : ""}`} onClick={() => open(a.id)}>
                                      <span className="runs-attempt-who" dir="ltr">{agentName(a.executor)} · {modelName(a.model)}</span>
                                      <span className="runs-attempt-state"><span className={`runs-dot ${STATE_TEXT[a.state].cls}`} aria-hidden />{L(STATE_TEXT[a.state].he, STATE_TEXT[a.state].en)}{i === 0 ? ` · ${L("האחרונה", "Latest")}` : ""}</span>
                                      <span className="small muted runs-attempt-time">{clock(a.endedAt ?? a.updatedAt)}</span>
                                    </button>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </section>
              );
            })}
          </div>
          {picked && (run ? <RunTranscript run={run} onBack={() => open(undefined)} onContinued={reload} /> : <div className="card runs-side"><p className="muted small" role="status">{L("הריצה לא נמצאה (אולי כבר הועברה לצ'אט).", "Run not found (it may have moved to a chat already).")}</p><button type="button" onClick={() => open(undefined)}>‹ {L("לכל הריצות", "All runs")}</button></div>)}
        </div>
      )}
    </div>
  );
}

/**
 * One run's transcript, read-only, with "Continue as a chat".
 *
 * @param props - The run, "back to the list", and what to do after it moved to the chat list.
 */
function RunTranscript({ run, onBack, onContinued }: { run: RunView; onBack: () => void; onContinued: () => void }) {
  const [lines, setLines] = useState<RunLine[] | null>(null);
  const [busy, setBusy] = useState(false);
  const live = run.state === "working" || run.state === "approval";
  useEffect(() => {
    let on = true;
    const get = () => void api<{ lines: RunLine[] }>(`/api/runs/${encodeURIComponent(run.id)}/transcript`).then((r) => on && setLines(r.lines), () => on && setLines((l) => l ?? []));
    get();
    const timer = live ? setInterval(get, 4000) : undefined;
    return () => {
      on = false;
      clearInterval(timer);
    };
  }, [run.id, live]);
  const promote = () => {
    setBusy(true);
    api<{ conversationId: string }>(`/api/runs/${encodeURIComponent(run.id)}/continue`, { method: "POST", body: {} }).then(
      (r) => {
        toast(L("הריצה עברה לרשימת הצ'אטים", "The run moved to the chat list"));
        onContinued();
        location.hash = `#/c/${r.conversationId}`;
      },
      (e: Error) => {
        setBusy(false);
        toast(e.message);
      },
    );
  };
  const st = STATE_TEXT[run.state];
  return (
    <section className="card stack runs-side" aria-label={L("תמליל הריצה", "Run transcript")}>
      <div className="row wrap runs-side-head">
        <button type="button" className="ghost runs-back" onClick={onBack}>‹ {L("כל הריצות", "All runs")}</button>
        <b className="grow" dir="auto">{run.title}</b>
        <span className={`tinbox-st ${st.cls}`}>{L(STATE_ONE[run.state].he, STATE_ONE[run.state].en)}</span>
      </div>
      <p className="small muted" dir="ltr">{agentName(run.executor)} · {modelName(run.model)}{run.branch ? ` · ⎇ ${run.branch}` : ""}{run.archivedAt !== undefined ? ` · 🗄 ${archDate(run.archivedAt)}` : ""}</p>
      {(!run.archivedAt || run.taskId) && (
        <div className="row wrap">
          {!run.archivedAt && <button type="button" className="primary" disabled={busy} onClick={promote} title={L("הריצה תופיע ברשימת הצ'אטים ואפשר להמשיך לכתוב בה", "The run joins the chat list and you can keep writing in it")}>💬 {L("המשך כצ'אט", "Continue as a chat")}</button>}
          {run.taskId && <a className="small" href={`#/task-inbox/${encodeURIComponent(run.taskId)}`}>📥 {L("המשימה", "The task")}</a>}
        </div>
      )}
      {run.failure && <FailureChip f={run.failure} />}
      <p className="small muted">🔒 {run.archivedAt !== undefined ? L("בארכיון — קריאה בלבד.", "Archived — read only.") : L("לקריאה בלבד", "Read-only")}</p>
      <ol className="runs-lines" aria-live={live ? "polite" : "off"}>
        {!lines && <li className="muted small" role="status">…</li>}
        {lines && !lines.length && <li className="muted small">{L("אין עדיין מה להראות.", "Nothing to show yet.")}</li>}
        {lines?.map((l, i) => (
          <li key={i} className={`runs-line ${l.role}`} dir={l.role === "tool" ? "ltr" : "auto"}>
            {l.role === "tool" ? <code>▸ {l.text}</code> : l.role === "error" ? <span>⚠ {l.text}</span> : <><b>{l.role === "user" ? L("משימה", "Task") : L("סוכן", "Agent")}</b><span className="runs-text">{l.text}</span></>}
          </li>
        ))}
      </ol>
    </section>
  );
}

/**
 * The task card's run widget: the newest run's state as a dot and "Open run" (instead of a link to a chat).
 *
 * @param props - The task's newest run (absent: nothing is shown).
 */
export function RunWidget({ run }: { run?: RunView | undefined }) {
  if (!run) return null;
  const st = STATE_TEXT[run.state];
  return (
    <a className="runs-widget small" href={`#/runs/${encodeURIComponent(run.id)}`} title={L(STATE_ONE[run.state].he, STATE_ONE[run.state].en)}>
      <span className={`runs-dot ${st.cls}`} aria-hidden />
      <span>{L("פתח ריצה", "Open run")}</span>
      <span className="muted">· {L(STATE_ONE[run.state].he, STATE_ONE[run.state].en)}</span>
    </a>
  );
}

/**
 * The newest run of every task, for the task inbox's cards (one request for the whole list).
 *
 * @returns A map from task id to its newest run.
 */
export function useTaskRuns(): Map<string, RunView> {
  const { runs } = useRuns();
  const byTask = new Map<string, RunView>();
  // Newest first: the first run of a task is its newest.
  for (const r of runs ?? []) if (r.taskId && !byTask.has(r.taskId)) byTask.set(r.taskId, r);
  return byTask;
}

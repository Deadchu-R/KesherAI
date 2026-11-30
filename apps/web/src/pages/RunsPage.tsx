/**
 * The Runs page (#/runs): the task inbox's agent runs, kept out of the chat list (RESEARCH_LOG "Where agent task runs
 * live", 29.11). The list is grouped by state (working, needs approval, done, failed); a row opens the run's transcript,
 * read-only, beside the list on a wide screen and as its own page on a narrow one (the phone, the chat's side panel).
 * "Continue as a chat" takes the run's mark off, so it joins the chat list, and opens it there.
 *
 * The "Archived" toggle asks for `?archived=1` and shows those runs read-only (a mark and the archive date); runs of
 * one task (a retry, a failover: same taskId) are one row with an expandable "Attempts" list (runs-group.ts).
 *
 * The same page opens inside the chat (page-surface.ts, APP_PAGES), and over remote it asks the PC like every page.
 * {@link RunWidget} is the task card's small run link (TaskInboxPage.tsx).
 */
import "../runs-page.css";
import { useEffect, useState } from "react";
import { describeStep, EXECUTOR_NAMES, RUN_STATES, type RunLine, type RunState, type RunView } from "@kesher/shared";
import { api } from "../api";
import { groupRuns, runsListUrl } from "../runs-group";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { FailureChip, WhyTasksFail } from "../FailureViews";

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
 * A date and time (an attempt's start, a run's archive date) in the user's language.
 *
 * @param t - The time in ms.
 * @returns For example "17.11.26, 09:12".
 */
const dayText = (t: number): string =>
  new Date(t).toLocaleString(getLocale() === "he" ? "he-IL" : "en-GB", { dateStyle: "short", timeStyle: "short" });

/**
 * The runs, polled while the page is open (every 4 s while one works, else every 15 s).
 *
 * @param archived - The page's archived view: fetch the runs it leaves out by default.
 */
function useRuns(archived: boolean): { runs: RunView[] | null; failed: boolean; reload: () => void } {
  const [runs, setRuns] = useState<RunView[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setRuns(null);
    const get = () =>
      api<RunView[]>(runsListUrl(archived)).then(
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
  }, [tick, archived]);
  return { runs, failed, reload: () => setTick((t) => t + 1) };
}

/**
 * The Runs page.
 *
 * @param props - `id`: the run to open (from `#/runs/<id>`).
 */
export function RunsPage({ id }: { id?: string }) {
  const [archived, setArchived] = useState(false);
  const [openAttempts, setOpenAttempts] = useState<ReadonlySet<string>>(new Set());
  const { runs, failed, reload } = useRuns(archived);
  const [picked, setPicked] = useState<string | undefined>(id);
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
  const groups = runs ? groupRuns(runs) : null;
  const toggleAttempts = (key: string) =>
    setOpenAttempts((s) => {
      const next = new Set(s);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  return (
    <div className={`page stack runs${picked ? " runs-picked" : ""}`}>
      <div className="row wrap runs-head">
        <h1 className="grow">▶ {L("ריצות", "Runs")}</h1>
        <a className="small" href="#/task-inbox">📥 {L("תיבת משימות", "Task inbox")}</a>
        <button type="button" className={`small runs-toggle${archived ? " on" : ""}`} aria-pressed={archived} onClick={() => setArchived((v) => !v)}>🗄 {L("ארכיון", "Archived")}</button>
      </div>
      <p className="small muted runs-intro" dir="auto">
        {archived
          ? L("ארכיון: ריצות ישנות שנסגרו. לצפייה בלבד.", "Archived: old runs that finished. Read-only.")
          : L("משימות שסוכנים מריצים לבד. הן לא נכנסות לרשימת הצ'אטים; ״המשך כצ'אט״ מעביר ריצה לשם.", "Tasks agents run on their own. They stay out of the chat list; \"Continue as a chat\" moves one there.")}
      </p>
      {!!runs?.some((r) => r.state === "failed") && <WhyTasksFail />}
      {failed && !runs && <p className="small warn" role="alert">{L("אין חיבור למחשב. מנסה שוב…", "Cannot reach the PC. Trying again…")}</p>}
      {!runs && !failed && <p className="muted small" role="status">…</p>}
      {runs && (
        <div className="runs-body">
          <div className="runs-list">
            {!runs.length && (
              <p className="muted small runs-empty" dir="auto">
                {archived ? L("אין ריצות בארכיון.", "No archived runs.") : L("עוד אין ריצות. משימה מתיבת המשימות שסוכן מריץ תופיע כאן.", "No runs yet. A task-inbox task an agent runs shows up here.")}
              </p>
            )}
            {groups && RUN_STATES.map((st) => {
              const rows = groups.filter((g) => g[0]!.state === st);
              if (!rows.length) return null;
              const count = rows.reduce((n, g) => n + g.length, 0);
              return (
                <section key={st} className="runs-group" aria-label={L(STATE_TEXT[st].he, STATE_TEXT[st].en)}>
                  <h2 className="small"><span className={`runs-dot ${STATE_TEXT[st].cls}`} aria-hidden />{L(STATE_TEXT[st].he, STATE_TEXT[st].en)} <span className="muted">· {count}</span></h2>
                  {rows.map((g) => {
                    const head = g[0]!;
                    const key = head.taskId ?? head.id;
                    const expanded = g.length > 1 && openAttempts.has(key);
                    return (
                      <div className="runs-item" key={head.id}>
                        <button type="button" className={`runs-row${head.id === picked ? " on" : ""}`} aria-pressed={head.id === picked} onClick={() => open(head.id)}>
                          <span className="runs-row-top">
                            <b className="grow" dir="auto">{head.title}</b>
                            <span className="small muted runs-time">{elapsed(head, now)}</span>
                          </span>
                          <span className="small muted runs-who" dir="ltr">{agentName(head.executor)} · {modelName(head.model)}</span>
                          {head.archivedAt && <span className="small runs-archived" dir="auto">🗄 {L("ארכיון", "Archived")} · {dayText(head.archivedAt)}</span>}
                          {head.failure && <FailureChip f={head.failure} flat />}
                          {head.lastStep && <span className="small runs-last" dir="auto">{describeStep(head.lastStep, getLocale() === "he")}</span>}
                          {head.branch && <span className="small muted runs-branch" dir="ltr">⎇ {head.branch}</span>}
                        </button>
                        {g.length > 1 && (
                          <>
                            <button type="button" className={`small runs-attempts${expanded ? " open" : ""}`} aria-expanded={expanded} onClick={() => toggleAttempts(key)}>
                              {expanded ? "▾" : "▸"} {L(`ניסיונות (${g.length})`, `Attempts (${g.length})`)}
                            </button>
                            {expanded && (
                              <ul className="runs-attempts-list">
                                {g.map((a) => (
                                  <li key={a.id}>
                                    <button type="button" className={`runs-attempt${a.id === picked ? " on" : ""}`} aria-pressed={a.id === picked} onClick={() => open(a.id)}>
                                      <span className="runs-attempt-state">
                                        <span className={`runs-dot ${STATE_TEXT[a.state].cls}`} aria-hidden />
                                        {L(STATE_ONE[a.state].he, STATE_ONE[a.state].en)}
                                      </span>
                                      <span className="small muted" dir="ltr">{agentName(a.executor)} · {modelName(a.model)}</span>
                                      <span className="small muted runs-time">{elapsed(a, now)}</span>
                                      {a.archivedAt && <span className="small runs-archived" dir="auto">🗄 {dayText(a.archivedAt)}</span>}
                                    </button>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </>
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
      <p className="small muted" dir="ltr">{agentName(run.executor)} · {modelName(run.model)}{run.branch ? ` · ⎇ ${run.branch}` : ""}</p>
      <div className="row wrap">
        {run.archivedAt ? (
          <span className="small runs-archived" dir="auto">🗄 {L("ארכיון", "Archived")} · {dayText(run.archivedAt)}</span>
        ) : (
          <button type="button" className="primary" disabled={busy} onClick={promote} title={L("הריצה תופיע ברשימת הצ'אטים ואפשר להמשיך לכתוב בה", "The run joins the chat list and you can keep writing in it")}>💬 {L("המשך כצ'אט", "Continue as a chat")}</button>
        )}
        {run.taskId && <a className="small" href={`#/task-inbox/${encodeURIComponent(run.taskId)}`}>📥 {L("המשימה", "The task")}</a>}
      </div>
      {run.failure && <FailureChip f={run.failure} />}
      <p className="small muted">🔒 {L("לקריאה בלבד", "Read-only")}</p>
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
  const { runs } = useRuns(false);
  const byTask = new Map<string, RunView>();
  // Newest first: the first run of a task is its newest.
  for (const r of runs ?? []) if (r.taskId && !byTask.has(r.taskId)) byTask.set(r.taskId, r);
  return byTask;
}

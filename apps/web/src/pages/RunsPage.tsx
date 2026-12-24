/**
 * The Runs page (#/runs): the task inbox's agent runs, kept out of the chat list (RESEARCH_LOG "Where agent task runs
 * live", 29.11). The list is grouped by state (working, needs approval, done, failed); a row opens the run's transcript,
 * read-only, beside the list on a wide screen and as its own page on a narrow one (the phone, the chat's side panel).
 * "Continue as a chat" takes the run's mark off, so it joins the chat list, and opens it there.
 *
 * The same page opens inside the chat (page-surface.ts, APP_PAGES), and over remote it asks the PC like every page.
 * {@link RunWidget} is the task card's small run link (TaskInboxPage.tsx).
 */
import { pollDelay } from "../poll";
import "../runs-page.css";
import { useEffect, useMemo, useState } from "react";
import { describeStep, EXECUTOR_NAMES, groupRunsByTask, RUN_STATES, safeRunLines, safeRunViews, type RunLine, type RunState, type RunView } from "@kesher/shared";
import { api } from "../api";
import type { RunActivity } from "@kesher/shared";
import { ApprovalCard } from "../ChatCards";
import { ControlApproval } from "../ControlApproval";
import { startPolling } from "../poll";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { FailureChip, WhyTasksFail } from "../FailureViews";
import { mergeById } from "../stable-rows";
import { useRowWindow } from "../list-window";
import { ShowMoreRows } from "../ShowMoreRows";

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

/** The runs, polled while the page is open (every 4 s while one works, else every 15 s). */
function useRuns(): { runs: RunView[] | null; failed: boolean; reload: () => void } {
  const [runs, setRuns] = useState<RunView[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const get = () =>
      api<unknown>("/api/runs?limit=200").then(
        (raw) => {
          if (!live) return;
          // A busy or restarting server can answer something that is not a list: keep the last list, never crash the page.
          // Each run checked once (safeRunViews): a run without its model or with a new state draws, never crashes.
          const r = Array.isArray(raw) ? safeRunViews(raw) : undefined;
          if (!r) {
            setFailed(true);
            timer = setTimeout(get, 15_000);
            return;
          }
          // Unchanged runs keep their old object, so memoised rows (and the task inbox cards) skip the redraw.
          setRuns((prev) => mergeById(prev ?? undefined, r) as RunView[]);
          setFailed(false);
          timer = setTimeout(get, pollDelay(r.some((x) => x.state === "working" || x.state === "approval") ? 4000 : 15_000, document.visibilityState === "hidden"));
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
  }, [tick]);
  return { runs, failed, reload: () => setTick((t) => t + 1) };
}

/**
 * The Runs page.
 *
 * @param props - `id`: the run to open (from `#/runs/<id>`).
 */
export function RunsPage({ id }: { id?: string }) {
  const { runs, failed, reload } = useRuns();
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
  // One row per task, its earlier attempts folded inside (open or closed per row).
  const sections = useMemo(() => {
    const groups = groupRunsByTask(runs ?? []);
    return RUN_STATES.map((state) => ({ state, groups: groups.filter((g) => g.head.state === state) }));
  }, [runs]);
  const groups = useMemo(() => sections.flatMap((section) => section.groups), [sections]);
  const pickedGroup = groups.find((g) => g.head.id === picked || g.attempts.some((a) => a.id === picked));
  const win = useRowWindow(groups, { step: 40, keep: (g) => g === pickedGroup });
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const toggle = (rid: string) => setExpanded((s) => { const n = new Set(s); if (!n.delete(rid)) n.add(rid); return n; });
  // An attempt that is picked (from a link) opens its row, so it can be seen.
  useEffect(() => {
    if (pickedGroup && pickedGroup.head.id !== picked) {
      const head = pickedGroup.head.id;
      setExpanded((s) => (s.has(head) ? s : new Set(s).add(head)));
    }
  }, [pickedGroup, picked]);
  return (
    <div className={`page stack runs${picked ? " runs-picked" : ""}`}>
      <div className="row wrap runs-head">
        <h1 className="grow">▶ {L("ריצות", "Runs")}</h1>
        <a className="small" href="#/task-inbox">📥 {L("תיבת משימות", "Task inbox")}</a>
      </div>
      <p className="small muted runs-intro" dir="auto">{L("משימות שסוכנים מריצים לבד. הן לא נכנסות לרשימת הצ'אטים; ״המשך כצ'אט״ מעביר ריצה לשם.", "Tasks agents run on their own. They stay out of the chat list; \"Continue as a chat\" moves one there.")}</p>
      {!!runs?.some((r) => r.state === "failed") && <WhyTasksFail />}
      {failed && !runs && <p className="small warn" role="alert">{L("אין חיבור למחשב. מנסה שוב…", "Cannot reach the PC. Trying again…")}</p>}
      {!runs && !failed && <p className="muted small" role="status">…</p>}
      {(runs || picked) && (
        <div className="runs-body">
          {runs && <div className="runs-list">
            {!runs.length && <p className="muted small runs-empty" dir="auto">{L("עוד אין ריצות. משימה מתיבת המשימות שסוכן מריץ תופיע כאן.", "No runs yet. A task-inbox task an agent runs shows up here.")}</p>}
            {sections.map(({ state: st, groups: sectionGroups }) => {
              const rows = win.rows.filter((g) => g.head.state === st);
              if (!rows.length) return null;
              return (
                <section key={st} className="runs-group" aria-label={L(STATE_TEXT[st].he, STATE_TEXT[st].en)}>
                  <h2 className="small"><span className={`runs-dot ${STATE_TEXT[st].cls}`} aria-hidden />{L(STATE_TEXT[st].he, STATE_TEXT[st].en)} <span className="muted">· {sectionGroups.length}</span></h2>
                  {rows.map((g) => {
                    const r = g.head;
                    const shown = expanded.has(r.id);
                    return (
                      <div key={r.id} className="runs-item">
                        <button type="button" className={`runs-row${r.id === picked ? " on" : ""}`} aria-pressed={r.id === picked} onClick={() => open(r.id)}>
                          <span className="runs-row-top">
                            <b className="grow" dir="auto">{r.title}</b>
                            <span className="small muted runs-time">{elapsed(r, now)}</span>
                          </span>
                          <span className="small muted runs-who" dir="ltr">{agentName(r.executor)} · {modelName(r.model)}</span>
                          {r.failure && <FailureChip f={r.failure} flat />}
                          <RunProgress run={r} />
                          {r.branch && <span className="small muted runs-branch" dir="ltr">⎇ {r.branch}</span>}
                        </button>
                        {!!g.attempts.length && (
                          <>
                            <button type="button" className="ghost small runs-attempts-toggle" aria-expanded={shown} aria-controls={`runs-att-${r.id}`} onClick={() => toggle(r.id)}>
                              {/* A line chevron that points to the reading side (▸ pointed backwards in Hebrew) and turns down when open. */}
                              <svg className="runs-chevron" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M4.5 2.5 8 6l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
                              {L(`${g.attempts.length} ניסיונות קודמים`, `${g.attempts.length} earlier ${g.attempts.length === 1 ? "attempt" : "attempts"}`)}
                            </button>
                            {shown && (
                              <div id={`runs-att-${r.id}`} className="runs-attempts" role="group" aria-label={L("ניסיונות קודמים", "Earlier attempts")}>
                                {g.attempts.map((a) => (
                                  <button key={a.id} type="button" className={`runs-row runs-attempt${a.id === picked ? " on" : ""}`} aria-pressed={a.id === picked} onClick={() => open(a.id)}>
                                    <span className="runs-row-top">
                                      <span className={`runs-dot ${STATE_TEXT[a.state].cls}`} aria-hidden />
                                      <span className="small grow runs-who" dir="ltr">{agentName(a.executor)} · {modelName(a.model)}</span>
                                      <span className="small muted runs-time">{L(STATE_ONE[a.state].he, STATE_ONE[a.state].en)} · {elapsed(a, now)}</span>
                                    </span>
                                    {a.failure && <FailureChip f={a.failure} flat />}
                                  </button>
                                ))}
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    );
                  })}
                </section>
              );
            })}
            <ShowMoreRows hidden={win.hidden} onMore={win.more} />
          </div>}
          {picked && <RunTranscript key={picked} id={picked} run={run} loaded={!!runs} onBack={() => open(undefined)} onContinued={reload} />}
        </div>
      )}
    </div>
  );
}

function RunProgress({ run }: { run: RunView }) {
  const { steps, lastStep } = run;
  const label = steps?.current || (lastStep && describeStep(lastStep, getLocale() === "he"));
  if (!steps && !label) return null;
  return <span className="small runs-last" dir="auto">
    {steps && <bdi>{steps.done}/{steps.total} {L("שלבים", "steps")} </bdi>}{label}
  </span>;
}

/**
 * One run's live activity, approvals and transcript.
 *
 * @param props - The selected ID, run metadata once loaded, and callbacks for closing or continuing the run.
 */
function RunTranscript({ id, run, loaded, onBack, onContinued }: { id: string; run: RunView | undefined; loaded: boolean; onBack: () => void; onContinued: () => void }) {
  const [lines, setLines] = useState<RunLine[] | null>(null);
  const [activity, setActivity] = useState<RunActivity>();
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const live = run?.state === "working" || run?.state === "approval";
  useEffect(() => {
    let on = true;
    const get = () => api<{ lines?: unknown; activity?: RunActivity }>(`/api/runs/${encodeURIComponent(id)}/transcript`).then((r) => {
      if (!on) return;
      setLines(safeRunLines(r?.lines));
      setActivity(r?.activity);
      setStale(false);
    }, () => {
      if (on) setStale(true);
    });
    // A live run is followed every 4 s (10 s while the tab is hidden, never two reads at once: poll.ts); a finished one is read once.
    const stop = live ? startPolling(get, 4000) : (void get(), undefined);
    return () => {
      on = false;
      stop?.();
    };
  }, [id, live]);
  if (!run) {
    return loaded ? <div className="card runs-side"><p className="muted small" role="status">{L("הריצה לא נמצאה (אולי כבר הועברה לצ'אט).", "Run not found (it may have moved to a chat already).")}</p><button type="button" onClick={onBack}>‹ {L("לכל הריצות", "All runs")}</button></div> : null;
  }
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
        <button type="button" className="primary" disabled={busy} onClick={promote} title={L("הריצה תופיע ברשימת הצ'אטים ואפשר להמשיך לכתוב בה", "The run joins the chat list and you can keep writing in it")}>💬 {L("המשך כצ'אט", "Continue as a chat")}</button>
        {run.taskId && <a className="small" href={`#/task-inbox/${encodeURIComponent(run.taskId)}`}>📥 {L("המשימה", "The task")}</a>}
      </div>
      {stale && <p role="alert">{L("עדכון הריצה נכשל", "Could not refresh this run")}</p>}
      {live && <div role="status" style={{ overflowWrap: "anywhere" }}>
        <RunProgress run={run} />
        {activity?.current && <div dir="ltr">{activity.current}</div>}
      </div>}
      {activity && activity.changes.length > 0 && (
        <details className="card small">
          <summary>
            {activity.receipt ? L("שינויים", "Changes") : L("עריכות מצטברות", "Cumulative edits")}
            {" · "}{activity.changes.length} {L("קבצים", "files")}{" "}
            <bdi dir="ltr">+{activity.changes.reduce((n, f) => n + f.added, 0)} −{activity.changes.reduce((n, f) => n + f.removed, 0)}</bdi>
          </summary>
          {activity.changes.map((f) => <div key={f.path} dir="ltr" style={{ overflowWrap: "anywhere" }}>{f.path} +{f.added} −{f.removed}</div>)}
        </details>
      )}
      {live && !stale && activity?.approvals.map((ev) => ev.control
        ? <ControlApproval key={ev.requestId} convId={run.conversationId} ev={ev} pending />
        : <ApprovalCard key={ev.requestId} convId={run.conversationId} ev={ev} pending />)}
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
  const { runs } = useRuns();
  // Rebuilt only when the runs change, so the same map (and the same run objects) reach the cards between polls.
  return useMemo(() => {
    const byTask = new Map<string, RunView>();
    // Newest first: the first run of a task is its newest.
    for (const r of runs ?? []) if (r.taskId && !byTask.has(r.taskId)) byTask.set(r.taskId, r);
    return byTask;
  }, [runs]);
}

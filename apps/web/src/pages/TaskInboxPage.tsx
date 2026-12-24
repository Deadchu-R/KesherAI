/**
 * The task inbox (`#/task-inbox`, `#/task-inbox/<id>`; packages/core/src/inbox-runner.ts): the queue of coding tasks
 * Claude (or Roee, or the Kesher Cloud hub) sent through the `kesher-inbox` branch, with each task's executor, state
 * and branch; the PC's "Run this task in Antigravity?" asks (answered here or on the phone, one tap = one task); the
 * quota card; "+ Task"; and a task's own page (spec, live plan, the policy's decisions, an asked step, the diff,
 * KesherAI's checks and the result). Everything goes through `/api/task-inbox`, so the phone in remote gets the same
 * page; at 390 px the table becomes cards.
 */
import { LoadState } from "../ui/LoadState";
import { lazy, memo, Suspense, useCallback, useDeferredValue, useEffect, useState, useTransition } from "react";
import { useDesignProposals } from "./design-proposals-data";
import { categoryLabel, TASK_CATEGORY_NAMES, type TaskCategory, BUSY_RUN_TEXT, dispatchConfigOf, RUN_ALL_KEY, describeStep, assignOfExecutor, INBOX_GIT_MISSING, RUN_STARTING_MS, WORK_LIST_STATUSES, type WorkListItem, type InboxSummaryState, designTabCount, type InboxResearchRow, type InboxTaskSummary, type InboxTaskView, type AntigravityQuota, filterBySensitivity, sensitivityCounts, type SensitivityFilter, safeInboxSummary, safeSummaryTask } from "@kesher/shared";
import { api } from "../api";
import { LocalAgentNotice } from "../LocalAgentNotice";
import { getLocale } from "../i18n";
import { toast } from "../library";
import { AssignPicker, CodexPick, ModelPick } from "../AssignPicker";
import { CategoryChip } from "../CategoryChip";
import { SensitivityChip, SensitivityFilterRow } from "../SensitivityChip";
import { ChipRow } from "../ui/ChipRow";
import { statusTone } from "../task-status-tone";
import { RunUndoButton } from "./RunUndoButton";
import { AgentBoardStrip } from "./AgentBoardStrip";
import { OneListSync } from "./OneListSync";
import { categoryChips } from "../category-chips";
import { DispatchBar, DispatchChat, PausedStrip, RankBadge, WhyButton } from "./Dispatcher";
import { orderLine, rankSlots } from "../dispatch-view";
import { ClaudeQuotaLine } from "../ClaudeCodeCard";
import { keepIfSame, startPolling } from "../poll";
import { mergeById } from "../stable-rows";
import { RunWidget, useTaskRuns } from "./RunsPage";
import { FailureChip, WhyTasksFail } from "../FailureViews";
import type { RunView } from "@kesher/shared";
import { statusPillHref } from "../task-status-link";
import { clipboardWrite } from "../clipboard";
import { RefreshNow } from "../RefreshNow";
import { WindowedRows } from "../ShowMoreRows";
import { etaText, TimeLeftCard } from "./TimeLeftCard";
import { QuestionBox } from "../QuestionBox";
import { barView } from "../provider-usage";
import type { ProviderQuota } from "@kesher/shared";
import { matchesQuery, taskSearchText, waitingForRun } from "../task-search";
import { INBOX_SUMMARY_PATH } from "../inbox-delta";

/** How many of the newest tasks the first request asks for, so the page shows rows at once on a slow computer. */
const FIRST_SCREEN_TASKS = 40;
import { PageBoundary } from "../PageBoundary";
import { EmptyState, LoadingRows } from "../ui/StateViews";
import { ago, BuiltButton, codexProp, executorChip, exName, forClaude, HandoffLine, L, modelProp, MovedLine, onlyProp, RunAsk, runTapped, startingNow, statusChip, StepsMeter, TaskPageLoading, type Act } from "./TaskInboxParts";

const DesignsTab = lazy(() => import("./DesignsTab").then((m) => ({ default: m.DesignsTab })));
const ResearchPrompt = lazy(() => import("../settings/GeminiReaderCard").then((m) => ({ default: m.ResearchPrompt })));
const AddTask = lazy(() => import("./TaskInboxAddTask"));

let taskPageModule: Promise<typeof import("./TaskPage")> | undefined;
const loadTaskPage = () => taskPageModule ??= import("./TaskPage").catch((error: unknown) => {
  taskPageModule = undefined;
  throw error;
});
const TaskPage = lazy(() => loadTaskPage().then((m) => ({ default: m.TaskPage })));
const preloadTaskPage = () => { void loadTaskPage().catch(() => undefined); };

const ResearchTab = lazy(() => import("./ResearchTab").then((m) => ({ default: m.ResearchTab })));
const CodeTab = lazy(() => import("./CodeTab").then((m) => ({ default: m.CodeTab })));
const GeminiCodeTab = lazy(() => import("./GeminiCodeTab").then((m) => ({ default: m.GeminiCodeTab })));
const GeminiBatchTabCard = lazy(() => import("./GeminiBatch").then((m) => ({ default: m.GeminiBatchTabCard })));
const ProviderUsage = lazy(() => import("../ProviderUsage").then((m) => ({ default: m.ProviderUsage })));

/** A token count in a short form (950, 1.5K, 42K, 3.4M). */
function tokShort(n: number): string {
  if (n >= 1_000_000) return `${Math.round(n / 100_000) / 10}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}K`;
  if (n >= 1000) return `${Math.round(n / 100) / 10}K`;
  return String(n);
}

/** The tokens column of a Claude Code row: total with cache reads, and the split in the tooltip. */
function tokenCell(t: InboxTaskSummary): { text: string; title: string } | null {
  const u = t.tokenUse;
  if (!u) return null;
  const total = u.input + u.cacheRead + u.cacheWrite + u.output;
  return { text: `${tokShort(total)} tok`, title: `input ${u.input} · cache read ${u.cacheRead} · cache write ${u.cacheWrite} · output ${u.output} · turns ${u.turns}` };
}

/** The model on a task's row: the one it ran on (with a fallback mark), or its pick before it runs. */
function modelLine(t: InboxTaskSummary): string | null {
  // OpenCode Go: the runner and its model ("OpenCode Go · kimi-k3"), set when the task starts.
  if (t.runBy === "opencode") return t.modelUsed?.replace(/^OpenCode Go · /, "") ?? null;
  // GhostCLI: its model ("GhostCLI · claude-opus-5-5"), or the task's pick before it runs.
  if (t.runBy === "ghostcli") return t.modelUsed?.replace(/^GhostCLI · /, "") ?? t.model?.replace(/^ghostcli\//, "") ?? null;
  if (t.runBy === "claude") return t.modelUsed?.replace(/^Claude Code · /, "") ?? null;
  if (t.runBy !== "antigravity") return null;
  if (t.modelUsed) return `${t.modelFallback ? "↘ " : ""}${t.modelUsed}`;
  return t.model ?? null;
}

/** The provider filter's order. */
const PROVIDERS = ["ghostcli", "opencode", "opencode-free", "zai", "openrouter", "cloudflare", "nvidia", "gemini", "antigravity", "local", "claude", "opus"];

/**
 * Who does (or did) a task, by provider: the model it ran on when that says more than the executor (GhostCLI, the free
 * services, OpenCode's free model), else the executor.
 *
 * @param t - The task.
 */
function providerOf(t: InboxTaskSummary): string {
  const m = t.modelUsed ?? "";
  if (t.runBy === "ghostcli" || /ghostcli\/|^GhostCLI · /.test(m)) return "ghostcli";
  if (/fc-zhipu|zai\//i.test(m)) return "zai";
  if (/openrouter/i.test(m)) return "openrouter";
  if (/cloudflare/i.test(m)) return "cloudflare";
  if (/nvidia/i.test(m)) return "nvidia";
  if (/beam-free/i.test(m)) return "opencode-free";
  return t.runBy ?? t.executor ?? "";
}

/** A provider's shown name. */
function providerName(p: string): string {
  const names: Record<string, [string, string]> = {
    ghostcli: ["👻 GhostCLI", "👻 GhostCLI"], opencode: ["◈ OpenCode Go", "◈ OpenCode Go"], "opencode-free": ["◈ OpenCode (חינם)", "◈ OpenCode (free)"],
    zai: ["Z.ai", "Z.ai"], openrouter: ["OpenRouter", "OpenRouter"], cloudflare: ["Cloudflare", "Cloudflare"], nvidia: ["NVIDIA", "NVIDIA"],
    gemini: ["✧ Gemini", "✧ Gemini"], antigravity: ["✦ Antigravity", "✦ Antigravity"], local: ["◆ מודל מקומי", "◆ Local model"], claude: ["✳ Claude Code", "✳ Claude Code"], opus: ["✷ Claude", "✷ Claude"],
  };
  return names[p] ? L(...names[p]!) : p;
}

/**
 * A running task's latest steps in its queue row (r-20261201-195): collapsed by default, loaded and refreshed every
 * 4 s only while it is open (the list leaves `stepLog` out), newest first.
 *
 * @param props.id - The task.
 */
function LiveSteps({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const [steps, setSteps] = useState<InboxTaskView["stepLog"]>();
  useEffect(() => {
    if (!open) return;
    const get = () => api<unknown>(`/api/task-inbox/tasks/${encodeURIComponent(id)}`).then((r) => setSteps((safeSummaryTask(r) as InboxTaskView | undefined)?.stepLog ?? []), () => undefined);
    return startPolling(get, 4000, { whenHidden: "pause" });
  }, [open, id]);
  return (
    <details className="small tinbox-live" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{L("צעדים אחרונים", "Latest steps")}</summary>
      {open && (steps?.length
        ? <ol className="tinbox-doing-list">{[...steps].reverse().slice(0, 5).map((x, i) => <li key={`${x.at}-${i}`} className={`${i === 0 ? "now" : "muted"}${x.error ? " err" : ""}`} dir="auto">{describeStep(x, getLocale() === "he")}<span className="muted"> · {ago(Date.now() - x.at)}</span></li>)}</ol>
        : <span className="muted">{steps ? L("אין עדיין צעדים", "No steps yet") : "…"}</span>)}
    </details>
  );
}

const fromName = (f: InboxTaskSummary["from"]) => ({ claude: "Claude", roee: L("רועי", "Roee"), "self-work": L("עבודה עצמית", "self-work"), hub: L("ענן Kesher", "Kesher Cloud"), device: L("מכשיר אחר", "another device") })[f];

const clock = (at: number) => new Date(at).toLocaleTimeString(getLocale() === "he" ? "he-IL" : "en-GB", { hour: "2-digit", minute: "2-digit" });

/**
 * The page.
 *
 * @param props.id - A task to open on its own page.
 * @param props.initial - A state to draw before the first answer (the render test draws the page with it; made safe too).
 */
export function TaskInboxPage({ id, initial }: { id?: string; initial?: unknown }) {
  const [s, setS] = useState<InboxSummaryState | null>(() => (initial === undefined ? null : safeInboxSummary(initial)));
  const [loadFailed, setLoadFailed] = useState(false);
  const [filter, setFilter] = useState<"all" | "open" | "waiting" | "running" | "ask" | "ended">("open");
  const [prov, setProv] = useState("");
  /** The search box: finds a task by id (partial), title, goal text, executor, status or category, across every filter. */
  const [q, setQ] = useState("");
  // The list filters by a deferred copy: typing stays quick while hundreds of tasks are searched (React draws it after).
  const dq = useDeferredValue(q);
  // The list carries only a task's first 120 goal characters; the server searches the whole goal (core
  // inbox-light.ts searchGoalIds) and answers just the ids, which also count as found.
  const [goalHits, setGoalHits] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const word = dq.trim();
    if (word.length < 2) { setGoalHits((h) => (h.size ? new Set() : h)); return; }
    let stale = false;
    const timer = setTimeout(() => void api<{ ids: string[] }>(`/api/task-inbox/search?q=${encodeURIComponent(word.slice(0, 200))}`).then((r) => { if (!stale) setGoalHits(new Set(r.ids)); }, () => { if (!stale) setGoalHits(new Set()); }), 250);
    return () => { stale = true; clearTimeout(timer); };
  }, [dq]);
  /** A category chip's filter ("" = every category). */
  const [cat, setCat] = useState<TaskCategory | "">("");
  /** The sensitivity filter (all / sensitive / clean); it keeps the list's category order. */
  const [sens, setSens] = useState<SensitivityFilter>("all");
  /** Tasks, Research ("מחקרים": Gemini prompts to paste and their status, ResearchTab.tsx) or Code ("קוד": the PRs, CodeTab.tsx). */
  const [view, setView] = useState<"tasks" | "research" | "deep" | "code" | "gcode" | "design" | "usage">(() => (id ? "tasks" : location.hash.includes("?usage") ? "usage" : location.hash.includes("?deep") ? "deep" : location.hash.includes("research") ? "research" : location.hash.includes("?gcode") ? "gcode" : location.hash.includes("?code") ? "code" : location.hash.includes("?design") ? "design" : "tasks"));
  const designs = useDesignProposals();
  const [adding, setAdding] = useState(false);
  const [addPending, startAdding] = useTransition();
  useEffect(() => {
    if (id) preloadTaskPage();
  }, [id]);
  const [chat, setChat] = useState(false);
  const [busy, setBusy] = useState(false);
  /** Bumped when a "Starting…" label may expire, so the memo rows are drawn again (the clock is not a prop). */
  const [, setTick] = useState(0);
  /** The task whose Run the PC refused because another one runs: its row says so and offers "Add to queue". */
  const [busyRun, setBusyRun] = useState<string | undefined>();
  // Each task's newest agent run (one request for the whole list): the card's "Open run" (RunsPage.tsx).
  const runs = useTaskRuns();
  // The same answer keeps the old object, so a poll that changed nothing does not re-draw every row (poll.ts keepIfSame).
  // A changed answer keeps the old object of every task that did not change (stable-rows.ts), so the memo rows skip them.
  const take = (old: InboxSummaryState | null, r: InboxSummaryState): InboxSummaryState => { if (!old) return r; const k = keepIfSame(old, r); return k === r ? { ...r, tasks: mergeById(old.tasks, r.tasks) as InboxSummaryState["tasks"] } : k; };
  // Every answer is made safe once (shared inbox-summary.ts): an older PC, the relay or a hand-written task file may
  // leave out or null any field, and a row must never throw on it.
  const load = useCallback(() => void api<unknown>(INBOX_SUMMARY_PATH).then((raw) => { const r = safeInboxSummary(raw); setS((old) => take(old, r)); setLoadFailed(false); }, () => setLoadFailed(true)), []);
  // The first screenful at once: a short page of the newest tasks is asked beside the whole list and shown if it
  // comes first (the server shapes only these; the rest follows by itself). A whole list that came first stays.
  useEffect(() => {
    if (s) return;
    let stale = false;
    void api<unknown>(`${INBOX_SUMMARY_PATH}&limit=${FIRST_SCREEN_TASKS}&offset=0`).then((raw) => { if (!stale) setS((old) => old ?? safeInboxSummary(raw)); }, () => undefined);
    return () => { stale = true; };
  }, []);
  // Every 3 s while the tab is open, every 10 s while it is hidden (poll.ts); the answer is a light list with an ETag.
  useEffect(() => {
    return startPolling(load, 3000, { whenHidden: "pause" });
  }, []);
  // Stable (only setters and `load` inside), so the memo rows are not drawn again because of it.
  const act = useCallback(async (path: string, body: unknown = {}, runOf?: string) => {
    setBusy(true);
    // A Run tap: the card shows "Starting…" at once and again plain Run after 60 s at the latest.
    if (runOf) {
      runTapped.set(runOf, Date.now());
      setTimeout(() => { setTick((n) => n + 1); load(); }, RUN_STARTING_MS + 200);
    }
    try {
      await api(path, { method: "POST", body });
    } catch (e) {
      if (runOf) runTapped.delete(runOf);
      if (runOf && (e as Error).message === BUSY_RUN_TEXT.he) setBusyRun(runOf);
      else toast((e as Error).message);
    } finally {
      setBusy(false);
      load();
    }
  }, [load]);
  const clearBusyRun = useCallback(() => setBusyRun(undefined), []);
  const designCount = designTabCount(s?.tasks ?? [], designs.items ?? []);
  const cn = s?.counts;
  /** A tab's count chip (the Designs style); a tab shows its 0 too. */
  const tab = (v: typeof view, icon: string, he: string, en: string, n?: number) => (
    <button type="button" role="tab" aria-selected={view === v} className={`chip-text tinbox-tab${view === v ? " on" : ""}`} onClick={() => setView(v)}>{icon} {L(he, en)}{n !== undefined && <span className="tinbox-chip"> {n}</span>}</button>
  );
  const tabs = (
    <div className="row wrap tinbox-views" role="tablist">
      {tab("tasks", "📥", "משימות", "Tasks", cn?.tasks ?? 0)}
      {tab("research", "🔬", "מחקרים", "Research", cn?.research ?? 0)}
      {tab("deep", "🔭", "מחקרים מעמיקים", "Deep Research", cn?.deep ?? 0)}
      {tab("code", "🧩", "קוד", "Code", cn?.code ?? 0)}
      {tab("gcode", "✧", "Gemini קוד", "Gemini code", cn?.gcode ?? 0)}
      {tab("design", "🎨", "עיצובים", "Designs", designCount)}
      {tab("usage", "📊", "ספקים", "Providers")}
    </div>
  );
  if (view !== "tasks" && !id) {
    const content = {
      research: <><GeminiBatchTabCard kind="research" /><ResearchTab /></>,
      deep: <><GeminiBatchTabCard kind="deep" /><ResearchTab mode="deep" /></>,
      design: <><GeminiBatchTabCard kind="design" /><PageBoundary page="task-inbox:designs" compact><DesignsTab tasks={s?.tasks ?? []} proposals={designs.items ?? []} reload={designs.reload} /></PageBoundary></>,
      usage: <ProviderUsage />,
      gcode: <><GeminiBatchTabCard kind="code" /><GeminiCodeTab /></>,
      code: <CodeTab />,
    };
    return (
      <div className="page stack tinbox">
        <h1>📥 {L("תיבת משימות", "Task inbox")}</h1>
        {tabs}
        <Suspense fallback={<LoadingRows what={L("את התצוגה", "the view")} />}>{content[view]}</Suspense>
      </div>
    );
  }
  if (!s) {
    if (id && !loadFailed) return <TaskPageLoading id={id} task={undefined} />;
    return <div className="page"><h1>📥 {L("תיבת משימות", "Task inbox")}</h1>{tabs}<LoadState failed={loadFailed} what={L("המשימות", "the tasks")} onRetry={load} /></div>;
  }
  if (id) return (
    <Suspense fallback={<TaskPageLoading id={id} task={s.tasks.find((task) => task.id === id)} />}>
      <TaskPage id={id} state={s} act={act} busy={busy} run={runs.get(id)} fromName={fromName} />
    </Suspense>
  );

  // Open: everything not finished — waiting, queued, running, waiting for an answer, or put off until a model is free
  // (Roee, 26.11). A task put off by a quota waits; it is not ended.
  const ENDED = ["done", "partial", "failed", "declined", "skipped"];
  const inFilter = (t: InboxTaskSummary, f: typeof filter): boolean =>
    f === "all" ? true
    : f === "open" ? !ENDED.includes(t.status)
    : f === "waiting" ? t.status === "waiting" || t.status === "queued" || t.status === "deferred-quota" || t.status === "held"
    : f === "running" ? t.status === "running"
    : f === "ask" ? t.status === "needs-approval" || !!t.runAsk
    : ENDED.includes(t.status);
  const counts = {
    all: s.tasks.length,
    open: s.tasks.filter((t) => inFilter(t, "open")).length,
    waiting: s.tasks.filter((t) => inFilter(t, "waiting")).length,
    running: s.tasks.filter((t) => inFilter(t, "running")).length,
    ask: s.tasks.filter((t) => inFilter(t, "ask")).length,
    ended: s.tasks.filter((t) => inFilter(t, "ended")).length,
  };
  const provs = [...new Set(s.tasks.map(providerOf))].sort((a, b) => PROVIDERS.indexOf(a) - PROVIDERS.indexOf(b));
  // Waiting rows the dispatcher ranked go in its order (dispatch-view.ts rankSlots); the others stay where they are.
  // A search looks through every task (an ended one too), whatever filter is on.
  const searching = dq.trim() !== "";
  const found = (t: InboxTaskSummary): boolean => {
    if (goalHits.has(t.id)) return true;
    const c = t.category && Object.hasOwn(TASK_CATEGORY_NAMES, t.category) ? TASK_CATEGORY_NAMES[t.category] : undefined;
    return matchesQuery(taskSearchText(t, [...(t.researchNo !== undefined ? [`#${t.researchNo}`] : []), statusChip(t).text, executorChip(t.runBy, t.kind).text, exName(t.runBy), ...(c ? [c.he, c.en] : [])]), dq);
  };
  const shown = searching ? rankSlots(s.tasks.filter(found)) : rankSlots(filterBySensitivity(s.tasks.filter((t) => inFilter(t, filter) && (!prov || providerOf(t) === prov) && (!cat || t.category === cat)), sens));
  // "Waiting for my approval": Antigravity tasks that start only on Roee's own Run tap (never by themselves).
  const toApprove = waitingForRun(s.tasks);
  const asks = s.tasks.filter((t) => t.runAsk && t.runAsk.until > Date.now());
  const local = s.tasks.filter((t) => t.runBy === "local").length;
  // "Run all (N)": the Antigravity tasks that wait for Run, from two up, on this computer (the first runs, the rest queue
  // and the PC then asks "Next in line — Start?" for each: nothing starts without its own Start).
  const runAll = s.runHere ? s.tasks.filter((t) => t.runBy === "antigravity" && t.status === "waiting" && !t.runAsk?.next && !startingNow(t) && !/^Queued/.test(t.note ?? "")) : [];
  const put = (body: Record<string, unknown>) => void api("/api/task-inbox/settings", { method: "PUT", body }).then(load, (e) => toast((e as Error).message));

  return (
    <div className="page stack tinbox">
      <div className="row tinbox-head" style={{ position: "relative" }}>
        <h1 className="grow">📥 {L("תיבת משימות", "Task inbox")}</h1>
        <span className="tinbox-chip">✦ {L("Antigravity היום:", "Antigravity today:")} <b>{s.today.used}/{s.settings.dailyCap}</b></span>
        <span className="tinbox-chip hide-phone">{L("◆ מודל מקומי:", "◆ Local model:")} {local}</span>
        <label className="row small">
          <input type="checkbox" checked={s.settings.enabled} onChange={(e) => put({ enabled: e.target.checked })} /> {L("התיבה פעילה", "Inbox on")}
        </label>
        <button type="button" disabled={!s.settings.enabled} onClick={() => put({ paused: !s.settings.paused })}>{s.settings.paused ? L("▶ המשך", "▶ Resume") : L("⏸ השהה", "⏸ Pause")}</button>
        <button type="button" className="primary" aria-busy={addPending} onClick={() => startAdding(() => setAdding(true))}>{L("＋ משימה", "＋ Task")}</button>
        {addPending && (
          <div className="card" style={{ position: "absolute", insetBlockStart: "100%", insetInlineEnd: 0, width: "min(14rem, 100%)", zIndex: 1 }}>
            <LoadingRows what={L("את הטופס", "the form")} rows={1} />
          </div>
        )}
      </div>
      {tabs}
      <QuestionBox />
      {toApprove.length > 0 && <PageBoundary page="task-inbox:approve" compact><ApproveSection tasks={toApprove} state={s} act={act} busy={busy} /></PageBoundary>}
      <AgentBoardStrip />
      <DispatchBar s={s} put={put} onChat={() => setChat(true)} />
      <PausedStrip s={s} put={put} />
      {s.tasks.some((x) => x.failure) && <WhyTasksFail />}

      <div className="row wrap small tinbox-status">
        <span className={`tinbox-chip wrap ${s.busy.free ? "good" : "warn"}`}>● {s.busy.free ? L("המחשב פנוי", "The PC is free") : L("המחשב עסוק", "The PC is busy")}{s.busy.reasons.length ? `: ${s.busy.reasons.join(", ")}` : s.busy.gpu !== undefined ? `: GPU ${s.busy.gpu}%` : ""}{!s.busy.free && L(" · Antigravity רץ בכל זאת (בענן)", " · Antigravity still runs (in the cloud)")}</span>
        {s.loop && s.loop.state !== "off" && (
          <a href="#/settings/inbox" className={`tinbox-chip ${s.loop.state === "running" ? "good" : "warn"}`} title={L("הגדרות ← תיבת משימות ← לולאת העבודה", "Settings → Task inbox → Work loop")}>
            ↻ {s.loop.state === "running" ? L("לולאה: פועלת", "Loop: running") : L(`לולאה: מושהית עד ${s.loop.until ? clock(s.loop.until) : "?"}`, `Loop: paused until ${s.loop.until ? clock(s.loop.until) : "?"}`)}
            {s.loop.why && <span className="muted"> · {s.loop.why === "cap" ? L("הסף היומי", "today's limit") : L("מכסה", "quota")}</span>}
          </a>
        )}
        {s.window && !s.window.open && (
          <a href="#/settings/inbox" className="tinbox-chip warn wrap" title={L("הגדרות ← תיבת משימות ← שעות עבודה אוטונומית", "Settings → Task inbox → Autonomous work hours")}>
            🌙 {L(`העבודה האוטונומית תתחדש ב-${s.window.resumeAt ?? ""}`, `Autonomous work resumes at ${s.window.resumeAt ?? ""}`)}
          </a>
        )}
        {s.claude?.installed && <a href="#/connections" className={`tinbox-chip ${s.claude.blocked ? "warn" : ""}`}><ClaudeQuotaLine s={s.claude} max={{ fiveHour: s.settings.claude?.fiveHourMax ?? 80, week: s.settings.claude?.weekMax ?? 85 }} /></a>}
        <span className="tinbox-chip" dir="ltr">⟳ {s.settings.branch}{s.lastFetch ? ` · ${ago(Date.now() - s.lastFetch)}` : ""}</span>
        <RefreshNow onRefreshed={load} lastChecked={s.lastFetch} />
      </div>
      {s.lastError && (
        <p className="small tinbox-err" dir="auto">
          {s.lastError === INBOX_GIT_MISSING
            ? L("Git לא מותקן במחשב (או שלא נמצא): התקן את Git for Windows מ-git-scm.com (או winget install Git.Git) והפעל מחדש את KesherAI.", "Git for Windows is not installed / not found: install it from git-scm.com (or winget install Git.Git) and restart KesherAI.")
            : s.lastError}
        </p>
      )}
      {typeof (s as { total?: number }).total === "number" && s.tasks.length < (s as { total?: number }).total! && (
        <p className="small muted" role="status" aria-busy="true" dir="auto" style={{ overflowWrap: "anywhere" }}>⏳ {L(`מוצגות ${s.tasks.length} המשימות החדשות מתוך ${(s as { total?: number }).total}. השאר נטענות ברקע.`, `Showing the newest ${s.tasks.length} of ${(s as { total?: number }).total} tasks. The rest are loading in the background.`)}</p>
      )}
      {!s.settings.repo && <p className="muted">{L("עוד לא נבחר פרויקט. ", "No project yet. ")}<a href="#/settings/inbox">{L("הגדרות ← תיבת משימות", "Settings → Task inbox")}</a></p>}

      <TermsNote />

      {s.agQuota && <AgQuotaLine q={s.agQuota} />}
              {!s.agQuota && s.agQuotaWhy && <p className="small muted" dir="auto">✦ {L("מכסת Antigravity לא נקראה:", "Antigravity's quota was not read:")} <span dir="ltr">{s.agQuotaWhy}</span></p>}
              <ProviderMeterStrip />

      {s.quota && (
        <section className="card tinbox-quota">
          <p><b>⏸ {L(`הגעת למכסה של Gemini. Antigravity יוכל לעבוד שוב ב-${clock(s.quota.until)} (${ago(Date.now() - s.quota.until)})`, `You reached Gemini's quota. Antigravity can work again at ${clock(s.quota.until)} (${ago(Date.now() - s.quota.until)})`)}{s.quota.estimated ? L(" · הערכה", " · estimate") : ""}</b></p>
          {s.quota.taskId && <p className="small muted">{L(`המשימה ${s.quota.taskId} נעצרה באמצע. מה שנעשה נשמר בענף חלקי, ושום דבר לא נדחף ל-main.`, `Task ${s.quota.taskId} stopped midway. What was done is kept on a partial branch, and nothing went to main.`)}</p>}
          {s.quota.taskId && (
            <div className="row wrap">
              <button type="button" disabled={busy} onClick={() => void act(`/api/task-inbox/tasks/${s.quota!.taskId}/reassign`, { to: "local" })}>{L("◆ העבר למודל המקומי", "◆ Move to the local model")}</button>
              {s.opencode?.ready && s.settings.opencode?.enabled && <button type="button" disabled={busy} onClick={() => void act(`/api/task-inbox/tasks/${s.quota!.taskId}/reassign`, { to: "opencode" })}>{L("◈ העבר ל-OpenCode Go", "◈ Move to OpenCode Go")}</button>}
              <button type="button" disabled={busy} onClick={() => void act(`/api/task-inbox/tasks/${s.quota!.taskId}/reassign`, { to: "opus" })}>{L("✷ החזר ל-Claude (סוכן Opus)", "✷ Give back to Claude (Opus agent)")}</button>
            </div>
          )}
          <p className="small muted">{L("גם אחרי זה זה לא ירוץ לבד: ההפעלה תמיד בלחיצה שלך. המודל המקומי ממשיך כרגיל.", "Even then it will not run by itself: it always starts on your tap. The local model goes on as usual.")}</p>
        </section>
      )}

      {/* A local-model task only runs while the local agent (self-work) does. */}
      {s.tasks.some((t) => t.runBy === "local" && t.status === "queued") && <LocalAgentNotice className="tinbox-local-off" />}

      <PageBoundary page="task-inbox:asks" compact>{asks.map((t) => <RunAsk key={t.id} source={fromName(t.from)} t={t} state={s} act={act} busy={busy} />)}</PageBoundary>

      {runAll.length > 1 && (
        <div className="row wrap tinbox-runall">
          <RunUndoButton id={RUN_ALL_KEY} primary={false} disabled={busy} label={<>▶ {L(`הפעל הכל (${runAll.length})`, `Run all (${runAll.length})`)}</>} send={() => void (async () => { for (const [i, t] of runAll.entries()) await act(`/api/task-inbox/tasks/${t.id}/${i === 0 ? "run" : "queue"}`, {}, i === 0 ? t.id : undefined); })()} />
          <span className="small muted">{L("הראשונה רצה, השאר נכנסות לתור.", "The first runs, the rest join the queue.")}</span>
        </div>
      )}

      <QueuePanel state={s} put={put} />

      <Suspense fallback={null}>
        {adding && <AddTask onDone={() => { setAdding(false); load(); }} />}
      </Suspense>

      <div className="row tinbox-search" role="search">
        <input type="search" className="grow" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && shown[0]) location.hash = `#/task-inbox/${shown[0].id}`; if (e.key === "Escape") setQ(""); }} placeholder={L("חיפוש: מספר, שם, תוכן, מבצע, מצב או קטגוריה…", "Search: number, title, goal, executor, state or category…")} aria-label={L("חיפוש משימות", "Search tasks")} dir="auto" />
        {searching && <button type="button" className="chip-text" onClick={() => setQ("")} aria-label={L("נקה חיפוש", "Clear search")}>✕</button>}
      </div>
      {searching && <p className="small muted" role="status">{L(`נמצאו ${shown.length} משימות (מכל המצבים). Enter פותח את הראשונה.`, `${shown.length} found (in every state). Enter opens the first.`)}</p>}
      {!searching && <>
      <div className="tinbox-cats">
        <ChipRow label={L("סינון לפי קטגוריה", "Filter by category")} selected={cat ? [cat] : []} onToggle={(k) => setCat(cat === k ? "" : (k as TaskCategory))}
          options={categoryChips(cn?.categories).map(({ id, count }) => ({ id, label: categoryLabel(id, getLocale() === "he"), ...(count ? { count } : {}) }))} />
      </div>
      <div className="row wrap tinbox-filters">
        <ChipRow label={L("סינון לפי מצב", "Filter by status")} selected={[filter]} onToggle={(k) => setFilter(k as typeof filter)}
          options={([["open", "פתוחות", "Open"], ["all", "הכול", "All"], ["waiting", "ממתינות", "Waiting"], ["running", "רצות", "Running"], ["ask", "צריך אישור", "Needs approval"], ["ended", "הסתיימו", "Ended"]] as const).map(([k, he, en]) => ({ id: k, label: L(he, en), count: counts[k] }))} />
        <SensitivityFilterRow value={sens} counts={sensitivityCounts(s.tasks.filter((t) => inFilter(t, filter)))} onChange={setSens} />
        <label className="row small">
          {L("ספק", "Provider")}
          <select value={prov} onChange={(e) => setProv(e.target.value)} aria-label={L("סינון לפי ספק", "Filter by provider")}>
            <option value="">{L("כולם", "All")}</option>
            {provs.map((p) => (
              <option key={p} value={p}>{providerName(p)} ({s.tasks.filter((t) => inFilter(t, filter) && providerOf(t) === p).length})</option>
            ))}
          </select>
        </label>
      </div>
      </>}

      {!prov && !cat && sens === "all" && <ResearchRows rows={(s.research ?? []).filter((r) => (searching ? matchesQuery(`${r.title} research מחקר Gemini`, dq) : filter === "all" || (filter === "open" ? r.state !== "done" : filter === "ended" ? r.state === "done" : filter === r.state)))} />}

      {s.eta && <TimeLeftCard eta={s.eta} ids={shown.map((t) => t.id)} />}

      <div className="card tinbox-table">
        <div className="tinbox-row tinbox-th small muted">
          <span>#</span><span>{L("משימה", "Task")}</span><span>{L("מבצע", "Executor")}</span><span>{L("מצב", "State")}</span><span>{L("ענף", "Branch")}</span><span />
        </div>
        {!shown.length && <p className="muted tinbox-empty">{searching ? L("לא נמצאה משימה כזו.", "No task matches.") : s.tasks.length ? L("אין משימות כאן.", "No tasks here.") : L("עוד אין משימות. Claude כותב אותן לענף kesher-inbox, או הוסף אחת כאן.", "No tasks yet. Claude writes them to the kesher-inbox branch, or add one here.")}</p>}
        {/* A row that still throws shows a small card with "Try again" here, and the rest of the page keeps working. */}
        <PageBoundary page="task-inbox:rows" compact>
          <WindowedRows items={shown} resetKey={`${filter}|${prov}|${cat}|${sens}|${dq}`} moreClassName="tinbox-more" render={(t) => <QueueRow key={t.id} t={t} estMinutes={s.eta?.tasks[t.id]?.estMinutes} etaAt={s.eta?.tasks[t.id]?.etaAt} run={runs.get(t.id)} state={s} act={act} busy={busy} onAssigned={load} busyRun={busyRun === t.id} starting={startingNow(t)} clearBusy={clearBusyRun} />} />
        </PageBoundary>
      </div>

      {chat && <DispatchChat s={s} onClose={() => setChat(false)} onChanged={load} />}
      <WorkListSend onSent={load} />
      <OneListSync onAdded={load} here={s.runHere} />

      <div className="row wrap small tinbox-legend">
        <span><span className="tinbox-ex agy">✦ Antigravity</span> {L("3–15 קבצים, משימה מוגדרת עם בדיקה", "3–15 files, a defined task with a check")}</span>
        <span><span className="tinbox-ex local">{L("◆ מודל מקומי", "◆ Local model")}</span> {L("1–2 קבצים, שינוי מכני", "1–2 files, a mechanical change")}</span>
        <span><span className="tinbox-ex opus">{L("✷ סוכן Opus", "✷ Opus agent")}</span> {L("קשה, מסוכן או אבטחה", "hard, risky or security")}</span>
      </div>
      <p className="small muted">↩ {L("כל משימה חוזרת כענף ב-GitHub. Claude בודק את השינויים ואת תוצאות הבדיקות, וממזג או מחזיר עם תיקון. KesherAI דוחף רק ענפי agy/* ואת kesher-inbox, אף פעם לא את main.", "Every task comes back as a branch on GitHub. Claude reviews the changes and the check results, and merges or sends it back with a fix. KesherAI pushes only agy/* branches and kesher-inbox, never main.")}</p>
    </div>
  );
}

/**
 * "Waiting for my approval" (ממתינות לאישורי), at the top of the Tasks tab: the Antigravity tasks that wait for Roee's
 * Run, each with its own "Run". Nothing here starts by itself and there is no "run all" loop: one tap = one task. On the
 * PC the tap runs it; on the phone it asks the PC (the same path as the task's row).
 */
function ApproveSection({ tasks, state, act, busy }: { tasks: InboxTaskSummary[]; state: InboxSummaryState; act: Act; busy: boolean }) {
  return (
    <section className="card stack tinbox-approve" aria-label={L("ממתינות לאישורי", "Waiting for my approval")}>
      <b>✋ {L("ממתינות לאישורי", "Waiting for my approval")} <span className="tinbox-chip">{tasks.length}</span></b>
      {tasks.map((t) => (
        <div key={t.id} className="row tinbox-approve-row" onMouseEnter={preloadTaskPage} onFocus={preloadTaskPage} onTouchStart={preloadTaskPage}>
          <a className="grow tinbox-approve-t" href={`#/task-inbox/${encodeURIComponent(t.id)}`} dir="auto"><span className="small muted" dir="ltr">{t.id}</span> {t.label?.name || t.title}</a>
          {startingNow(t) ? <button type="button" className="primary" disabled>{L("מתחיל…", "Starting…")}</button>
            : state.runHere ? <RunUndoButton id={t.id} disabled={busy} send={() => void act(`/api/task-inbox/tasks/${t.id}/run`, {}, t.id)} label={<>▶ {L("הפעל", "Run")}</>} />
            : t.runAsk ? <span className="small muted">{L("נשאל במחשב", "Asked on the PC")}</span>
            : <button type="button" className="primary" disabled={busy} onClick={() => void act(`/api/task-inbox/tasks/${t.id}/ask`)}>▶ {L("הפעל", "Run")}</button>}
        </div>
      ))}
    </section>
  );
}

/**
 * Claude's work list (docs/WORK_LIST.md), its open items, each with "Send to an agent" (board InboxWorkList): the
 * item becomes an inbox task for the chosen executor, or goes to a chat agent. Folded until opened.
 */
function WorkListSend({ onSent }: { onSent: () => void }) {
  const [items, setItems] = useState<WorkListItem[] | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (open && !items) void api<{ items: WorkListItem[] }>("/api/task-inbox/work-list").then((r) => setItems(r.items), () => setItems([]));
  }, [open, items]);
  const order = (i: WorkListItem) => WORK_LIST_STATUSES.indexOf(i.status);
  return (
    <section className="card stack tinbox-wl">
      <button type="button" className="link row" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <b className="grow">📋 {L("רשימת העבודה של Claude: לשלוח לסוכן", "Claude's work list: send to an agent")}</b>
        <span aria-hidden>{open ? "▴" : "▾"}</span>
      </button>
      {open && !items && <LoadingRows what={L("את רשימת העבודה", "the work list")} />}
      {open && items && !items.length && <EmptyState icon="box" text={L("אין פריטים פתוחים (או שאין פרויקט לתיבה).", "No open items (or no project for the inbox).")} />}
      {open && items && (
        <Suspense fallback={<LoadingRows what={L("את רשימת העבודה", "the work list")} />}>
          {[...items].sort((a, b) => order(a) - order(b) || a.order - b.order).map((i) => (
            <div key={i.id} className="tinbox-wl-item">
              <div className="grow tinbox-wl-t" dir="auto">
                <span className="small muted">{i.section} · </span>
                {i.title}
              </div>
              <ResearchPrompt topic={i.title} refText={`${i.section}: ${i.title}`.slice(0, 120)} compact />
              <AssignPicker id={i.id} label={L("שלח לסוכן", "Send to an agent")} onDone={onSent} />
            </div>
          ))}
        </Suspense>
      )}
    </section>
  );
}

/** Antigravity's quota as read on the PC: each model's share left, and when a used-up one fills again. */
function AgQuotaLine({ q }: { q: AntigravityQuota }) {
  const old = Date.now() - q.at > 60 * 60_000;
  return (
    <div className="small tinbox-agq" role="group" aria-label={L("המכסה של Antigravity", "Antigravity's quota")}>
      <b>✦ {L("מכסת Antigravity", "Antigravity quota")}</b>{" "}
      {q.models.map((m) => (
        <span key={m.name} className={`tinbox-chip${m.left <= 0 ? " tinbox-err" : ""}`} dir="ltr" title={m.name}>
          {m.name.replace(/\s*\(.*\)$/, "")} · {Math.round(m.left * 100)}%{m.left <= 0 && m.resetAt ? ` · ${L("מתחדש", "back")} ${new Date(m.resetAt).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })}` : ""}
        </span>
      ))}
      <span className="muted"> {old ? L("(קריאה ישנה)", "(old reading)") : L(`נקרא ${new Date(q.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`, `read ${new Date(q.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`)}</span>
    </div>
  );
}

/**
 * A compact strip at the top of the task inbox showing each active provider's remaining share and burn rate.
 * Fetches `/api/provider-quotas` on mount and polls every 60 s; reuses {@link barView} for the words.
 * Works at 390 px (chips wrap) and in remote (one API call).
 */
function ProviderMeterStrip() {
  const [items, setItems] = useState<ProviderQuota[]>([]);
  const [at, setAt] = useState(0);
  useEffect(() => {
    let stale = false;
    const load = () => void api<{ items: unknown[] }>("/api/provider-quotas").then((r) => {
      if (stale) return;
      const clean = (Array.isArray(r?.items) ? r.items : []).filter((x): x is ProviderQuota => !!x && typeof x === "object" && "id" in x && "state" in x);
      setItems(clean as ProviderQuota[]);
      setAt(Date.now());
    }, () => undefined);
    load();
    const t = setInterval(load, 60_000);
    return () => { stale = true; clearInterval(t); };
  }, []);
  if (!items.length) return null;
  const now = Date.now();
  const active = items.filter((q) => q.state !== "off");
  if (!active.length) return null;
  return (
    <div className="small tinbox-meter" role="group" aria-label={L("מד ספקים", "Provider meter")}>
      {active.map((q) => {
        // Each provider may have several bars (day/week/5h); pick the tightest (lowest share left).
        const bars = (q.bars ?? []).map((b) => barView(b, now));
        const tightest = bars.reduce<ReturnType<typeof barView> | undefined>((best, b) => {
          if (!best) return b;
          if (b.pct === undefined && best.pct !== undefined) return best;
          if (b.pct !== undefined && best.pct === undefined) return b;
          if (b.pct !== undefined && best.pct !== undefined && b.pct < best.pct) return b;
          return best;
        }, undefined);
        if (!tightest) return null;
        const name = providerName(q.id);
        const warn = q.state === "out" || q.state === "low";
        return (
          <span key={q.id} className={`tinbox-chip${warn ? " tinbox-err" : ""}`} dir="ltr" title={`${name}: ${tightest.left.en}${tightest.reset ? ` · ${tightest.reset.en}` : ""}${tightest.burn ? ` · ${tightest.burn.en}` : ""}`}>
            {name} · {tightest.pct !== undefined ? `${tightest.pct}%` : tightest.left.en}{tightest.reset ? ` · ${tightest.reset.en}` : ""}
          </span>
        );
      })}
      {at > 0 && <span className="muted"> {L(`נקרא ${new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`, `read ${new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`)}</span>}
    </div>
  );
}

/** Why the last run did not succeed, for the task's box: kept after it goes back to the queue, hidden once it is done or running. */
function failLine(t: InboxTaskSummary): string | undefined {
  if (!t.lastFail || t.status === "done" || t.status === "running") return undefined;
  const word = t.lastFail.status === "deferred-quota" ? L("נדחתה", "Put off") : t.lastFail.status === "partial" ? L("הסתיימה חלקית", "Partly done") : L("לא הצליחה", "Did not succeed");
  return `⚠ ${word} (${new Date(t.lastFail.at).toLocaleString()}): ${t.lastFail.note}`;
}

/** Google's terms for a personal plan, in one short note (docs/RESEARCH_LOG.md, the 2026-11-19 terms entry). */
function TermsNote() {
  return (
    <p className="small muted tinbox-terms">
      {L("Antigravity רץ רק כשאתה לוחץ \"הפעל\" (במחשב, או בתשובה לשאלה בטלפון), משימה אחת בכל לחיצה, לפי מכסת התוכנית שלך. לעבודה בלי השגחה עדיף מפתח API של AI Studio.", "Antigravity runs only when you tap Run (on the PC, or answering its ask on the phone), one task per tap, within your plan's quota. For unattended work, an AI Studio API key is the better path.")}
    </p>
  );
}

/** One task in the queue: a table row on the computer, a card on the phone. */
const RESEARCH_STATE: Record<InboxResearchRow["state"], { he: string; en: string; tone: string }> = {
  waiting: { he: "ממתין", en: "Waiting", tone: "" },
  running: { he: "רץ", en: "Running", tone: "warn" },
  done: { he: "הסתיים", en: "Done", tone: "good" },
  failed: { he: "הקריאה נכשלה", en: "Reading failed", tone: "bad" },
};

/** The Gemini researches that have no task of their own, with their number and state; each opens its Research tab. */
function ResearchRows({ rows }: { rows: InboxResearchRow[] }) {
  if (!rows.length) return null;
  // Failed and running first, then waiting, then done; the newest first inside each.
  const order = { failed: 0, running: 1, waiting: 2, done: 3 };
  return (
    <section className="card stack" aria-label={L("מחקרי Gemini", "Gemini research")}>
      <h3>🔬 {L("מחקרי Gemini", "Gemini research")} ({rows.length})</h3>
      {[...rows].sort((a, b) => order[a.state] - order[b.state] || b.n - a.n).map((r) => (
        <div key={r.id} className="row wrap small">
          <a className="grow" href={r.deep ? "#/task-inbox?deep" : "#/task-inbox?research"} style={{ overflowWrap: "anywhere" }}><bdi>{r.title}</bdi></a>
          {r.deep && <span className="tinbox-chip">🔭 {L("מעמיק", "Deep")}</span>}
          <span className={`tinbox-chip ${RESEARCH_STATE[r.state].tone}`}>{L(RESEARCH_STATE[r.state].he, RESEARCH_STATE[r.state].en)}</span>
          {r.report && <a className="button" href={`#/research/${encodeURIComponent(r.report)}`}>📚 {L("לדוח", "Report")}</a>}
          {r.chat && <span className="muted tinbox-ran" dir="auto" style={{ flexBasis: "100%", overflowWrap: "anywhere" }}>{L("רץ בצ'אט Gemini", "Ran in Gemini chat")}: <bdi>{r.chat}</bdi></span>}
          {r.failure && <span className="muted tinbox-ran" dir="auto" style={{ flexBasis: "100%", overflowWrap: "anywhere" }}>{L("ינוסה שוב בקריאה הבאה", "Tried again on the next reading")}: <bdi>{r.failure}</bdi></span>}
        </div>
      ))}
    </section>
  );
}

export const QueueRow = memo(function QueueRow({ t, run, state, act, busy, onAssigned, busyRun, starting: _starting, clearBusy, estMinutes, etaAt }: { estMinutes?: number | undefined; etaAt?: number | undefined; t: InboxTaskSummary; run?: RunView | undefined; state: InboxSummaryState; act: Act; busy: boolean; onAssigned: () => void; busyRun?: boolean; starting?: boolean; clearBusy?: () => void }) {
  const st = statusChip(t);
  const ex = executorChip(t.runBy, t.kind);
  const open = () => (location.hash = `#/task-inbox/${t.id}`);
  // Antigravity and Claude Code start on the user's Run (on the PC, or the ask on the phone).
  const runnable = (t.runBy === "antigravity" || t.runBy === "claude") && ["waiting", "failed", "partial", "deferred-quota"].includes(t.status);
  // Antigravity and the local model have a line: "Add to queue" (the tap is the user's own start for the task).
  const queueable = (t.runBy === "antigravity" || t.runBy === "local") && ["waiting", "failed", "partial", "deferred-quota"].includes(t.status);
  const copy = () => void clipboardWrite(forClaude(t)).then(() => toast(L("הועתק", "Copied")), () => toast(forClaude(t)));
  return (
    <div className={`tinbox-row stripe-start tone-${statusTone(t.status)}`} onMouseEnter={preloadTaskPage} onFocus={preloadTaskPage} onTouchStart={preloadTaskPage}>
      <span className="tinbox-id small muted" dir="ltr">{t.id}</span>
      <div className="tinbox-title">
        <RankBadge t={t} />{t.researchNo !== undefined && <span className="tinbox-chip" dir="ltr">#{t.researchNo}</span>} <button type="button" className="link" onClick={open} dir="auto">{t.label?.name || t.title}</button> <CategoryChip t={t} onDone={onAssigned} /> <SensitivityChip t={t} />
        {t.label?.name && <div className="small muted alab-sub" dir="auto">{t.title}</div>}
        {estMinutes !== undefined && etaAt !== undefined && <div className="small muted tinbox-eta">{etaText(estMinutes, etaAt)}</div>}
        {orderLine(t.order, getLocale() === "he") && <div className="small muted tinbox-order" dir="auto">{orderLine(t.order, getLocale() === "he")}</div>}
        {t.label?.note && <div className="small alab-note" dir="auto">📝 {t.label.note}</div>}
        {t.workItem && <div className="small muted tinbox-workitem" dir="auto">{L("ברשימת העבודה", "Work list")}: <bdi>{t.workItem}</bdi></div>}
        <div className="small tinbox-from">{L("מאת", "From")} {fromName(t.from)}{t.source ? ` · ${L("מקור", "Source")}: ${t.source.replace(/^docs\/research\//, "").replace(/\.md$/, "")}` : ""}</div>
        <MovedLine t={t} />
        <HandoffLine t={t} />
        <StepsMeter t={t} run={run} />
        {t.status === "running" && <LiveSteps id={t.id} />}
        {failLine(t) && <div className="small tinbox-err" dir="auto">{failLine(t)}</div>}
        {t.failure && t.status !== "done" && t.status !== "running" && <FailureChip f={t.failure} />}
        <RunWidget run={run} />
      </div>
      <span><span className={`tinbox-ex ${ex.cls}`}>{ex.text}{t.executor === "auto" && <span className="tinbox-auto" title={L("המתזמן בחר", "Picked by the dispatcher")}>{L("אוטו", "auto")}</span>}</span>{modelProp(t, state).model ? <ModelPick id={t.id} label={t.model ?? null} model={modelProp(t, state).model!} onDone={onAssigned} /> : codexProp(t).codex ? <CodexPick id={t.id} pick={codexProp(t).codex!.pick} label={modelLine(t) || null} onDone={onAssigned} /> : modelLine(t) && <span className="small muted tinbox-model" dir="ltr" title={t.modelFallback}>{modelLine(t)}</span>}{tokenCell(t) && <span className="small muted tinbox-tokens" dir="ltr" title={tokenCell(t)!.title}> · {tokenCell(t)!.text}</span>}</span>
      <span><a className={`tinbox-st tinbox-st-link ${st.cls}`} href={statusPillHref(t.id, run?.id)} title={run ? L("פתח את הריצה", "Open the run") : L("פתח את המשימה", "Open the task")}>{st.text}</a></span>
      <span className="tinbox-branch small muted" dir="ltr" title={t.branch}>{t.branch}</span>
      <span className="row tinbox-actions">
        {(t.status === "running" || t.status === "needs-approval") && t.runBy !== "gemini" && <button type="button" className="danger" disabled={busy} onClick={() => void act(`/api/task-inbox/tasks/${t.id}/stop`)}>■ {L("עצור", "Stop")}</button>}
        {t.status === "needs-approval" && <button type="button" onClick={open}>{L("אשר / דחה", "Allow / Deny")}</button>}
        {runnable && state.runHere && (startingNow(t)
          ? <button type="button" className="primary" disabled>{L("מתחיל…", "Starting…")}</button>
          : <RunUndoButton id={t.id} disabled={busy} send={() => void act(`/api/task-inbox/tasks/${t.id}/run`, {}, t.id)} label={<>▶ {t.status === "waiting" ? L("הפעל", "Run") : L("נסה שוב", "Retry")}</>} />)}
        {runnable && !state.runHere && startingNow(t) && <button type="button" className="primary" disabled>{L("מתחיל…", "Starting…")}</button>}
        {runnable && !state.runHere && !t.runAsk && !startingNow(t) && <button type="button" disabled={busy} onClick={() => void act(`/api/task-inbox/tasks/${t.id}/ask`)}>▶ {L("הפעל", "Run")}</button>}
        {busyRun && <span className="small warn" role="alert" dir="auto">{L(BUSY_RUN_TEXT.he, BUSY_RUN_TEXT.en)}</span>}
        {queueable && (t.queued
          ? <><span className="tinbox-chip">{L(`בתור #${t.queued}`, `Queued #${t.queued}`)}</span><button type="button" disabled={busy} onClick={() => void act(`/api/task-inbox/tasks/${t.id}/unqueue`)}>{L("הסר מהתור", "Take out")}</button></>
          : <button type="button" className={busyRun ? "primary" : ""} disabled={busy} onClick={() => { clearBusy?.(); void act(`/api/task-inbox/tasks/${t.id}/queue`); }}>＋ {L("הוסף לתור", "Add to queue")}</button>)}
        {t.status === "waiting" && <button type="button" disabled={busy} onClick={() => void act(`/api/task-inbox/tasks/${t.id}/skip`)}>{L("דלג", "Skip")}</button>}
        {t.status === "held" && <><button type="button" disabled={busy} onClick={() => void act(`/api/task-inbox/tasks/${t.id}/release`)}>{L("שחרר", "Release")}</button><button type="button" disabled={busy} onClick={() => void act(`/api/task-inbox/tasks/${t.id}/skip`)}>{L("דלג", "Skip")}</button></>}
        <BuiltButton t={t} busy={busy} act={act} />
        {t.order && <WhyButton t={t} exploration={dispatchConfigOf(state.settings.dispatch).exploration} />}
        {t.status === "done" && <button type="button" onClick={copy}>📋 {L("העתק ל-Claude", "Copy for Claude")}</button>}
        {t.runBy === "opus" && t.status === "queued" && <span className="small muted">{L("Claude מריץ", "Claude runs it")}</span>}
        {["running", "needs-approval", "partial", "failed", "deferred-quota", "declined"].includes(t.status) && <button type="button" onClick={open}>{L("פתח", "Open")}</button>}
        {t.status !== "declined" && t.status !== "skipped" && t.status !== "held" && <AssignPicker id={t.id} current={assignOfExecutor(t.runBy, t.model)} onDone={onAssigned} {...modelProp(t, state)} {...codexProp(t)} {...onlyProp(t)} />}
      </span>
    </div>
  );
}, (a, b) => a.t === b.t && a.run === b.run && a.act === b.act && a.busy === b.busy && a.onAssigned === b.onAssigned && a.busyRun === b.busyRun && a.starting === b.starting && a.clearBusy === b.clearBusy && a.estMinutes === b.estMinutes && a.etaAt === b.etaAt
  // The state is a new object whenever any task changes: a row looks only at what it shows from it.
  && a.state.runHere === b.state.runHere && a.state.models === b.state.models && a.state.settings.dispatch === b.state.settings.dispatch);

/**
 * The queue per executor (Antigravity, Local model): how many wait, who is next, and the switch "ask before the next
 * task" (on: the PC asks "Next in line - Start?" when a task ends; off: the next queued task starts by itself, unless a
 * heavy job runs). Shown when there is a line or a task for the executor.
 */
function QueuePanel({ state, put }: { state: InboxSummaryState; put: (body: Record<string, unknown>) => void }) {
  const rows = (["antigravity", "local"] as const).map((ex) => {
    const line = state.tasks.filter((t) => t.runBy === ex && t.queued).sort((a, b) => a.queued! - b.queued!);
    const any = state.tasks.some((t) => t.runBy === ex);
    return { ex, line, any };
  }).filter((r) => r.any);
  if (!rows.length) return null;
  return (
    <section className="card stack tinbox-queues" aria-label={L("תור לפי מבצע", "Queue per executor")}>
      {rows.map(({ ex, line }) => {
        const ask = state.settings.askBeforeNext?.[ex] ?? ex === "antigravity";
        return (
          <div key={ex} className="row wrap small">
            <b>{ex === "antigravity" ? "✦ Antigravity" : L("◆ מודל מקומי", "◆ Local model")}</b>
            <span className="tinbox-chip">{line.length ? L(`${line.length} בתור · הבאה: ${line[0]!.title}`, `${line.length} queued · next: ${line[0]!.title}`) : L("התור ריק", "Queue empty")}</span>
            {/* Antigravity always asks before the next task (Roee's rule: it runs only on his tap), so no switch there. */}
            {ex === "antigravity" ? (
              <span className="small muted">{L("תמיד שואל לפני המשימה הבאה", "Always asks before the next task")}</span>
            ) : (
              <label className="row small">
                <input type="checkbox" role="switch" checked={ask} onChange={(e) => put({ askBeforeNext: { [ex]: e.target.checked } })} /> {L("לשאול לפני המשימה הבאה", "Ask before the next task")}
              </label>
            )}
          </div>
        );
      })}
      <span className="small muted">{L("משימה בתור מחכה גם כשרצה עבודה כבדה במחשב.", "A queued task also waits while a heavy job runs on the PC.")}</span>
    </section>
  );
}

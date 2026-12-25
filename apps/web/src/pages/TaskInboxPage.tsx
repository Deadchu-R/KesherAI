/**
 * The task inbox (`#/task-inbox`, `#/task-inbox/<id>`; packages/core/src/inbox-runner.ts): the queue of coding tasks
 * Claude (or Roee, or the Kesher Cloud hub) sent through the `kesher-inbox` branch, with each task's executor, state
 * and branch; the PC's "Run this task in Antigravity?" asks (answered here or on the phone, one tap = one task); the
 * quota card; "+ Task"; and a task's own page (spec, live plan, the policy's decisions, an asked step, the diff,
 * KesherAI's checks and the result). Everything goes through `/api/task-inbox`, so the phone in remote gets the same
 * page; at 390 px the table becomes cards.
 */
import { TaskPaths } from "./TaskPaths";
import { LoadState } from "../ui/LoadState";
import { memo, useCallback, useDeferredValue, useEffect, useState, type CSSProperties } from "react";
import { ResearchPrompt } from "../settings/GeminiReaderCard";
import { ResearchTab } from "./ResearchTab";
import { CodeTab } from "./CodeTab";
import { GeminiCodeTab } from "./GeminiCodeTab";
import { GeminiBatchTabCard } from "./GeminiBatch";
import { DesignsTab, useDesignProposals } from "./DesignsTab";
import { categoryLabel, hasReview, isStuckNote, TASK_CATEGORY_NAMES, type TaskCategory, BUSY_RUN_TEXT, dispatchConfigOf, EXECUTOR_NAMES, handoffChainText, RUN_ALL_KEY, agentDoing, describeStep, assignOfExecutor, taskProgress, defaultFamilyFor, type InboxModel, type ModelFamily, INBOX_GIT_MISSING, RUN_STARTING_MS, runStarting, WORK_LIST_STATUSES, type AgentLabel, type WorkListItem, type InboxSummaryState, type InboxStatus, designTabCount, designTaskGoal, taskAddedText, type InboxResearchRow, type InboxTaskSummary, type InboxTaskView, type AntigravityQuota, filterBySensitivity, sensitivityCounts, type SensitivityFilter, safeInboxSummary, safeSummaryTask } from "@kesher/shared";
import { api } from "../api";
import { LocalAgentNotice } from "../LocalAgentNotice";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { AgentLabelEditor, AgentLabelLines } from "../AgentLabel";
import { AssignPicker, CodexPick, ModelPick } from "../AssignPicker";
import { CategoryChip } from "../CategoryChip";
import { SensitivityChip, SensitivityFilterRow } from "../SensitivityChip";
import { ChipRow } from "../ui/ChipRow";
import { statusTone } from "../task-status-tone";
import { RunUndoButton } from "./RunUndoButton";
import { StepApprovalCard, TierChip } from "./StepTiers";
import { AgentBoardStrip } from "./AgentBoardStrip";
import { OneListSync } from "./OneListSync";
import { categoryChips } from "../category-chips";
import { ReviewPane } from "./ReviewPane";
import { DispatchBar, DispatchChat, PausedStrip, RankBadge, WhyButton } from "./Dispatcher";
import { orderLine, rankSlots } from "../dispatch-view";
import { ClaudeQuotaLine } from "../ClaudeCodeCard";
import { keepIfSame, startPolling } from "../poll";
import { mergeById } from "../stable-rows";
import { RunWidget, useTaskRuns } from "./RunsPage";
import { SIDE_TEXT } from "../failure-words";
import { FailureChip, WhyTasksFail } from "../FailureViews";
import type { RunView } from "@kesher/shared";
import { statusPillHref } from "../task-status-link";
import { clipboardWrite } from "../clipboard";
import { RefreshNow } from "../RefreshNow";
import { WindowedRows } from "../ShowMoreRows";
import { ProviderUsage } from "../ProviderUsage";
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

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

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

/** The model picker's part of "Who does it", for an Antigravity task that has not started. */
function modelProp(t: InboxTaskSummary, state: InboxSummaryState): { model?: { list: InboxModel[]; pick: string; auto: ModelFamily } } {
  // Any time it is not running: a failed or put-off task runs again on the model picked here.
  if (t.runBy !== "antigravity" || !["waiting", "queued", "deferred-quota", "failed", "partial"].includes(t.status)) return {};
  return { model: { list: state.models ?? [], pick: t.model ?? "", auto: defaultFamilyFor(t) } };
}

/** "Model" and "Reasoning" for a Codex task that is not running (the server keeps a running task's choice). */
function codexProp(t: InboxTaskSummary): { codex?: { pick: string } } {
  if (t.runBy !== "codex" || !["waiting", "queued", "deferred-quota", "failed", "partial"].includes(t.status)) return {};
  return { codex: { pick: t.model ?? "" } };
}

/** The "only this executor" switch of "Who does it": for a task given to an executor that has not started or ended. */
function onlyProp(t: InboxTaskSummary): { only?: { on: boolean } } {
  return t.executor !== "auto" && ["waiting", "queued", "deferred-quota"].includes(t.status) ? { only: { on: !!t.onlyThis } } : {};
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
 * A task's steps meter (the queue row and the task's own page, on the PC, the phone in remote and inside the chat):
 * "3/7 steps" from the agent's own step list in its newest run (as the chat's task list counts it), otherwise
 * "2/~8 steps" against the estimate made when the task was queued; the bar; and the step in progress while it works.
 * The numbers refresh with the run list and the task (polled every few seconds while a task works).
 *
 * @param props.t - The task.
 * @param props.run - Its newest run, when it has one.
 * @param props.card - Shown as its own card with a "Steps" heading (the task's page).
 */
function StepsMeter({ t, run, card }: { t: InboxTaskSummary; run?: RunView | undefined; card?: boolean }) {
  const p = taskProgress(t, run, getLocale() === "he");
  if (!p || (t.status === "done" && p.total === 0)) return null;
  const count = p.exact ? `${p.done}/${p.total}` : p.done > 0 ? `${p.done}/~${p.total}` : `~${p.total}`;
  const meter = (
    <div className={`tinbox-meter${p.live ? " live" : ""}`}>
      <div className="small muted tinbox-steps">
        <bdi dir="ltr">{count}</bdi> {L("צעדים", "steps")}
        {p.current && <> · <span dir="auto">{p.current}</span></>}
      </div>
      {(p.exact || p.live || p.pct > 0) && (
        <div className="tinbox-bar" role="progressbar" aria-label={L("התקדמות הצעדים", "Steps progress")} aria-valuemin={0} aria-valuemax={p.total} aria-valuenow={p.done}>
          <i style={{ width: `${p.pct}%` }} />
        </div>
      )}
    </div>
  );
  if (!card) return meter;
  return (
    <section className="card stack tinbox-progress" aria-label={L("צעדים", "Steps")}>
      <b>{L("צעדים", "Steps")}</b>
      {meter}
    </section>
  );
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

/** A status's chip: its words and colour. */
function statusChip(t: InboxTaskSummary): { text: string; cls: string } {
  const step = t.plan?.length ? ` · ${L("שלב", "step")} ${Math.min(t.plan.filter((p) => p.status === "completed").length + 1, t.plan.length)}/${t.plan.length}` : "";
  const m: Record<InboxStatus, [string, string, string]> = {
    waiting: [t.runBy === "antigravity" || (t.runBy === "claude" && t.runAsk) ? 'ממתין ל"הפעל"' : t.runBy === "opencode" ? "ממתין ל-OpenCode Go" : t.runBy === "ghostcli" ? "ממתין ל-GhostCLI" : t.runBy === "gemini-code" ? "ממתין ל-Gemini קוד" : t.runBy === "gemini-chat" ? "ממתין לצ'אט של Gemini" : t.runBy === "claude" ? "ממתין ל-Claude Code" : t.runBy === "codex" ? "ממתין ל-Codex" : "ממתין", t.runBy === "antigravity" || (t.runBy === "claude" && t.runAsk) ? "Waiting for Run" : t.runBy === "opencode" ? "Waiting for OpenCode Go" : t.runBy === "ghostcli" ? "Waiting for GhostCLI" : t.runBy === "gemini-code" ? "Waiting for Gemini code" : t.runBy === "gemini-chat" ? "Waiting for the Gemini chat" : t.runBy === "claude" ? "Waiting for Claude Code" : t.runBy === "codex" ? "Waiting for Codex" : "Waiting", ""],
    queued: [t.runBy === "opus" ? "בתור" : t.boardState === "claimed" ? "הסוכן המקומי עובד עליה" : "ממתין לסוכן המקומי", t.runBy === "opus" ? "Queued" : t.boardState === "claimed" ? "The local agent is on it" : "Waiting for the local agent", t.boardState === "claimed" ? "run" : ""],
    running: [`רץ${step}`, `Running${step}`, "run"],
    "needs-approval": ["🔔 צריך אישור", "🔔 Needs approval", "ask"],
    done: ["✓ הסתיים", "✓ Done", "good"],
    partial: ["◐ חלקי", "◐ Partial", "warn"],
    failed: ["✕ נכשל", "✕ Failed", "bad"],
    declined: ["✕ נדחה", "✕ Declined", "bad"],
    "deferred-quota": ["⏸ נדחה: מכסה", "⏸ Deferred: quota", "warn"],
    skipped: ["דולג", "Skipped", ""],
    "waiting-batch": ["⏳ ממתין ל-Batch (חצי מחיר)", "⏳ Waiting for batch (half price)", "run"],
    held: ["⏸ מוחזקת", "⏸ Held", "warn"],
  };
  // Marked "already built" by the owner: done without a run (the feature was found in the code).
  if (t.status === "done" && t.built) return { text: L("✓ כבר נבנה", "✓ Already built"), cls: "good" };
  // Stopped by itself for no progress (stuck-stop.ts): back in the queue once ("waiting"), the second time "failed".
  if (isStuckNote(t.note) && (t.status === "waiting" || t.status === "failed")) {
    return t.status === "waiting" ? { text: L("⏸ נעצר: אין התקדמות · חוזר לתור", "⏸ Stopped for no progress · back in the queue"), cls: "warn" } : { text: L("✕ נעצר: אין התקדמות · לבדיקה", "✕ Stopped for no progress · needs review"), cls: "bad" };
  }
  // A status this page does not know (a newer PC through the relay) is shown as it came, never a crash.
  const [he, en, cls] = m[t.status] ?? [String(t.status), String(t.status), ""];
  // A free-Gemini task deferred by its quota tries once more by itself at the reset: show when.
  const until = t.status === "deferred-quota" && t.retryAt ? ` · ${L("עד", "until")} ${new Date(t.retryAt).toLocaleString(getLocale() === "he" ? "he-IL" : "en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : "";
  return { text: L(he, en) + until, cls };
}

/** The statuses "Already built" may end: the task has not ended well and does not run now. */
const BUILT_FROM = new Set<InboxStatus>(["waiting", "queued", "failed", "partial", "deferred-quota"]);

/**
 * "Already built": the feature the task asks for is found in the code, so it ends as done without a run. Asks for an
 * optional note (the commit or file that shows it); Cancel in that box sends nothing.
 */
function BuiltButton({ t, busy, act }: { t: Pick<InboxTaskSummary, "id" | "status">; busy: boolean; act: Act }) {
  if (!BUILT_FROM.has(t.status)) return null;
  const mark = () => {
    const note = prompt(L("לסמן שהמשימה כבר נבנתה? אפשר לציין קומיט או קובץ (לא חובה)", "Mark it as already built? You can add the commit or file (optional)"), "");
    if (note === null) return;
    void act(`/api/task-inbox/tasks/${encodeURIComponent(t.id)}/built`, { note: note.trim() });
  };
  return <button type="button" disabled={busy} title={L("התכונה כבר קיימת בקוד: מסיים כהושלם בלי ריצה", "The feature is already in the code: ends as done without a run")} onClick={mark}>✓ {L("כבר נבנה", "Already built")}</button>;
}

/** The executor's chip. */
function executorChip(runBy: InboxTaskSummary["runBy"], kind?: InboxTaskSummary["kind"]): { text: string; cls: string } {
  // Research: big research needs the user's Run (Antigravity); small research runs by itself on the free Gemini key.
  if (kind === "research" && runBy === "antigravity") return { text: L("✦ מחקר · צריך הפעלה", "✦ Research · needs Run"), cls: "agy" };
  if (runBy === "gemini") return { text: L("✧ מחקר · אוטומטי (Gemini חינם)", "✧ Research · automatic (free Gemini)"), cls: "local" };
  if (runBy === "antigravity") return { text: "✦ Antigravity", cls: "agy" };
  if (runBy === "opencode") return { text: "◈ OpenCode Go", cls: "ocgo" };
  if (runBy === "ghostcli") return { text: kind === "research" ? L("👻 GhostCLI · מחקר", "👻 GhostCLI · research") : "👻 GhostCLI", cls: "gcli" };
  if (runBy === "gemini-code") return { text: L("✧ Gemini קוד", "✧ Gemini code"), cls: "local" };
  if (runBy === "gemini-chat") return { text: L("✧ צ'אט Gemini", "✧ Gemini chat"), cls: "local" };
  if (runBy === "claude") return { text: "✳ Claude Code", cls: "claude" };
  if (runBy === "codex") return { text: "◎ Codex", cls: "ocgo" };
  if (runBy === "local") return { text: L("◆ מודל מקומי", "◆ Local model"), cls: "local" };
  return { text: L("✷ סוכן Opus", "✷ Opus agent"), cls: "opus" };
}

/** The executors' short names in "moved from X". */
const exName = (ex: InboxTaskSummary["runBy"]): string => (ex === "local" ? L("המודל המקומי", "the local model") : ex === "opus" ? L("סוכן Opus", "the Opus agent") : EXECUTOR_NAMES[ex]);
/** "HH:MM" in the user's own time (24 h). */
const hhmm = (ms: number) => new Date(ms).toLocaleTimeString(getLocale() === "he" ? "he-IL" : "en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });

/**
 * The quota failover's line for a task (quota-failover.ts): "↪ moved from Antigravity (quota) · back at 18:00", or,
 * for a hand-picked task while "move my tasks too" is off, the PC's ask to move it.
 */
function MovedLine({ t }: { t: InboxTaskSummary }) {
  const m = t.movedFrom;
  if (m) {
    const back = m.back && m.back > Date.now() ? L(` · חוזר ב-${hhmm(m.back)}`, ` · back at ${hhmm(m.back)}`) : "";
    return <div className="small tinbox-moved" dir="auto" title={L(`הועבר ב-${hhmm(m.at)}`, `Moved at ${hhmm(m.at)}`)}>↪ {m.reason === "claude-pull" ? L(`Claude לקח אותה מהתור של ${exName(m.from)}`, `Claude took it from ${exName(m.from)}'s queue`) : m.reason === "stale-run" ? L(`הועברה אחרי ${m.waitedHours ?? 12} שעות בלי Run → ${exName(t.runBy)}`, `moved after ${m.waitedHours ?? 12} h without Run → ${exName(t.runBy)}`) : m.limit ? L(`${exName(m.from)} הגיע למגבלה, הועברה ל-${exName(t.runBy)}`, `${exName(m.from)} hit its limit, switched to ${exName(t.runBy)}`) : L(`הועבר מ-${exName(m.from)} (מכסה)`, `moved from ${exName(m.from)} (quota)`)}{back}</div>;
  }
  if (t.onlyThis && t.status === "deferred-quota") return <div className="small muted" dir="auto">📌 {L(`רק ${exName(t.runBy)}: מחכה לו`, `Only ${exName(t.runBy)}: waits for it`)}</div>;
  if (t.quotaAskAt && (t.status === "waiting" || t.status === "deferred-quota")) return <div className="small warn" dir="auto">↪ {L(`ל-${exName(t.runBy)} נגמרה המכסה: להעביר? (מי מבצע)`, `${exName(t.runBy)} is out of quota: move it? (Who does it)`)}</div>;
  return null;
}

/**
 * The relay chain of a task handed between agents (task-handoff.ts): "GhostCLI (partial: 3 files) → OpenCode Go free
 * (finished)", with the run going on now at the end. Nothing when there was no handoff. Its direction follows the
 * language, not the first word (an executor's Latin name would turn a Hebrew line left to right).
 */
function HandoffLine({ t }: { t: InboxTaskSummary }) {
  const ended = t.status === "done" || t.status === "partial" || t.status === "failed";
  const he = getLocale() === "he";
  const text = handoffChainText(t.chain ?? [], he, ended ? undefined : { by: t.runBy, status: t.status });
  // The last move's reason ("handed to GhostCLI: a bigger leftover", "stays on Claude Code"), from the PC, in English.
  const why = [...(t.chain ?? [])].reverse().find((c) => c.why)?.why;
  if (!text && why) return <div className="small tinbox-chain" dir="ltr">⇄ {why}</div>;
  if (!text || (!t.handoff && !why && (t.chain ?? []).every((c) => c.by === t.runBy))) return null;
  return <div className="small tinbox-chain" dir={he ? "rtl" : "ltr"} title={t.handoff ? L("ממשיך עבודה של סוכן אחר", "Continues another agent's work") : undefined}>⇄ {text}{why ? <span dir="ltr"> · {why}</span> : null}</div>;
}

const fromName = (f: InboxTaskSummary["from"]) => ({ claude: "Claude", roee: L("רועי", "Roee"), "self-work": L("עבודה עצמית", "self-work"), hub: L("ענן Kesher", "Kesher Cloud"), device: L("מכשיר אחר", "another device") })[f];

/** "2 min ago" / "in 1 h 35 min". */
function ago(ms: number): string {
  const min = Math.max(0, Math.round(Math.abs(ms) / 60_000));
  const h = Math.floor(min / 60);
  const txt = h ? L(`${h} שע׳ ו-${min % 60} דק׳`, `${h} h ${min % 60} min`) : L(`${min} דק׳`, `${min} min`);
  return ms >= 0 ? L(`לפני ${txt}`, `${txt} ago`) : L(`בעוד ${txt}`, `in ${txt}`);
}

const clock = (at: number) => new Date(at).toLocaleTimeString(getLocale() === "he" ? "he-IL" : "en-GB", { hour: "2-digit", minute: "2-digit" });

/** The rules KesherAI's policy names, in Hebrew. */
function ruleText(rule: string): string {
  const he: Record<string, string> = {
    "on the command list": "ברשימת הפקודות",
    "not on the command list": "לא ברשימה המותרת",
    "edited by you": "נערך על ידך",
    "only KesherAI commits and pushes": "רק KesherAI מבצע קומיט ודוחף",
    "git history and branches are KesherAI's": "היסטוריה וענפים של git רק דרך KesherAI",
    "no installs": "בלי התקנות",
    "no network": "בלי רשת",
    "secret files": "קבצי סודות",
    "outside the worktree": "מחוץ לתיקיית העבודה",
    "reading inside the project": "קריאה בתוך הפרויקט",
    "inside the allowed paths": "בתוך הנתיבים המותרים",
    "outside the allowed paths": "מחוץ לנתיבים המותרים",
    "a forbidden path": "נתיב אסור",
    "an unknown kind of step": "סוג צעד לא מוכר",
    "not allowed in a task": "לא מותר במשימה",
    "your rule: always allow this kind": "הכלל שלך: מאושר תמיד לסוג הזה",
    "your rule: blocked this kind": "הכלל שלך: הסוג הזה חסום",
  };
  return getLocale() === "he" ? he$(he[rule] ?? rule) : rule;
}

/** What to paste to Claude for its review. */
function forClaude(t: InboxTaskSummary): string {
  return [`Inbox ${t.id}: ${t.status}`, `Branch: ${t.pushed ? t.branch : "(not pushed)"}${t.headSha ? ` @ ${t.headSha.slice(0, 7)}` : ""}`, `Checks: ${(t.checks ?? []).map((c) => `${c.name} ${c.ok ? "ok" : "FAIL"}`).join(", ") || "none"}`, `Result: results/${t.id}.md on kesher-inbox`, ...(t.note ? [`Note: ${t.note}`] : [])].join("\n");
}

/** Tasks whose Run was just tapped (task id -> when, ms): their card shows "Starting…" instead of Run (memory only). */
const runTapped = new Map<string, number>();

/** Whether a task shows "Starting…": Run was tapped and the PC's next report has not moved it (or 60 s have not passed). */
const startingNow = (t: InboxTaskSummary): boolean => runStarting(runTapped.get(t.id), t.status === "waiting" || t.status === "failed" || t.status === "partial" || t.status === "deferred-quota" || !!t.runAsk, Date.now());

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
  /** Wide screens: the category, sensitivity and provider filters are folded until asked for, or while one is on. */
  const [more, setMore] = useState(false);
  /** The sensitivity filter (all / sensitive / clean); it keeps the list's category order. */
  const [sens, setSens] = useState<SensitivityFilter>("all");
  /** Tasks, Research ("מחקרים": Gemini prompts to paste and their status, ResearchTab.tsx) or Code ("קוד": the PRs, CodeTab.tsx). */
  const [view, setView] = useState<"tasks" | "research" | "deep" | "code" | "gcode" | "design" | "usage">(() => (location.hash.includes("?usage") ? "usage" : location.hash.includes("?deep") ? "deep" : location.hash.includes("research") ? "research" : location.hash.includes("?gcode") ? "gcode" : location.hash.includes("?code") ? "code" : location.hash.includes("?design") ? "design" : "tasks"));
  const designs = useDesignProposals();
  const [adding, setAdding] = useState(false);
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
  if (view === "research") return <div className="page stack tinbox"><h1>📥 {L("תיבת משימות", "Task inbox")}</h1>{tabs}<GeminiBatchTabCard kind="research" /><ResearchTab /></div>;
  if (view === "deep") return <div className="page stack tinbox"><h1>📥 {L("תיבת משימות", "Task inbox")}</h1>{tabs}<GeminiBatchTabCard kind="deep" /><ResearchTab mode="deep" /></div>;
  if (view === "design") return <div className="page stack tinbox"><h1>📥 {L("תיבת משימות", "Task inbox")}</h1>{tabs}<GeminiBatchTabCard kind="design" /><PageBoundary page="task-inbox:designs" compact><DesignsTab tasks={s?.tasks ?? []} proposals={designs.items ?? []} reload={designs.reload} /></PageBoundary></div>;
  if (view === "usage") return <div className="page stack tinbox"><h1>📥 {L("תיבת משימות", "Task inbox")}</h1>{tabs}<ProviderUsage /></div>;
  if (view === "gcode") return <div className="page stack tinbox"><h1>📥 {L("תיבת משימות", "Task inbox")}</h1>{tabs}<GeminiBatchTabCard kind="code" /><GeminiCodeTab /></div>;
  if (view === "code") return <div className="page stack tinbox"><h1>📥 {L("תיבת משימות", "Task inbox")}</h1>{tabs}<CodeTab /></div>;
  if (!s) return <div className="page"><h1>📥 {L("תיבת משימות", "Task inbox")}</h1>{tabs}<LoadState failed={loadFailed} what={L("המשימות", "the tasks")} onRetry={load} /></div>;
  if (id) return <TaskPage id={id} state={s} act={act} busy={busy} run={runs.get(id)} />;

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
  const unfolded = more || !!cat || !!prov || sens !== "all";
  // The one state beside the title (wide screens): off, paused, out of quota, or on.
  const state = !s.settings.enabled ? L("כבויה", "Off") : s.settings.paused ? L("⏸ מושהית", "⏸ Paused") : s.quota ? L(`⏸ מכסה: עד ${clock(s.quota.until)}`, `⏸ Quota: until ${clock(s.quota.until)}`) : L("● פועלת", "● On");

  return (
    <div className="page stack tinbox">
      <div className="row tinbox-head">
        <h1 className="grow">📥 {L("תיבת משימות", "Task inbox")}</h1>
        <span className={`tinbox-chip tinbox-state ${state.startsWith("●") ? "good" : "warn"}`}>{state}</span>
        <span className="tinbox-chip">✦ {L("Antigravity היום:", "Antigravity today:")} <b>{s.today.used}/{s.settings.dailyCap}</b></span>
        <span className="tinbox-chip hide-phone">{L("◆ מודל מקומי:", "◆ Local model:")} {local}</span>
        <label className="row small">
          <input type="checkbox" checked={s.settings.enabled} onChange={(e) => put({ enabled: e.target.checked })} /> {L("התיבה פעילה", "Inbox on")}
        </label>
        <button type="button" disabled={!s.settings.enabled} onClick={() => put({ paused: !s.settings.paused })}>{s.settings.paused ? L("▶ המשך", "▶ Resume") : L("⏸ השהה", "⏸ Pause")}</button>
        <button type="button" className="primary" onClick={() => setAdding(true)}>{L("＋ משימה", "＋ Task")}</button>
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
            🌙 {L(`המודלים במחשב יחזרו לעבוד ב-${s.window.resumeAt ?? ""}`, `Models on this computer resume at ${s.window.resumeAt ?? ""}`)}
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

      <PageBoundary page="task-inbox:asks" compact>{asks.map((t) => <RunAsk key={t.id} t={t} state={s} act={act} busy={busy} />)}</PageBoundary>

      {runAll.length > 1 && (
        <div className="row wrap tinbox-runall">
          <RunUndoButton id={RUN_ALL_KEY} primary={false} disabled={busy} label={<>▶ {L(`הפעל הכל (${runAll.length})`, `Run all (${runAll.length})`)}</>} send={() => void (async () => { for (const [i, t] of runAll.entries()) await act(`/api/task-inbox/tasks/${t.id}/${i === 0 ? "run" : "queue"}`, {}, i === 0 ? t.id : undefined); })()} />
          <span className="small muted">{L("הראשונה רצה, השאר נכנסות לתור.", "The first runs, the rest join the queue.")}</span>
        </div>
      )}

      <QueuePanel state={s} put={put} />

      {adding && <AddTask onDone={() => { setAdding(false); load(); }} />}

      <div className="row tinbox-search" role="search">
        <input type="search" className="grow" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && shown[0]) location.hash = `#/task-inbox/${shown[0].id}`; if (e.key === "Escape") setQ(""); }} placeholder={L("חיפוש: מספר, שם, תוכן, מבצע, מצב או קטגוריה…", "Search: number, title, goal, executor, state or category…")} aria-label={L("חיפוש משימות", "Search tasks")} dir="auto" />
        {searching && <button type="button" className="chip-text" onClick={() => setQ("")} aria-label={L("נקה חיפוש", "Clear search")}>✕</button>}
        {!searching && <button type="button" className="tinbox-fold" aria-expanded={unfolded} onClick={() => setMore(!unfolded)}>⚲ {L("סינון", "Filter")} {unfolded ? "▴" : "▾"}</button>}
      </div>
      {searching && <p className="small muted" role="status">{L(`נמצאו ${shown.length} משימות (מכל המצבים). Enter פותח את הראשונה.`, `${shown.length} found (in every state). Enter opens the first.`)}</p>}
      {!searching && <div className={`tinbox-find${unfolded ? "" : " folded"}`}>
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
      </div>}

      {!prov && !cat && sens === "all" && <ResearchRows rows={(s.research ?? []).filter((r) => (searching ? matchesQuery(`${r.title} research מחקר Gemini`, dq) : filter === "all" || (filter === "open" ? r.state !== "done" : filter === "ended" ? r.state === "done" : filter === r.state)))} />}

      {s.eta && <TimeLeftCard eta={s.eta} ids={shown.map((t) => t.id)} />}

      <div className="card tinbox-table">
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
        <div key={t.id} className="row tinbox-approve-row">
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
      {open &&
        items &&
        [...items].sort((a, b) => order(a) - order(b) || a.order - b.order).map((i) => (
          <div key={i.id} className="tinbox-wl-item">
            <div className="grow tinbox-wl-t" dir="auto">
              <span className="small muted">{i.section} · </span>
              {i.title}
            </div>
            <ResearchPrompt topic={i.title} refText={`${i.section}: ${i.title}`.slice(0, 120)} compact />
            <AssignPicker id={i.id} label={L("שלח לסוכן", "Send to an agent")} onDone={onSent} />
          </div>
        ))}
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
    <div className="small tinbox-meter providers" role="group" aria-label={L("מד ספקים", "Provider meter")}>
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
          <span key={q.id} className={`tinbox-chip${warn ? " tinbox-err" : ""}`} style={{ "--p": `${tightest.pct ?? 0}%` } as CSSProperties} dir="ltr" title={`${name}: ${tightest.left.en}${tightest.reset ? ` · ${tightest.reset.en}` : ""}${tightest.burn ? ` · ${tightest.burn.en}` : ""}`}>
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

type Act = (path: string, body?: unknown, runOf?: string) => Promise<void>;

/**
 * The PC's question "Run this task in Antigravity?", with what the user needs to decide. After a task ended and others
 * are in line it reads "Done: X. Next in line: Y — Start?" with Start / Skip / Clear the queue (nothing starts by itself).
 */
function RunAsk({ t, state, act, busy }: { t: InboxTaskSummary; state: InboxSummaryState; act: Act; busy: boolean }) {
  const ask = t.runAsk!;
  const answer = (decision: string, runOf?: string) => act("/api/task-inbox/run-answer", { requestId: ask.requestId, decision }, runOf);
  return (
    <section className="card tinbox-ask" aria-live="polite">
      <div className="row wrap">
        <b className="grow">{ask.next
          ? <>✦ {L(`הסתיים: ${ask.next.done.slice(0, 60)}. הבא בתור: ${t.title.slice(0, 60)} — להתחיל?`, `Done: ${ask.next.done.slice(0, 60)}. Next in line: ${t.title.slice(0, 60)} — Start?`)}</>
          : t.runBy === "claude"
            ? <>✳ {L("להריץ את המשימה ב-Claude Code?", "Run this task in Claude Code?")} <span className="small muted">{L("(אותן מגבלות כמו אפליקציית Claude)", "(the same limits as your Claude app)")}</span></>
            : <>✦ {L("להריץ את המשימה ב-Antigravity?", "Run this task in Antigravity?")}</>}</b>
        <span className="small muted">{L(`פג תוקף ${ago(Date.now() - ask.until)}`, `Expires ${ago(Date.now() - ask.until)}`)}</span>
      </div>
      <p><b>{t.title}</b> <span className="small muted" dir="ltr">{t.id}</span></p>
      <p className="tinbox-goal">{t.goal.slice(0, 600)}</p>
      <div className="row wrap small muted">
        <span>{L("פרויקט:", "Project:")} <b dir="ltr">{state.project ?? "?"}</b></span>
        <span>{L("ענף:", "Branch:")} <b dir="ltr">{t.branch}</b></span>
        <span>{L("נשארו היום:", "Left today:")} <b>{ask.left}</b></span>
        {ask.next && ask.next.more > 0 && <span>{L(`עוד בתור: ${ask.next.more}`, `More in line: ${ask.next.more}`)}</span>}
        <span>{L("מאת", "From")} {fromName(t.from)}</span>
      </div>
      <div className="row wrap tinbox-askbtns">
        {startingNow(t)
          ? <button type="button" className="primary" disabled>{L("מתחיל…", "Starting…")}</button>
          : <>
              {/* Run / Start counts 5 seconds first ("Starting in 5… Undo"); the answer is sent only after that. */}
              <RunUndoButton id={ask.requestId} disabled={busy} send={() => void answer("allow", t.id)} label={<>▶ {ask.next ? L("התחל", "Start") : L("הפעל", "Run")}</>} />
              {ask.next
                ? <>
                    <button type="button" disabled={busy} onClick={() => void answer("skip")}>{L("דלג", "Skip")}</button>
                    <button type="button" disabled={busy} onClick={() => void answer("clear")}>{L("נקה את התור", "Clear the queue")}</button>
                  </>
                : <button type="button" disabled={busy} onClick={() => void answer("deny")}>{L("לא עכשיו", "Not now")}</button>}
            </>}
      </div>
      <p className="small muted">{ask.next ? L("דילוג שואל על המשימה שאחריה; ניקוי מחזיר את כולן להמתנה. שום דבר לא מתחיל לבד.", "Skip asks about the one after; Clear puts them all back to waiting. Nothing starts by itself.") : L("לחיצה אחת מריצה את המשימה הזו בלבד. השאלה פגה אחרי 30 דקות.", "One tap runs this one task only. The ask expires after 30 minutes.")}</p>
    </section>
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
    <div className={`tinbox-row stripe-start tone-${statusTone(t.status)}`}>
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

/** "+ Task": the phone's (and the PC's) own task; it goes to the inbox branch so Claude sees it too. */
function AddTask({ onDone }: { onDone: () => void }) {
  const [f, setF] = useState({ title: "", goal: "", acceptance: "", check: "pnpm -s typecheck", executor: "auto", risk: "medium" });
  /** "עיצוב": a design-board task (kind design) from three fields instead of a goal (design-tab.ts). */
  const [design, setDesign] = useState(false);
  const [d, setD] = useState({ screen: "", change: "", refs: "" });
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const made = await api<{ id?: string; existing?: boolean }>("/api/task-inbox/tasks", { method: "POST", body: design ? { title: `${L("עיצוב", "Design")}: ${d.screen.trim()}`.slice(0, 200), goal: designTaskGoal(d), kind: "design", executor: f.executor, risk: "low", check: "" } : f });
      toast(taskAddedText(made, getLocale() === "he"));
      onDone();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <section className="card stack tinbox-add">
      <h2>{L("＋ משימה חדשה", "＋ New task")}</h2>
      <div className="row wrap" role="radiogroup" aria-label={L("סוג", "Type")}>
        <label className="row small"><input type="radio" checked={!design} onChange={() => setDesign(false)} /> <span>{L("קוד", "Code")}</span></label>
        <label className="row small"><input type="radio" checked={design} onChange={() => setDesign(true)} /> <span>🎨 {L("עיצוב", "Design")}</span></label>
      </div>
      {design ? (
        <>
          <label className="stack"><span className="small muted">{L("מסך", "Screen")}</span><input value={d.screen} maxLength={120} onChange={(e) => setD({ ...d, screen: e.target.value })} /></label>
          <label className="stack"><span className="small muted">{L("מה לשנות", "What to change")}</span><textarea rows={3} value={d.change} maxLength={3000} onChange={(e) => setD({ ...d, change: e.target.value })} /></label>
          <label className="stack"><span className="small muted">{L("לוחות ייחוס (שם בכל שורה)", "Reference boards (one name per line)")}</span><textarea rows={2} value={d.refs} maxLength={600} onChange={(e) => setD({ ...d, refs: e.target.value })} /></label>
        </>
      ) : (
        <>
      <label className="stack"><span className="small muted">{L("כותרת", "Title")}</span><input value={f.title} maxLength={200} onChange={set("title")} /></label>
      <label className="stack"><span className="small muted">{L("מטרה", "Goal")}</span><textarea rows={3} value={f.goal} maxLength={6000} onChange={set("goal")} /></label>
      <label className="stack"><span className="small muted">{L("קבלה (איך יודעים שזה עובד)", "Acceptance (how to tell it works)")}</span><textarea rows={2} value={f.acceptance} onChange={set("acceptance")} /></label>
      <label className="stack"><span className="small muted">{L("בדיקה (רק פקודות מהרשימה המותרת ירוצו)", "Check (only commands on the allowed list run)")}</span><input dir="ltr" value={f.check} onChange={set("check")} /></label>
        </>
      )}
      <div className="row wrap">
        <label className="row small">{L("מבצע", "Executor")}
          <select value={f.executor} onChange={set("executor")}>
            <option value="auto">{L("אוטומטי", "Auto")}</option>
            <option value="antigravity">✦ Antigravity</option>
            <option value="local">{L("◆ מודל מקומי", "◆ Local model")}</option>
            <option value="opencode">◈ OpenCode Go</option>
            <option value="ghostcli">👻 GhostCLI</option>
            <option value="gemini-code">{L("✧ Gemini קוד (חינמי)", "✧ Gemini code (free)")}</option>
            <option value="claude">✳ Claude Code</option>
            <option value="codex">{L("◎ Codex (ChatGPT, ניסיון)", "◎ Codex (ChatGPT, trial)")}</option>
            <option value="opus">{L("✷ סוכן Opus", "✷ Opus agent")}</option>
          </select>
        </label>
        <label className="row small">{L("סיכון", "Risk")}
          <select value={f.risk} onChange={set("risk")}>
            <option value="low">{L("נמוך", "Low")}</option>
            <option value="medium">{L("בינוני", "Medium")}</option>
            <option value="high">{L("גבוה", "High")}</option>
          </select>
        </label>
      </div>
      <div className="row">
        <button type="button" className="primary" disabled={busy || (design ? !d.screen.trim() || !d.change.trim() : !f.title.trim() || !f.goal.trim())} onClick={() => void save()}>{L("הוסף", "Add")}</button>
        <button type="button" onClick={onDone}>{L("ביטול", "Cancel")}</button>
      </div>
    </section>
  );
}

/** A task's own page: the spec, the live plan, the policy, an asked step, the changes, the checks and the result. */
export function TaskPage({ id, state, act, busy, run, initial }: { id: string; state: InboxSummaryState; act: Act; busy: boolean; run?: RunView | undefined; initial?: unknown }) {
  // The whole task, made safe like the list (an older PC or the relay may leave out or null any field).
  const safe = (r: unknown) => (safeSummaryTask(r) as InboxTaskView | undefined) ?? null;
  const [t, setT] = useState<InboxTaskView | null>(() => (initial === undefined ? null : safe(initial)));
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    const get = () => api<unknown>(`/api/task-inbox/tasks/${encodeURIComponent(id)}`).then((r) => setT((old) => keepIfSame(old, safe(r))), () => setT(null));
    return startPolling(get, 3000, { whenHidden: "pause" });
  }, [id]);
  if (!t) return <div className="page"><p><a href="#/task-inbox">📥 {L("תיבת משימות", "Task inbox")}</a></p></div>;
  const st = statusChip(t);
  const ex = executorChip(t.runBy, t.kind);
  const auto = (t.decisions ?? []).filter((d) => d.verdict === "allow").length;
  const attempts = Array.isArray(t.codingRuns) ? t.codingRuns.filter((r) => r && Number.isFinite(r.ms) && Number.isFinite(r.at)) : [];
  const alternate = t.codingFallback;
  const denied = (t.decisions ?? []).filter((d) => d.verdict === "deny");
  const minutes = t.startedAt && t.endedAt ? Math.round((t.endedAt - t.startedAt) / 6000) / 10 : undefined;
  const copy = () => void clipboardWrite(forClaude(t)).then(() => toast(L("הועתק", "Copied")), () => toast(forClaude(t)));
  return (
    <div className="page stack tinbox tinbox-task">
      <p className="small"><a href="#/task-inbox">📥 {L("תיבת משימות", "Task inbox")}</a> › <span dir="ltr">{t.id}</span></p>
      <div className="row wrap tinbox-task-head">
        <h1 className="grow" dir="auto">{t.label?.name || t.title}</h1>
        <button type="button" aria-expanded={editing} onClick={() => setEditing((e) => !e)}>✎ {t.label?.name || t.label?.note ? L("ערוך שם והערה", "Edit name & note") : L("שם והערה", "Name & note")}</button>
        <span className={`tinbox-ex ${ex.cls}`}>{ex.text}{t.modelUsed ? ` · ${t.modelUsed.replace(/^(OpenCode Go|Claude Code) · /, "")}` : ""}</span>
        {t.mayTrain && <span className="train-tag" title={L("השירות הזה עשוי להשתמש במה שנשלח אליו לאימון; מידע רגיש מוסתר לפני שליחה", "This service may use what it is sent for training; sensitive info is hidden before sending")}>⚠ {L("עשוי לאמן על המידע שלך", "may train on your data")}</span>}
        <span className={`tinbox-st ${st.cls}`}>{st.text}{minutes !== undefined ? ` · ${minutes} ${L("דק׳", "min")}` : ""}</span>
        <RunWidget run={run} />
        {(t.status === "running" || t.status === "needs-approval") && <button type="button" className="danger" disabled={busy} onClick={() => void act(`/api/task-inbox/tasks/${t.id}/stop`)}>■ {L("עצור", "Stop")}</button>}
        {t.status === "done" && <button type="button" onClick={copy}>📋 {L("העתק ל-Claude", "Copy for Claude")}</button>}
        <BuiltButton t={t} busy={busy} act={act} />
        {t.status !== "declined" && t.status !== "skipped" && <AssignPicker id={t.id} current={assignOfExecutor(t.runBy, t.model)} {...modelProp(t, state)} {...codexProp(t)} {...onlyProp(t)} />}
      </div>
      <MovedLine t={t} />
      {attempts.length > 0 && (
        <section>
          <h3>{L("ניסיונות ביצוע", "Task attempts")}</h3>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8 }}>
            {(["codex", "claude"] as const).map((agent) => {
              const rows = attempts.filter((r) => r.agent === agent).reverse();
              return <div key={agent}>
                <b>{agent === "codex" ? "Codex" : "Claude Code"} ({rows.length})</b>
                {rows.map((r, i) => (
                  <p className="small" key={i}>
                    {r.limited ? L("מגבלת שימוש", "Usage limit") : r.stopped ? L("נעצר", "Stopped") : statusChip({ ...t, status: r.status }).text}
                    {" · "}{Math.round(r.ms / 100) / 10} {L("שנ׳", "s")}<br />
                    <time dir="auto">{new Date(r.at).toLocaleString()}</time>
                  </p>
                ))}
              </div>;
            })}
          </div>
          {alternate && <button type="button" disabled={busy} onClick={() => void act(`/api/task-inbox/tasks/${encodeURIComponent(t.id)}/reassign`, { to: alternate })}>
            {L("העבר ל־", "Move to ")}{alternate === "codex" ? "Codex" : "Claude Code"}
          </button>}
        </section>
      )}
      <HandoffLine t={t} />
      {t.modelFallback && <p className="small warn" dir="auto">↘ {L("המודל שנבחר לא היה זמין (מכסה), עבר אוטומטית:", "The chosen model could not run (quota), switched by itself:")} <span dir="ltr">{t.modelFallback}</span></p>}
      <AgentLabelLines title={t.title} name={t.label?.name} note={t.label?.note} doing={t.status === "running" ? agentDoing({ state: "running", tool: t.decisions?.at(-1)?.what?.split(/\s+/)[0] }) : undefined} />
      {editing && (
        <AgentLabelEditor
          title={t.title}
          label={t.label ?? {}}
          save={(l: AgentLabel) => api<{ label: AgentLabel }>(`/api/task-inbox/tasks/${encodeURIComponent(t.id)}/label`, { method: "PUT", body: l }).then((r) => setT({ ...t, label: r.label }))}
          onClose={() => setEditing(false)}
        />
      )}
      {t.runAsk && <RunAsk t={t} state={state} act={act} busy={busy} />}
      {t.note && <p className="small tinbox-err">{t.note}</p>}
      {t.failure && t.status !== "done" && t.status !== "running" && <FailureChip f={t.failure} />}
      <StepsMeter t={t} run={run} card />
      {!!t.stepLog?.length && (
        <section className="card stack tinbox-doing">
          <b>{t.status === "running" ? L("מה הוא עושה עכשיו", "What it is doing") : L("הצעדים האחרונים", "The last steps")}</b>
          <ol className="small tinbox-doing-list">
            {[...t.stepLog].reverse().map((s, i) => (
              <li key={`${s.at}-${i}`} className={`${i === 0 && t.status === "running" ? "now" : "muted"}${s.error ? " err" : ""}`} dir="auto">
                {s.reason ? (
                  <details>
                    <summary>{describeStep(s, getLocale() === "he")}<span className="muted"> · {ago(Date.now() - s.at)}</span></summary>
                    <span className="small" dir="auto">{s.fail && SIDE_TEXT[s.fail.side] ? `${L(SIDE_TEXT[s.fail.side].he, SIDE_TEXT[s.fail.side].en)}: ` : ""}{s.reason}</span>
                  </details>
                ) : (
                  <>
                    {describeStep(s, getLocale() === "he")}
                    <span className="muted"> · {ago(Date.now() - s.at)}</span>
                  </>
                )}
              </li>
            ))}
          </ol>
        </section>
      )}

      {t.pending && (
        <StepApprovalCard pending={t.pending} ruleText={ruleText(t.pending.rule)} left={ago(Date.now() - t.pending.until)} busy={busy} onAnswer={(decision, edited) => void act(`/api/task-inbox/tasks/${t.id}/answer`, { requestId: t.pending!.requestId, decision, ...(edited ? { edited } : {}) })} />
      )}

      <div className="tinbox-cols">
        <section className="card stack">
          <h2>{L(`המשימה (מ-${fromName(t.from)})`, `The task (from ${fromName(t.from)})`)}</h2>
          <div><b className="small">{L("מטרה", "Goal")}</b><p className="tinbox-goal">{t.goal}</p></div>
          {t.acceptance && <div><b className="small">{L("קבלה", "Acceptance")}</b><p className="tinbox-goal">{t.acceptance}</p></div>}
          {t.outOfScope && <div><b className="small">{L("מחוץ לתחום", "Out of scope")}</b><p className="tinbox-goal">{t.outOfScope}</p></div>}
          {/* An older or relayed task may come without its paths: show the line only when there are some. */}
          <TaskPaths t={t} />
          {t.check && <div><b className="small">{L("בדיקה", "Check")}</b> <code dir="ltr">{t.check}</code></div>}
          <p className="small muted">{L(`גבולות: תקרה ${Math.max(t.maxMinutes, 120)} דק׳ · עד ${t.maxFiles} קבצים · סיכון ${t.risk === "low" ? "נמוך" : t.risk === "high" ? "גבוה" : "בינוני"}`, `Limits: ${Math.max(t.maxMinutes, 120)} min ceiling · up to ${t.maxFiles} files · ${t.risk} risk`)}</p>
        </section>

        <section className="card stack">
          <h2>{L("תוכנית", "Plan")} <span className="small muted">{(() => { const who = t.runBy === "claude" ? "Claude Code" : t.runBy === "opencode" ? "OpenCode Go" : t.runBy === "ghostcli" ? "GhostCLI" : t.runBy === "local" ? L("המודל המקומי", "the local model") : "Antigravity"; return L(`חי, מ-${who}`, `live, from ${who}`); })()}</span></h2>
          {t.plan?.length ? <ul className="tinbox-plan">{t.plan.map((p, i) => <li key={i} className={p.status}>{p.status === "completed" ? "✓" : p.status === "in_progress" ? "▸" : "○"} {p.content}</li>)}</ul> : <p className="small muted">{L("עוד אין תוכנית.", "No plan yet.")}</p>}
          <b className="small">{L("אישורים בדרך", "Approvals on the way")}</b>
          <p className="small">{L(`אוטומטי · ${auto} צעדים לפי כלל`, `Automatic · ${auto} steps by rule`)}</p>
          {denied.slice(-6).map((d, i) => <p key={i} className="small"><span className="tinbox-st bad">{L("נדחה לפי כלל", "Denied by rule")}</span> <code dir="ltr">{d.what}</code> <span className="muted">({ruleText(d.rule)})</span></p>)}
          {t.review && (
            <div className="stack">
              <b className="small">{L("סקירה של מודל שני", "Second model's review")}</b>
              <p className="small"><span className={`tinbox-st ${t.review.verdict === "ok" ? "ok" : "bad"}`}>{t.review.verdict === "ok" ? L("תקין", "OK") : t.review.verdict === "doubtful" ? L("מפוקפק", "Doubtful") : L("נדחה", "Rejected")}</span> <span className="muted">({t.review.model})</span></p>
              {(t.review.reasons ?? []).map((r, i) => <p key={i} className="small">{r}</p>)}
              {t.review.offTask && <p className="small">{L("השומר ראה עבודה מחוץ למשימה:", "The watchdog saw off-task work:")} {t.review.offTask}</p>}
            </div>
          )}
          {t.watchLog?.length ? (
            <div className="stack">
              <b className="small">{L("השומר והצלה", "Watchdog and rescue")}</b>
              {t.watchLog.slice(-6).map((w, i) => <p key={i} className="small" dir="ltr">{w.text}</p>)}
            </div>
          ) : null}
          {(t.decisions ?? []).filter((d) => d.verdict === "ask").map((d, i) => <p key={`a${i}`} className="small"><TierChip tier="ask" /> <code dir="ltr">{d.what}</code> → {d.edited ? <>{L("נערך ורץ במקומו:", "edited, run instead:")} <code dir="ltr" className="step-key">{d.edited}</code></> : d.answer === "allow" ? L("אושר", "allowed") : d.answer === "timeout" ? L("נדחה (אין תשובה)", "denied (no answer)") : d.answer ? L("נדחה", "denied") : L("מחכה", "waiting")}</p>)}
        </section>
      </div>

      {hasReview(t) && <section className="card stack"><ReviewPane key={`${t.status}-${t.ownerReview?.at ?? 0}-${t.headSha ?? ""}`} id={t.id} /></section>}

      {!!t.files?.length && (
        <section className="card stack">
          <div className="row"><h2 className="grow">{L("שינויים", "Changes")}</h2><span className="small muted">{t.files.length} {L("קבצים", "files")} · <span className="tinbox-plus">+{t.files.reduce((n, f) => n + f.added, 0)}</span> <span className="tinbox-minus">−{t.files.reduce((n, f) => n + f.removed, 0)}</span></span></div>
          {t.files.map((f) => <div key={f.path} className="small" dir="ltr">{f.path} <span className="tinbox-plus">+{f.added}</span> <span className="tinbox-minus">−{f.removed}</span></div>)}
          {typeof t.diff === "string" && <pre className="tinbox-diff" dir="ltr">{t.diff.split("\n").slice(0, 400).map((l, i) => <div key={i} className={l.startsWith("+") && !l.startsWith("+++") ? "dp" : l.startsWith("-") && !l.startsWith("---") ? "dm" : l.startsWith("@@") ? "dh" : ""}>{l || " "}</div>)}</pre>}
        </section>
      )}

      {!!t.checks?.length && (
        <section className="card stack">
          <h2>{L("בדיקות של KesherAI", "KesherAI's checks")}</h2>
          {t.checks.map((c, i) => (
            <div key={i} className="row wrap small tinbox-check">
              <b className="grow">{c.name === "paths" ? L("נתיבים מותרים", "Allowed paths") : c.name === "secrets and privacy" ? L("סריקת סודות ופרטיות", "Secrets and privacy scan") : c.name}</b>
              {c.command && <code dir="ltr">{c.command}</code>}
              <span className={`tinbox-st ${c.ok ? "good" : "bad"}`}>{c.ok ? "✓" : "✕"} {c.note}</span>
            </div>
          ))}
          <p className="small muted">{L("הבדיקות רצות על ידי KesherAI עצמו, לא על ידי הסוכן, בעדיפות נמוכה.", "The checks are run by KesherAI itself, not by the agent, at low priority.")}</p>
        </section>
      )}

      {(t.pushed || t.summary) && (
        <section className="card stack">
          <h2>{L("תוצאה", "Result")}</h2>
          {t.pushed && <p className="small">{L("ענף", "Branch")} <code dir="ltr">{t.branch}</code> · {L("נדחף · קומיט", "pushed · commit")} <code dir="ltr">{(t.headSha ?? "").slice(0, 7)}</code>{t.resultWritten ? L(` · התוצאה נכתבה ל-results/${t.id}.md ב-kesher-inbox. Claude יבדוק וימזג.`, ` · the result is in results/${t.id}.md on kesher-inbox. Claude will review and merge.`) : ""}</p>}
          {t.summary && <p className="tinbox-goal small">{t.summary}</p>}
        </section>
      )}
    </div>
  );
}

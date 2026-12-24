import { defaultFamilyFor, EXECUTOR_NAMES, handoffChainText, isStuckNote, runStarting, taskProgress, type InboxModel, type InboxStatus, type InboxSummaryState, type InboxTaskSummary, type ModelFamily, type RunView } from "@kesher/shared";
import { getLocale, he$ } from "../i18n";
import { RunUndoButton } from "./RunUndoButton";
import { LoadingRows } from "../ui/StateViews";

/** Chooses the task inbox text for the active locale. */
export const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The model picker's part of "Who does it", for an Antigravity task that has not started. */
export function modelProp(t: InboxTaskSummary, state: InboxSummaryState): { model?: { list: InboxModel[]; pick: string; auto: ModelFamily } } {
  // Any time it is not running: a failed or put-off task runs again on the model picked here.
  if (t.runBy !== "antigravity" || !["waiting", "queued", "deferred-quota", "failed", "partial"].includes(t.status)) return {};
  return { model: { list: state.models ?? [], pick: t.model ?? "", auto: defaultFamilyFor(t) } };
}

/** "Model" and "Reasoning" for a Codex task that is not running (the server keeps a running task's choice). */
export function codexProp(t: InboxTaskSummary): { codex?: { pick: string } } {
  if (t.runBy !== "codex" || !["waiting", "queued", "deferred-quota", "failed", "partial"].includes(t.status)) return {};
  return { codex: { pick: t.model ?? "" } };
}

/** The "only this executor" switch of "Who does it": for a task given to an executor that has not started or ended. */
export function onlyProp(t: InboxTaskSummary): { only?: { on: boolean } } {
  return t.executor !== "auto" && ["waiting", "queued", "deferred-quota"].includes(t.status) ? { only: { on: !!t.onlyThis } } : {};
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
export function StepsMeter({ t, run, card }: { t: InboxTaskSummary; run?: RunView | undefined; card?: boolean }) {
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

/** A status's chip: its words and colour. */
export function statusChip(t: InboxTaskSummary): { text: string; cls: string } {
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
export function BuiltButton({ t, busy, act }: { t: Pick<InboxTaskSummary, "id" | "status">; busy: boolean; act: Act }) {
  if (!BUILT_FROM.has(t.status)) return null;
  const mark = () => {
    const note = prompt(L("לסמן שהמשימה כבר נבנתה? אפשר לציין קומיט או קובץ (לא חובה)", "Mark it as already built? You can add the commit or file (optional)"), "");
    if (note === null) return;
    void act(`/api/task-inbox/tasks/${encodeURIComponent(t.id)}/built`, { note: note.trim() });
  };
  return <button type="button" disabled={busy} title={L("התכונה כבר קיימת בקוד: מסיים כהושלם בלי ריצה", "The feature is already in the code: ends as done without a run")} onClick={mark}>✓ {L("כבר נבנה", "Already built")}</button>;
}

/** The executor's chip. */
export function executorChip(runBy: InboxTaskSummary["runBy"], kind?: InboxTaskSummary["kind"]): { text: string; cls: string } {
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
export const exName = (ex: InboxTaskSummary["runBy"]): string => (ex === "local" ? L("המודל המקומי", "the local model") : ex === "opus" ? L("סוכן Opus", "the Opus agent") : EXECUTOR_NAMES[ex]);
/** "HH:MM" in the user's own time (24 h). */
const hhmm = (ms: number) => new Date(ms).toLocaleTimeString(getLocale() === "he" ? "he-IL" : "en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });

/**
 * The quota failover's line for a task (quota-failover.ts): "↪ moved from Antigravity (quota) · back at 18:00", or,
 * for a hand-picked task while "move my tasks too" is off, the PC's ask to move it.
 */
export function MovedLine({ t }: { t: InboxTaskSummary }) {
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
export function HandoffLine({ t }: { t: InboxTaskSummary }) {
  const ended = t.status === "done" || t.status === "partial" || t.status === "failed";
  const he = getLocale() === "he";
  const text = handoffChainText(t.chain ?? [], he, ended ? undefined : { by: t.runBy, status: t.status });
  // The last move's reason ("handed to GhostCLI: a bigger leftover", "stays on Claude Code"), from the PC, in English.
  const why = [...(t.chain ?? [])].reverse().find((c) => c.why)?.why;
  if (!text && why) return <div className="small tinbox-chain" dir="ltr">⇄ {why}</div>;
  if (!text || (!t.handoff && !why && (t.chain ?? []).every((c) => c.by === t.runBy))) return null;
  return <div className="small tinbox-chain" dir={he ? "rtl" : "ltr"} title={t.handoff ? L("ממשיך עבודה של סוכן אחר", "Continues another agent's work") : undefined}>⇄ {text}{why ? <span dir="ltr"> · {why}</span> : null}</div>;
}

/** "2 min ago" / "in 1 h 35 min". */
export function ago(ms: number): string {
  const min = Math.max(0, Math.round(Math.abs(ms) / 60_000));
  const h = Math.floor(min / 60);
  const txt = h ? L(`${h} שע׳ ו-${min % 60} דק׳`, `${h} h ${min % 60} min`) : L(`${min} דק׳`, `${min} min`);
  return ms >= 0 ? L(`לפני ${txt}`, `${txt} ago`) : L(`בעוד ${txt}`, `in ${txt}`);
}

/** What to paste to Claude for its review. */
export function forClaude(t: InboxTaskSummary): string {
  return [`Inbox ${t.id}: ${t.status}`, `Branch: ${t.pushed ? t.branch : "(not pushed)"}${t.headSha ? ` @ ${t.headSha.slice(0, 7)}` : ""}`, `Checks: ${(t.checks ?? []).map((c) => `${c.name} ${c.ok ? "ok" : "FAIL"}`).join(", ") || "none"}`, `Result: results/${t.id}.md on kesher-inbox`, ...(t.note ? [`Note: ${t.note}`] : [])].join("\n");
}

/** Tasks whose Run was just tapped (task id -> when, ms): their card shows "Starting…" instead of Run (memory only). */
export const runTapped = new Map<string, number>();

/** Whether a task shows "Starting…": Run was tapped and the PC's next report has not moved it (or 60 s have not passed). */
export const startingNow = (t: InboxTaskSummary): boolean => runStarting(runTapped.get(t.id), t.status === "waiting" || t.status === "failed" || t.status === "partial" || t.status === "deferred-quota" || !!t.runAsk, Date.now());

export type Act = (path: string, body?: unknown, runOf?: string) => Promise<void>;

/**
 * The PC's question "Run this task in Antigravity?", with what the user needs to decide. After a task ended and others
 * are in line it reads "Done: X. Next in line: Y — Start?" with Start / Skip / Clear the queue (nothing starts by itself).
 */
export function RunAsk({ t, state, act, busy, source }: { source: string; t: InboxTaskSummary; state: InboxSummaryState; act: Act; busy: boolean }) {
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
        <span>{L("מאת", "From")} {source}</span>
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

/** Keeps the breadcrumb and title in place while the task code or data loads. */
export function TaskPageLoading({ id, task }: { id: string; task: InboxTaskSummary | undefined }) {
  return (
    <div className="page stack tinbox tinbox-task">
      <p className="small"><a href="#/task-inbox">📥 {L("תיבת משימות", "Task inbox")}</a> › <span dir="ltr">{id}</span></p>
      {task && <div className="row wrap"><h1 className="grow" dir="auto">{task.label?.name || task.title}</h1></div>}
      <LoadingRows what={L("את המשימה", "the task")} />
    </div>
  );
}

import { lazy, Suspense, useEffect, useState } from "react";
import { agentDoing, assignOfExecutor, describeStep, hasReview, safeSummaryTask, type AgentLabel, type InboxSummaryState, type InboxTaskSummary, type InboxTaskView, type RunView } from "@kesher/shared";
import { AgentLabelEditor, AgentLabelLines } from "../AgentLabel";
import { api } from "../api";
import { AssignPicker } from "../AssignPicker";
import { clipboardWrite } from "../clipboard";
import { SIDE_TEXT } from "../failure-words";
import { FailureChip } from "../FailureViews";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { keepIfSame, startPolling } from "../poll";
import { LoadingRows } from "../ui/StateViews";
import { RunWidget } from "./RunsPage";
import { StepApprovalCard, TierChip } from "./StepTiers";
import { ago, BuiltButton, codexProp, executorChip, forClaude, HandoffLine, L, modelProp, MovedLine, onlyProp, RunAsk, statusChip, StepsMeter, TaskPageLoading, type Act } from "./TaskInboxParts";

const ReviewPane = lazy(() => import("./ReviewPane").then((m) => ({ default: m.ReviewPane })));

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

/** A task's own page: the spec, the live plan, the policy, an asked step, the changes, the checks and the result. */
export function TaskPage({ id, state, act, busy, run, fromName, initial }: { fromName: (from: InboxTaskSummary["from"]) => string; id: string; state: InboxSummaryState; act: Act; busy: boolean; run?: RunView | undefined; initial?: unknown }) {
  // The whole task, made safe like the list (an older PC or the relay may leave out or null any field).
  const safe = (r: unknown) => (safeSummaryTask(r) as InboxTaskView | undefined) ?? null;
  const [t, setT] = useState<InboxTaskView | null | undefined>(() => (initial === undefined ? undefined : safe(initial)));
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    const get = () => api<unknown>(`/api/task-inbox/tasks/${encodeURIComponent(id)}`).then((r) => setT((old) => keepIfSame(old, safe(r))), () => setT(null));
    return startPolling(get, 3000, { whenHidden: "pause" });
  }, [id]);
  if (t === undefined) return <TaskPageLoading id={id} task={state.tasks.find((task) => task.id === id)} />;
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
      <div className="row wrap">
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
      {t.runAsk && <RunAsk source={fromName(t.from)} t={t} state={state} act={act} busy={busy} />}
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
          {!!t.allowedPaths?.length && <div><b className="small">{L("נתיבים מותרים", "Allowed paths")}</b><div className="row wrap">{t.allowedPaths.map((p) => <code key={p} dir="ltr">{p}</code>)}</div></div>}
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

      {hasReview(t) && <section className="card stack">
        <Suspense fallback={<LoadingRows what={L("את השינויים", "the changes")} />}>
          <ReviewPane key={`${t.status}-${t.ownerReview?.at ?? 0}-${t.headSha ?? ""}`} id={t.id} />
        </Suspense>
      </section>}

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

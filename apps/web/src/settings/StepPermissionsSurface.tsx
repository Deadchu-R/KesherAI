/**
 * The Task Inbox's approval cards and the three permission tiers inside the chat (the `step_permissions_status` tool;
 * WORK_LIST 0b) and in Settings › Task inbox. The card shows how many steps wait for an answer and how many kinds are
 * remembered as Always-allow or Blocked; the panel has the waiting approval cards (Allow once, Deny, Always allow
 * this kind, Block this kind) and the remembered tiers with Remove. Every button is the Tasks page's own API call
 * (`/api/task-inbox/tasks/:id/answer`, `/api/task-inbox/step-rules`), never a model turn, so it works the same on a
 * 390 px phone and over remote (the answer routes accept only this computer or a paired phone).
 */
import { useState } from "react";
import type { InboxState, InboxTaskSummary, StepRule } from "@kesher/shared";
import { api } from "../api";
import { toast } from "../library";
import { inboxSummaryPath } from "../inbox-delta";
import { StepApprovalCard, StepRulesList } from "../pages/StepTiers";
import { L, StateNote, StatusCard, StatusPanel, useLive } from "../StatusSurfaceShell";
import { loadState } from "../status-surfaces-view";
import "../pages/step-tiers.css";
import type { SurfaceCardProps, SurfacePanelProps } from "../surfaces";
import { Card } from "../ui/Look";

/** What the surface reads: the tasks that wait for an answer, and the remembered tiers. */
interface View {
  asks: InboxTaskSummary[];
  rules: StepRule[];
}

const read = async (): Promise<View> => {
  const [s, r] = await Promise.all([api<InboxState>(inboxSummaryPath()), api<{ rules: StepRule[] }>("/api/task-inbox/step-rules")]);
  return { asks: s.tasks.filter((t) => !!t.pending), rules: r.rules };
};

/** The time left of an ask as words ("in 25 min"). */
const left = (until: number) => L(`נדחה בעוד ${Math.max(0, Math.round((until - Date.now()) / 60_000))} דק׳`, `denied in ${Math.max(0, Math.round((until - Date.now()) / 60_000))} min`);

/** The cards of the waiting steps and the remembered tiers, acting through the Tasks page's routes. */
function Body({ data, reload }: { data: View; reload: () => void }) {
  const [busy, setBusy] = useState(false);
  const done = (p: Promise<unknown>) => {
    setBusy(true);
    void p.then(reload, (e: Error) => toast(e.message)).finally(() => setBusy(false));
  };
  return (
    <div className="stack">
      {data.asks.length === 0 && <p className="muted small" dir="auto">{L("אין צעד שמחכה לאישורך עכשיו.", "No step is waiting for your answer now.")}</p>}
      {data.asks.map((t) => (
        <div key={t.id} className="stack">
          <b className="small step-task-title" dir="auto">{t.title}</b>
          <StepApprovalCard pending={t.pending!} ruleText={t.pending!.rule} left={left(t.pending!.until)} busy={busy} onAnswer={(decision, edited) => done(api(`/api/task-inbox/tasks/${encodeURIComponent(t.id)}/answer`, { method: "POST", body: { requestId: t.pending!.requestId, decision, ...(edited ? { edited } : {}) } }))} />
        </div>
      ))}
      <h3>{L("הרשאות שזכרתי", "Remembered permissions")}</h3>
      <StepRulesList rules={data.rules} busy={busy} onRemove={(key) => done(api(`/api/task-inbox/step-rules?key=${encodeURIComponent(key)}`, { method: "DELETE" }))} />
    </div>
  );
}

/** The one-line state: waiting steps and remembered kinds. */
const summary = (d: View) => (d.asks.length ? L(`${d.asks.length} מחכים`, `${d.asks.length} waiting`) : L(`${d.rules.length} זכורים`, `${d.rules.length} saved`));

/**
 * The chat's card: the counts, and the first waiting approval so it can be answered without leaving the chat.
 *
 * @param props - `item`: the item the tool made.
 */
export function StepPermissionsCard({ item }: SurfaceCardProps) {
  const { data, error, reload } = useLive(read, 15_000);
  const state = loadState(data, error, false);
  return (
    <StatusCard item={item} icon="🛡️" title={L("אישורי סוכנים והרשאות", "Agent approvals and permissions")} state={state} error={error} retry={reload} empty="" {...(data ? { stateWord: summary(data), tone: data.asks.length ? "warn" : "muted" } : {})}>
      {data && <Body data={{ ...data, asks: data.asks.slice(0, 1) }} reload={reload} />}
    </StatusCard>
  );
}

/**
 * The side panel (full screen on the phone): every waiting approval and the remembered tiers.
 *
 * @param props - `full` / `onFull`: full screen.
 */
export function StepPermissionsPanel({ full, onFull }: SurfacePanelProps) {
  const { data, error, reload } = useLive(read, 15_000);
  const state = loadState(data, error, false);
  return (
    <StatusPanel icon="🛡️" title={L("אישורי סוכנים והרשאות", "Agent approvals and permissions")} full={full} onFull={onFull} className="step-permissions-panel">
      {state !== "done" || !data ? <StateNote state={state} empty="" error={error} retry={reload} /> : <Body data={data} reload={reload} />}
    </StatusPanel>
  );
}

/** Settings › Task inbox: the remembered tiers with Remove (the cards that add to them are on the task page). */
export function StepPermissionsSettings() {
  const { data, error, reload } = useLive(read, 0);
  const state = loadState(data, error, false);
  return (
    <Card as="section" variant="card" className="stack" id="settings-step-permissions">
      <h2>{L("הרשאות צעדים של סוכנים", "Agent step permissions")}</h2>
      {state !== "done" || !data ? <StateNote state={state} empty="" error={error} retry={reload} /> : <Body data={{ ...data, asks: [] }} reload={reload} />}
    </Card>
  );
}

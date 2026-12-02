import { useState } from "react";
import type { LeadApproval, LeadCard, LeadRow } from "@kesher/shared";
import { api } from "../api";
import { executorName } from "../dispatch-view";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { refreshLead, useLeadLive } from "../lead-live";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
const ICON: Record<LeadCard["kind"], string> = { started: "▶", step: "⋯", done: "✅", failed: "❌", partial: "◐", quota: "⏳", retry: "↻", info: "•" };
const exName = (e: string) => executorName(e as Parameters<typeof executorName>[0], getLocale() === "he");

/** One tappable row of the panel: opens the task on the board. */
function Row({ r, extra }: { r: LeadRow; extra?: string }) {
  return (
    <li>
      <a href={`#/task-inbox?task=${encodeURIComponent(r.id)}`} className="lead-row">
        <bdi>{r.title}</bdi> <span className="muted small">{exName(r.executor)}{r.step ? ` · ${r.step.n}/${r.step.m}` : ""}{extra ? ` · ${extra}` : ""}</span>
      </a>
    </li>
  );
}

/** An approval waiting for the owner, with Approve and Deny that act at once (POST /api/inbox/answer). */
function ApprovalCard({ a }: { a: LeadApproval }) {
  const [busy, setBusy] = useState(false);
  const answer = (decision: "allow" | "deny") => {
    setBusy(true);
    void api("/api/inbox/answer", { method: "POST", body: { kind: a.kind, conversationId: a.conversationId, requestId: a.requestId, decision } })
      .catch((e: Error) => toast(e.message))
      .finally(() => {
        setBusy(false);
        void refreshLead();
      });
  };
  return (
    <li className="lead-approval card">
      <div><b><bdi>{a.title}</bdi></b> <span className="muted small"><bdi>{a.tool}</bdi></span></div>
      <p className="small"><bdi>{a.preview.slice(0, 200)}</bdi></p>
      <div className="row">
        <button type="button" className="primary" disabled={busy} onClick={() => answer("allow")}>{L("אשר", "Approve")}</button>
        <button type="button" disabled={busy} onClick={() => answer("deny")}>{L("דחה", "Deny")}</button>
      </div>
    </li>
  );
}

/**
 * The lead chat's live part (Roee, 2.12): the "מה מחכה" panel, the approvals that wait for him (act directly) and the
 * stream of task status cards, from the PC's own notifications (lead-live.ts). 390 px: one column, rows wrap.
 */
export function LeadLive() {
  const { cards, panel, approvals, channel } = useLeadLive();
  const w = panel.waiting.reduce((a, x) => a + x.count, 0);
  return (
    <section className="lead-live stack" aria-label={L("מה מחכה", "What is waiting")}>
      <details className="card lead-panel" open>
        <summary><b>{L("מה מחכה", "What is waiting")}</b> <span className="muted small">{L(`${w} מחכות · ${panel.running.length} רצות · ${panel.needCount} צריכות אותך`, `${w} waiting · ${panel.running.length} running · ${panel.needCount} need you`)}</span></summary>
        <ul className="lead-list">
          {panel.needs.map((r) => <Row key={`n${r.id}`} r={r} extra={r.why === "failed" ? L("נכשלה", "failed") : L("מחכה לאישור", "needs approval")} />)}
          {panel.running.map((r) => <Row key={`r${r.id}`} r={r} extra={L("רצה", "running")} />)}
          {panel.waiting.map((x) => <Row key={`w${x.executor}`} r={x.next} extra={L(`${x.count} בתור, הבאה`, `${x.count} queued, next`)} />)}
          {!panel.needs.length && !panel.running.length && !panel.waiting.length && <li className="muted small">{L("אין כלום בתור.", "Nothing in line.")}</li>}
        </ul>
      </details>
      {approvals.length > 0 && <ul className="lead-list" aria-label={L("אישורים", "Approvals")}>{approvals.map((a) => <ApprovalCard key={a.requestId} a={a} />)}</ul>}
      {channel.length > 0 && (
        <ul className="lead-list lead-cards" aria-label={L("קלוד", "Claude")}>
          {channel.slice(-6).reverse().map((m) => (
            <li key={m.id} className={`lead-card ${m.from}`}>
              <span aria-hidden="true">{m.from === "claude" ? "🤖" : "📨"}</span> <b>{m.from === "claude" ? "Claude" : L("נשלח לקלוד", "Sent to Claude")}</b> <span className="muted small">{m.from === "lead" ? (m.read ? L("נקרא", "read") : L("ממתין", "pending")) : ""}</span> <bdi>{m.text}</bdi>
            </li>
          ))}
        </ul>
      )}
      {cards.length > 0 && (
        <ul className="lead-list lead-cards" aria-live="polite" aria-label={L("אירועי משימות", "Task events")}>
          {cards.slice().reverse().slice(0, 12).map((c) => (
            <li key={c.id} className={`lead-card ${c.kind}`}>
              <a href={c.path ?? "#/task-inbox"}><span aria-hidden="true">{ICON[c.kind]}</span> <bdi>{c.title}</bdi>{c.step ? ` ${c.step.n}/${c.step.m}` : ""}{c.detail ? <span className="muted small"> · <bdi>{c.detail}</bdi></span> : null}</a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The count of items that need the owner (approvals, failed tasks, tasks waiting for approval), beside the menu's pinned entry. */
export function LeadBadge() {
  const n = useLeadLive().panel.needCount;
  if (!n) return null;
  return <span className="nav-count lead-badge" aria-label={getLocale() === "he" ? `${n} צריכים אותך` : `${n} need you`}>{n}</span>;
}

import { useState, type ReactNode } from "react";
import { buildDaily, proactiveCards, type LeadApproval, type LeadCard, type LeadProactive, type LeadRow, type LeadTask, type MorningProposal } from "@kesher/shared";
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
export function ApprovalCard({ a }: { a: LeadApproval }) {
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

/** Clock time for a card (HH:MM, the device's own zone). */
const hhmm = (ms: number) => new Date(ms).toLocaleTimeString(getLocale() === "he" ? "he-IL" : "en-GB", { hour: "2-digit", minute: "2-digit" });

/** One proactive card (Roee, 2.12): what happened, and buttons that act at once through the PC's own API. */
function ProactiveCard({ c, later }: { c: LeadProactive; later: (id: string) => void }) {
  const [busy, setBusy] = useState(false);
  const act = (path: string, body?: object) => {
    setBusy(true);
    void api(path, { method: "POST", ...(body ? { body } : {}) })
      .then(() => later(c.id))
      .catch((e: Error) => toast(e.message))
      .finally(() => {
        setBusy(false);
        void refreshLead();
      });
  };
  const task = (id: string) => `/api/task-inbox/tasks/${encodeURIComponent(id)}`;
  let head: string;
  let body: ReactNode;
  let buttons: ReactNode;
  if (c.kind === "stuck") {
    head = L(`⏱ משימה רצה ${c.minutes} דקות בלי לסיים`, `⏱ A task has run ${c.minutes} minutes without ending`);
    body = <a href={`#/task-inbox?task=${encodeURIComponent(c.task.id)}`} className="lead-row"><bdi>{c.task.title}</bdi> <span className="muted small">{exName(c.task.executor)}</span></a>;
    buttons = <button type="button" className="primary" disabled={busy} onClick={() => act(`${task(c.task.id)}/stop`)}>{L("עצור", "Stop")}</button>;
  } else if (c.kind === "release") {
    head = c.gaveUpUntil ? L("⬇ גרסה חדשה מחכה: ההתקנה האוטומטית ויתרה להיום", "⬇ A new version waits: the automatic install gave up for today") : L(`⬇ גרסה חדשה מחכה מ-${hhmm(c.since ?? Date.now())} לרגע פנוי`, `⬇ A new version has waited since ${hhmm(c.since ?? Date.now())} for a free moment`);
    body = c.blockedBy.length ? <p className="small muted"><bdi>{L("מחכה ל: ", "Waiting for: ")}{c.blockedBy.join(", ")}</bdi></p> : null;
    buttons = (
      <>
        <button type="button" className="primary" disabled={busy} onClick={() => act("/api/updates/apply", { force: true })}>{L("התקן עכשיו", "Install now")}</button>
        <a className="button" href="#/updates">{L("פרטים", "Details")}</a>
      </>
    );
  } else {
    head = L(`⏳ המכסה השבועית של קלוד מתאפסת ב-${hhmm(c.resetsAt)} וכבר בשימוש רק ${c.used}%`, `⏳ Claude's weekly quota resets at ${hhmm(c.resetsAt)} and only ${c.used}% is used`);
    body = <p className="small"><bdi>{L(`${c.waiting} משימות מחכות לקלוד. להריץ את הבאה: `, `${c.waiting} tasks wait for Claude. Run the next: `)}{c.next.title}</bdi></p>;
    buttons = <button type="button" className="primary" disabled={busy} onClick={() => act(`${task(c.next.id)}/run`)}>{L("הרץ", "Run")}</button>;
  }
  return (
    <li className={`lead-approval lead-proactive card ${c.kind}`}>
      <div><b><bdi>{head}</bdi></b></div>
      {body}
      <div className="row">
        {buttons}
        <button type="button" disabled={busy} onClick={() => later(c.id)}>{L("אחר כך", "Later")}</button>
      </div>
    </li>
  );
}

/** Where "Later" is kept on this device (ids of the cards put off; at most 50). */
const LATER_KEY = "kesher.lead.later";

/** The cards put off on this device. */
function readLater(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(LATER_KEY) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(-50) : [];
  } catch {
    return [];
  }
}

/**
 * The cards the lead raises by itself (Roee, 2.12): a stuck task, a release that waits, Claude's weekly quota about to
 * reset unused. Built from the live data on every refresh (proactiveCards, lead-feed.ts); "Later" hides a card on this
 * device until its situation changes.
 */
export function ProactiveCards() {
  const { tasks, claude, update } = useLeadLive();
  const [dismissed, setDismissed] = useState<string[]>(readLater);
  const cards = proactiveCards({ tasks, ...(claude ? { claude } : {}), ...(update ? { update } : {}), dismissed: new Set(dismissed) }, Date.now());
  if (!cards.length) return null;
  const later = (id: string) =>
    setDismissed((d) => {
      const next = [...d.filter((x) => x !== id), id].slice(-50);
      try {
        localStorage.setItem(LATER_KEY, JSON.stringify(next));
      } catch {
        /* private mode: kept for this visit only */
      }
      return next;
    });
  return <ul className="lead-list" aria-label={L("החלטות שמחכות לך", "Decisions waiting for you")}>{cards.map((c) => <ProactiveCard key={c.id} c={c} later={later} />)}</ul>;
}

/**
 * The morning pass's proposal cards (Roee, 5.12): re-order, split or close a task. Nothing happens until he answers:
 * Approve acts through the PC's own API (no chat message), Reject and Later are remembered on the PC so the same
 * proposal is not asked twice (lead-morning.ts). Same card in the lead chat page, the chat surface and remote.
 */
export function MorningCards({ proposals }: { proposals: MorningProposal[] }) {
  const [busy, setBusy] = useState<string>();
  if (!proposals.length) return null;
  const answer = (id: string, decision: "approve" | "reject" | "later") => {
    setBusy(id);
    void api("/api/lead-chat/morning/decide", { method: "POST", body: { id, decision } })
      .catch((e: Error) => toast(e.message))
      .finally(() => {
        setBusy(undefined);
        void refreshLead();
      });
  };
  const head = { reorder: L("↕ לסדר מחדש לפי הקטגוריות", "↕ Re-order by the categories"), split: L("✂ לפצל משימה גדולה", "✂ Split a big task"), close: L("🗑 לסגור משימה", "🗑 Close a task") } as const;
  const yes = { reorder: L("החל", "Apply"), split: L("שלח לקלוד לפיצול", "Send to Claude to split"), close: L("סגור", "Close") } as const;
  return (
    <ul className="lead-list" aria-label={L("הצעות הבוקר", "Morning proposals")}>
      {proposals.map((p) => (
        <li key={p.id} className="lead-approval lead-proactive card morning">
          <div><b>{head[p.kind]}</b></div>
          <a href={`#/task-inbox?task=${encodeURIComponent(p.task.id)}`} className="lead-row"><bdi>{p.task.title}</bdi></a>
          <p className="small muted"><bdi>{L(p.reason.he, p.reason.en)}</bdi></p>
          <div className="row">
            <button type="button" className="primary" disabled={busy === p.id} onClick={() => answer(p.id, "approve")}>{yes[p.kind]}</button>
            <button type="button" disabled={busy === p.id} onClick={() => answer(p.id, "reject")}>{L("דחה", "Reject")}</button>
            <button type="button" disabled={busy === p.id} onClick={() => answer(p.id, "later")}>{L("אחר כך", "Later")}</button>
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * The lead's daily summary card (Roee, 2.12): what finished in the last 24 hours and what waits for him, from the same
 * live data as the panel (no model, no extra request). Each row opens its task; it updates with every live event.
 */
export function DailyCard({ tasks, approvals }: { tasks: LeadTask[]; approvals: LeadApproval[] }) {
  const d = buildDaily(tasks, approvals, Date.now());
  const why = { approval: L("מחכה לאישור", "needs approval"), failed: L("נכשלה", "failed"), run: L("מחכה ל'הרץ'", "waits for Run") } as const;
  const waitN = d.waits.length + d.approvals;
  return (
    <details className="card lead-panel lead-daily" open>
      <summary>
        <b>{L("סיכום יומי", "Daily summary")}</b>{" "}
        <span className="muted small">{L(`24 שעות: ${d.finishedCount} הסתיימו · ${d.failedCount} נכשלו · ${waitN} מחכות לך`, `24 hours: ${d.finishedCount} finished · ${d.failedCount} failed · ${waitN} wait for you`)}</span>
      </summary>
      <h4 className="small">{L("הסתיימו", "Finished")}{d.partialCount ? <span className="muted"> · {L(`${d.partialCount} חלקית`, `${d.partialCount} partly`)}</span> : null}</h4>
      <ul className="lead-list">
        {d.finished.map((r) => <Row key={`f${r.id}`} r={r} extra="✅" />)}
        {d.finishedCount > d.finished.length && <li className="muted small">{L(`ועוד ${d.finishedCount - d.finished.length}`, `and ${d.finishedCount - d.finished.length} more`)}</li>}
        {!d.finishedCount && <li className="muted small">{L("שום דבר לא הסתיים ב-24 השעות האחרונות.", "Nothing finished in the last 24 hours.")}</li>}
      </ul>
      <h4 className="small">{L("מחכה לך", "Waiting for you")}</h4>
      <ul className="lead-list">
        {d.waits.map((r) => <Row key={`w${r.id}`} r={r} extra={why[r.why]} />)}
        {d.approvals > 0 && <li className="muted small">{L(`${d.approvals} אישורים בצ'אטים (למטה)`, `${d.approvals} approvals in chats (below)`)}</li>}
        {!waitN && <li className="muted small">{L("אין כלום שמחכה לך.", "Nothing waits for you.")}</li>}
      </ul>
    </details>
  );
}

/**
 * The lead chat's live part (Roee, 2.12): the "מה מחכה" panel, the approvals that wait for him (act directly) and the
 * stream of task status cards, from the PC's own notifications (lead-live.ts). 390 px: one column, rows wrap.
 */
export function LeadLive() {
  const { cards, panel, approvals, channel, tasks, morning, leader } = useLeadLive();
  const w = panel.waiting.reduce((a, x) => a + x.count, 0);
  const lastSwitch = leader?.switches.at(-1);
  return (
    <section className="lead-live stack" aria-label={L("מה מחכה", "What is waiting")}>
      {leader && (leader.current || lastSwitch) && (
        <p className="muted small" aria-live="polite">
          {leader.current ? <>{L("מוביל עכשיו:", "Leading now:")} <b><bdi>{leader.current.name}</bdi></b></> : L("אף ספק לא מוביל עכשיו", "No provider leads now")}
          {leader.current && leader.current.why !== "first in the chain" ? <> · {L("למה:", "why:")} <bdi>{leader.current.why}</bdi></> : null}
        </p>
      )}
      <details className="card lead-panel" open>
        <summary><b>{L("מה מחכה", "What is waiting")}</b> <span className="muted small">{L(`${w} מחכות · ${panel.running.length} רצות · ${panel.needCount} צריכות אותך`, `${w} waiting · ${panel.running.length} running · ${panel.needCount} need you`)}</span></summary>
        <ul className="lead-list">
          {panel.needs.map((r) => <Row key={`n${r.id}`} r={r} extra={r.why === "failed" ? L("נכשלה", "failed") : L("מחכה לאישור", "needs approval")} />)}
          {panel.running.map((r) => <Row key={`r${r.id}`} r={r} extra={L("רצה", "running")} />)}
          {panel.waiting.map((x) => <Row key={`w${x.executor}`} r={x.next} extra={L(`${x.count} בתור, הבאה`, `${x.count} queued, next`)} />)}
          {!panel.needs.length && !panel.running.length && !panel.waiting.length && <li className="muted small">{L("אין כלום בתור.", "Nothing in line.")}</li>}
        </ul>
      </details>
      <ProactiveCards />
      <MorningCards proposals={morning} />
      <DailyCard tasks={tasks} approvals={approvals} />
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

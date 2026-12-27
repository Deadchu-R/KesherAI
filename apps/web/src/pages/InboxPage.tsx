/** The notifications page (#/inbox, #/watch); the top bar's bell and what both share are in InboxBell.tsx. */
import { lazy, Suspense, useEffect, useState } from "react";
import { previewText } from "@kesher/shared";
import { getLocale } from "../i18n";
import { noteTitle } from "../note-text";
import { useInbox, answerApproval, resolvedLabel, time, L, SEEN_KEY, SEEN_EVENT, seenAt, type InboxApproval } from "./InboxBell";
import { Button } from "../ui/Button";
import { Card } from "../ui/Look";

// Who waits on whom (the other waits and each agent's line) loads with the page, not with the bell.
const WhoWaits = lazy(() => import("../WhoWaits").then((m) => ({ default: m.WhoWaits })));

// The live screen view (its own tab, with the browser panel and approvals) loads when that tab opens: the bell in
// the app bar keeps this module in the first paint.
const ControlLive = lazy(() => import("../ControlLive").then((m) => ({ default: m.ControlLive })));

/** The inbox's tabs: what waits for you, the notifications, the computer's screen (once "Watch and approve"). */
export type InboxTab = "waiting" | "notes" | "screen";

/**
 * The inbox: everything that waits for your approval (chats and self-work), answered right here with Allow / Deny,
 * the latest notifications KesherAI sent, and the computer's screen while the agent uses it. One page for what
 * used to be two ("Notifications" and "Watch and approve"; redesign 2026-11). From the phone too.
 *
 * @param p.tab - The tab to open (#/watch opens the screen).
 */
export function InboxPage({ tab: first, item }: { tab?: InboxTab; item?: string }) {
  const [box, refresh] = useInbox(3000);
  const [tab, setTab] = useState<InboxTab>(first ?? "waiting");
  useEffect(() => {
    setTab(first ?? "waiting");
  }, [first]);
  const [busy, setBusy] = useState("");
  const [seen, setSeen] = useState(seenAt);
  // A notification or an alert opens the page on one approval: it is brought into view and marked, once.
  const shown = !!item && box.approvals.some((p) => encodeURIComponent(p.requestId) === item);
  useEffect(() => {
    if (shown) document.querySelector(".inbox-approval.asked")?.scrollIntoView({ block: "center" });
  }, [shown, item]);
  const newestNote = box.notes[0]?.at ?? 0;
  // Opening the page reads everything that is there.
  useEffect(() => {
    if (newestNote > seenAt()) {
      try {
        localStorage.setItem(SEEN_KEY, String(newestNote));
      } catch {
        /* private window: the bell keeps counting */
      }
      dispatchEvent(new Event(SEEN_EVENT));
    }
  }, [newestNote]);
  // "Mark all read": the notes highlighted as new on this page stop being highlighted (board task t15).
  const markAllRead = () => {
    try {
      localStorage.setItem(SEEN_KEY, String(newestNote));
    } catch {
      /* private window: the bell keeps counting */
    }
    setSeen(newestNote);
    dispatchEvent(new Event(SEEN_EVENT));
  };
  const answer = async (p: InboxApproval, decision: "allow" | "deny") => {
    setBusy(p.requestId);
    await answerApproval(p, decision);
    setBusy("");
    refresh();
  };
  return (
    <div className="page inbox">
      <div className="page-head">
        <h1>{L("תיבת דואר", "Inbox")}</h1>
        <p className="muted">{L("מה שמחכה לאישור שלך מכל שיחה ומהעבודה העצמית, ההתראות האחרונות, ומה שסוכן עושה בדפדפן ובמחשב.", "What waits for your approval from every chat and self-work, the latest notifications, and what an agent does in the browser and on the computer.")}</p>
      </div>
      <nav className="tabs" role="tablist" aria-label={L("תיבת דואר", "Inbox")}>
        {([["waiting", L("מחכה לך", "Waiting for you"), box.approvals.length], ["notes", L("הודעות", "Notifications"), 0], ["screen", L("מה הסוכן עושה", "What the agent is doing"), 0]] as const).map(([id, label, n]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? "on" : ""} onClick={() => setTab(id)}>
            {label}{n > 0 && <span className="tab-count">{n}</span>}
          </button>
        ))}
      </nav>
      {tab === "waiting" && (
      <Suspense fallback={<div className="page-loading" aria-busy="true" />}>
      <WhoWaits mine={box.approvals.length}>
        {box.approvals.length === 0 && <p className="muted">{L("אין מה לאשר כרגע. כשסוכן יחכה לך, זה יופיע כאן ובפעמון.", "Nothing to approve now. When an agent waits for you, it shows here and on the bell.")}</p>}
        {box.approvals.map((p) => (
          <Card as="article" variant="card" key={p.requestId} className={`inbox-approval${encodeURIComponent(p.requestId) === item ? " asked" : ""}`}>
            <div className="row wrap">
              <span className="inbox-src"><span className="waiting-dot" aria-hidden="true" />{p.kind === "self-work" ? L("עבודה עצמית", "Self-work") : L("שיחה", "Chat")}</span>
              {p.kind === "chat" ? <a href={`#/c/${p.conversationId}`} dir="auto"><strong>{p.title || L("שיחה", "Chat")}</strong></a> : <a href="#/self-work" dir="auto"><strong>{L("עבודה עצמית", "Self-work")}</strong></a>}
              <span className="grow" />
              <span className="muted small">{time(p.at)}</span>
            </div>
            <div className="row wrap"><code dir="ltr">{p.tool}</code>{p.purpose && <span dir="auto">{p.purpose}</span>}</div>
            {p.reason && <p className="muted small" dir="auto">{p.reason}</p>}
            <pre className="ctx-text inbox-preview" dir="ltr">{previewText(p.preview)}</pre>
            <div className="row inbox-actions">
              <Button variant="primary" disabled={busy === p.requestId} onClick={() => void answer(p, "allow")}>{L("אישור", "Allow")}</Button>
              <Button disabled={busy === p.requestId} onClick={() => void answer(p, "deny")}>{L("דחייה", "Deny")}</Button>
              <span className="grow" />
              <a className="small" href={p.kind === "chat" ? `#/c/${p.conversationId}` : "#/self-work"}>{p.kind === "chat" ? L("פתח את הצ׳אט", "Open the chat") : L("לעבודה העצמית", "Open self-work")}</a>
            </div>
          </Card>
        ))}
      </WhoWaits>
      </Suspense>
      )}
      {tab === "notes" && (
      <section className="stack">
        <div className="row">
          <span className="grow" />
          {newestNote > seen && (
            <button type="button" className="link-btn" onClick={markAllRead}>
              {L("סמן הכל כנקרא", "Mark all read")}
            </button>
          )}
        </div>
        {box.notes.length === 0 && <p className="muted">{L("עוד לא נשלחו התראות. הן מגיעות כשעבודה ארוכה נגמרת, כשהורדה מסתיימת או כשסוכן מחכה לך.", "No notifications yet. They come when long work ends, a download finishes, or an agent waits for you.")}</p>}
        <ul className="inbox-notes">
          {box.notes.map((n) => (
            <li key={`${n.at}-${n.title}`} className={n.resolved ? "resolved" : n.at > seen ? "new" : ""}>
              {n.path?.startsWith("#/") ? <a href={n.path} dir="auto"><strong>{noteTitle(n.title, getLocale())}</strong></a> : <strong dir="auto">{noteTitle(n.title, getLocale())}</strong>}
              <span className="muted small">{time(n.at)}</span>
              {n.resolved && <span className="inbox-resolved small">✓ {resolvedLabel(n.resolved)}</span>}
              {n.body && <p dir="auto">{n.body}</p>}
            </li>
          ))}
        </ul>
        <p className="muted small"><a href="#/settings/notifications">{L("הגדרות התראות (טלפון ומחשב)", "Notification settings (phone and computer)")}</a></p>
      </section>
      )}
      {tab === "screen" && <Suspense fallback={<div className="page-loading" aria-busy="true" />}><ControlLive /></Suspense>}
    </div>
  );
}

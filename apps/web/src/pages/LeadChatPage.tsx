import { useEffect, useState } from "react";
import { answerDaily, answerWaiting, safeInboxSummary, type InboxSummaryState, type LeadTask } from "@kesher/shared";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { executorName } from "../dispatch-view";
import { useLeadLive } from "../lead-live";
import { INBOX_SUMMARY_PATH } from "../inbox-delta";
import { farAway, INBOX_FIRST_PATH } from "../inbox-first";
import { keepIfSame } from "../poll";
import { DispatchChat } from "./Dispatcher";
import { LeadLive } from "./LeadLive";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * The lead chat "🧭 שיחת ניהול" (Roee, 1.12): a chat that knows the project's context and sends each request to whoever
 * should do it (the task board, the Gemini research queue, a design task, a code task for the right executor, or Kesher
 * Companion). It is the dispatcher chat (Dispatcher.tsx `DispatchChat`) on its own page, talking to POST /api/lead-chat,
 * so it works the same on the PC, on a 390 px phone and in remote. Pinned at the top of the chat list; also reachable from
 * the Companion page and the hub page's task chat.
 */
export function LeadChatPage() {
  const [s, setS] = useState<InboxSummaryState>();
  const load = () => void api<unknown>(INBOX_SUMMARY_PATH).then((x) => setS((old) => keepIfSame(old, safeInboxSummary(x))), () => undefined);
  // A phone or a page from away: the newest tasks first, then the whole list (inbox-first.ts).
  useEffect(() => {
    if (farAway()) void api<unknown>(INBOX_FIRST_PATH).then((x) => setS(safeInboxSummary(x)), () => undefined).then(load);
    else load();
  }, []);
  const live = useLeadLive();
  const name = (e: string) => executorName(e as Parameters<typeof executorName>[0], getLocale() === "he");
  // Answered from the live data, no model: "סיכום יומי", "מה מחכה?", "איפה עומדת משימה X".
  const local = (text: string) => answerDaily(text, live.tasks as LeadTask[], live.approvals, Date.now(), name) ?? answerWaiting(text, live.panel, live.tasks as LeadTask[], name);
  return (
    <div className="page lead-page">
      <p className="muted small">{L("הצ'אט רץ על המודל הקטן במעבד; חלק מהתשובות נבנות בלי מודל. Claude Code נקרא רק לעבודה גדולה, אחרי אישור הרצה, ונעצר ב-95% מהמכסה השבועית.", "The chat runs on the small CPU model; some answers need no model. Claude Code is called only for big work, after your Run, and stops at 95% of the weekly quota.")}</p>
      <LeadLive />
      <DispatchChat lead local={local} {...(s ? { s } : {})} onChanged={load} />
    </div>
  );
}

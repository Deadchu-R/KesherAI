import { useEffect, useState } from "react";
import type { InboxState } from "@kesher/shared";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { DispatchChat } from "./Dispatcher";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * The lead chat "🧭 שיחת ניהול" (Roee, 1.12): a chat that knows the project's context and sends each request to whoever
 * should do it (the task board, the Gemini research queue, a design task, a code task for the right executor, or Kesher
 * Companion). It is the dispatcher chat (Dispatcher.tsx `DispatchChat`) on its own page, talking to POST /api/lead-chat,
 * so it works the same on the PC, on a 390 px phone and in remote. Pinned at the top of the chat list; also reachable from
 * the Companion page and the hub page's task chat.
 */
export function LeadChatPage() {
  const [s, setS] = useState<InboxState>();
  const load = () => void api<InboxState>("/api/task-inbox").then(setS, () => undefined);
  useEffect(load, []);
  return (
    <div className="page lead-page">
      <p className="muted small">{L("הצ'אט רץ על המודל הקטן במעבד; חלק מהתשובות נבנות בלי מודל. Claude Code נקרא רק לעבודה גדולה, אחרי אישור הרצה, ונעצר ב-95% מהמכסה השבועית.", "The chat runs on the small CPU model; some answers need no model. Claude Code is called only for big work, after your Run, and stops at 95% of the weekly quota.")}</p>
      <DispatchChat lead {...(s ? { s } : {})} onChanged={load} />
    </div>
  );
}

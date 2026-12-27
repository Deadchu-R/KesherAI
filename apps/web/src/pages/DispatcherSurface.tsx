/**
 * The task dispatcher inside the chat (the `dispatcher_status` tool; WORK_LIST category 5, Roee 28.11: every page also
 * works inside the chat). The card shows on/off and the first waiting tasks in the dispatcher's order, each with its
 * one-line reason; the panel has the Tasks page's own on/off bar, the paused-by-a-game strip, the top ten with "why?",
 * and the chat with the dispatcher. Everything acts through the Tasks page's API (`/api/task-inbox/settings`, the
 * dispatcher chat's POST /api/task-inbox/chat with Apply/Cancel), never through a model turn of this chat.
 * Works the same on a 390 px phone (the panel opens full screen) and over remote.
 */
import { useState } from "react";
import { dispatchConfigOf, type InboxState } from "@kesher/shared";
import { api } from "../api";
import { getLocale } from "../i18n";
import { toast } from "../library";
import { orderLine } from "../dispatch-view";
import { L, StateNote, StatusCard, StatusPanel, useLive } from "../StatusSurfaceShell";
import { loadState, rankedWaiting } from "../status-surfaces-view";
import type { SurfaceCardProps, SurfacePanelProps } from "../surfaces";
import { DispatchBar, DispatchChat, PausedStrip, RankBadge, WhyButton } from "./Dispatcher";
import "./dispatcher-surface.css";
import { inboxSummaryPath } from "../inbox-delta";
import { EmptyState } from "../ui/StateViews";

const read = () => api<InboxState>(inboxSummaryPath());

/** The words of the off state. */
const offWords = () => L("המתזמן כבוי: התור לפי הסדר שבו המשימות הגיעו.", "The dispatcher is off: the queue keeps the order tasks came in.");

/** The waiting tasks in the dispatcher's order, each with its place and the one-line reason. */
function Ranked({ s, max, why }: { s: InboxState; max: number; why: boolean }) {
  const rows = rankedWaiting(s.tasks, max);
  if (!rows.length) return <EmptyState icon="box" text={L("אין משימות שמחכות בתור.", "No tasks are waiting in the queue.")} />;
  const he = getLocale() === "he";
  const exploration = dispatchConfigOf(s.settings.dispatch).exploration;
  return (
    <ol className="stack small dispatcher-ranked">
      {rows.map((t) => (
        <li key={t.id} className="row wrap dispatcher-ranked-row">
          <RankBadge t={t} />
          <span className="grow dispatcher-ranked-text">
            <b dir="auto">{t.title}</b>
            {orderLine(t.order, he) && <span className="muted" dir="auto"> · {orderLine(t.order, he)}</span>}
          </span>
          {why && <WhyButton t={t} exploration={exploration} />}
        </li>
      ))}
    </ol>
  );
}

/**
 * The chat's card: on/off and the first three waiting tasks in order.
 *
 * @param props - `item`: the item the tool made.
 */
export function DispatcherCard({ item }: SurfaceCardProps) {
  const { data, error, reload } = useLive(read, 0);
  const on = !!data && dispatchConfigOf(data.settings.dispatch).on;
  const state = loadState(data, error, !!data && !on);
  return (
    <StatusCard item={item} icon="🧭" title={L("מתזמן המשימות", "Task dispatcher")} state={state} error={error} retry={reload} empty={offWords()} stateWord={L("פעיל", "On")} tone="good">
      {data && <Ranked s={data} max={3} why={false} />}
    </StatusCard>
  );
}

/**
 * The side panel (full screen on the phone): the on/off bar, the game strip, the top ten with "why?", and the
 * dispatcher chat (opened from the bar).
 *
 * @param props - `full` / `onFull`: full screen.
 */
export function DispatcherPanel({ full, onFull }: SurfacePanelProps) {
  const { data, error, reload } = useLive(read, 15_000);
  const [chat, setChat] = useState(false);
  const state = loadState(data, error, false);
  const put = (body: Record<string, unknown>) => void api("/api/task-inbox/settings", { method: "PUT", body }).then(reload, (e: Error) => toast(e.message));
  return (
    <StatusPanel icon="🧭" title={L("מתזמן המשימות", "Task dispatcher")} full={full} onFull={onFull} className="dispatcher-panel">
      {state !== "done" || !data ? <StateNote state={state} empty="" error={error} retry={reload} /> : (
        <>
          <DispatchBar s={data} put={put} onChat={() => setChat(true)} />
          <PausedStrip s={data} put={put} />
          {dispatchConfigOf(data.settings.dispatch).on ? <Ranked s={data} max={10} why /> : <p className="small muted" dir="auto">{offWords()}</p>}
          {chat && <DispatchChat s={data} onClose={() => setChat(false)} onChanged={reload} />}
        </>
      )}
    </StatusPanel>
  );
}

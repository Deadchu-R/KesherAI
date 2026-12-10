/**
 * Settings › Task inbox › "Stop what is stuck" inside the chat (the `stuck_stop_status` tool): the same switch, minutes
 * and "also today" row as the Settings page (`StuckStopRow`), live from the task inbox settings. Changes go through
 * `PUT /api/task-inbox/settings` (no model turn), so the card works the same on the phone and in remote.
 */
import { stuckMinutes, type InboxState } from "@kesher/shared";
import { api } from "../api";
import { toast } from "../library";
import { inboxSummaryPath } from "../inbox-delta";
import { L, StatusCard, StatusPanel, StateNote, useLive } from "../StatusSurfaceShell";
import { loadState } from "../status-surfaces-view";
import type { SurfaceCardProps, SurfacePanelProps } from "../surfaces";
import { StuckStopRow } from "./StuckStopRow";

const read = () => api<InboxState>(inboxSummaryPath());

/** The row bound to the live settings: a change is saved and the view reads again. */
function LiveRow({ data, reload }: { data: InboxState; reload: () => void }) {
  const save = (body: { stuckStop: { enabled?: boolean; minutes?: number; today?: boolean } }) =>
    void api<InboxState>("/api/task-inbox/settings", { method: "PUT", body }).then(reload, (e: Error) => toast(e.message));
  return <StuckStopRow value={data.settings.stuckStop} save={save} />;
}

/** The one-line state (shared by the card's head): off, or the minutes. */
function stateWord(data: InboxState): string {
  return data.settings.stuckStop?.enabled === false ? L("כבוי", "Off") : L(`${stuckMinutes(data.settings.stuckStop)} דק׳`, `${stuckMinutes(data.settings.stuckStop)} min`);
}

/**
 * The chat's card: the row itself, so it is changed without leaving the chat.
 *
 * @param props - `item`: the item the tool made.
 */
export function StuckStopCard({ item }: SurfaceCardProps) {
  const { data, error, reload } = useLive(read, 0);
  const state = loadState(data, error, false);
  return (
    <StatusCard item={item} icon="⏲️" title={L("עצירה של מה שתקוע", "Stop what is stuck")} state={state} error={error} retry={reload} empty="" {...(data ? { stateWord: stateWord(data), tone: data.settings.stuckStop?.enabled === false ? "muted" : "good" } : {})}>
      {data && <LiveRow data={data} reload={reload} />}
    </StatusCard>
  );
}

/**
 * The side panel: the same row with a short explanation.
 *
 * @param props - `full` / `onFull`: full screen.
 */
export function StuckStopPanel({ full, onFull }: SurfacePanelProps) {
  const { data, error, reload } = useLive(read, 0);
  const state = loadState(data, error, false);
  return (
    <StatusPanel icon="⏲️" title={L("עצירה של מה שתקוע", "Stop what is stuck")} full={full} onFull={onFull} className="stuck-stop-panel">
      {state !== "done" || !data ? <StateNote state={state} empty="" error={error} retry={reload} /> : (
        <>
          <LiveRow data={data} reload={reload} />
          <p className="small muted" dir="auto">{L("ההתקדמות נמדדת לפי צעד חדש, קובץ ששונה או כלי שרץ. ריצה שמחכה לאישור שלך לא נעצרת. משימה שנעצרה חוזרת לתור פעם אחת ונשארת בלשונית המשימות.", "Progress means a new step, a changed file or a running tool. A run waiting for your approval is never stopped. A stopped task goes back to the queue once and stays visible on the Tasks page.")}</p>
        </>
      )}
    </StatusPanel>
  );
}

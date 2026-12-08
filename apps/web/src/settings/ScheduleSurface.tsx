/**
 * Settings › Task inbox's autonomous work hours inside the chat (the `schedule_status` tool): the card shows the "next
 * change" line, the panel is the shared WeeklyScheduleEditor. Edits save through `/api/task-inbox/settings` (no model
 * turn); the phone and remote work the same as the Settings page.
 */
import { api } from "../api";
import { toast } from "../library";
import { L, StateNote, StatusCard, StatusPanel, useLive } from "../StatusSurfaceShell";
import { loadState } from "../status-surfaces-view";
import { inboxSummaryPath } from "../inbox-delta";
import { ScheduleSummary, WeeklyScheduleEditor } from "../WeeklyScheduleEditor";
import type { InboxState, WeeklySchedule } from "@kesher/shared";
import type { SurfaceCardProps, SurfacePanelProps } from "../surfaces";

const read = () => api<InboxState>(inboxSummaryPath());
const title = () => L("לוז עבודה אוטונומית", "Autonomous work schedule");

/**
 * The chat's card: the next-change line.
 *
 * @param props - `item`: the item the tool made.
 */
export function ScheduleCard({ item }: SurfaceCardProps) {
  const { data, error, reload } = useLive(read, 30_000);
  return (
    <StatusCard item={item} icon="🗓️" title={title()} state={loadState(data, error, false)} error={error} retry={reload} empty="">
      {data && <p className="small status-lines"><ScheduleSummary value={data.settings.autonomousHours} /></p>}
    </StatusCard>
  );
}

/**
 * The side panel: the editor.
 *
 * @param props - `full` / `onFull`: full screen.
 */
export function SchedulePanel({ full, onFull }: SurfacePanelProps) {
  const { data, error, reload } = useLive(read, 0);
  const state = loadState(data, error, false);
  const save = (next: WeeklySchedule) => void api<InboxState>("/api/task-inbox/settings", { method: "PUT", body: { autonomousHours: next } }).then(reload, (e: Error) => toast(e.message));
  return (
    <StatusPanel icon="🗓️" title={title()} full={full} onFull={onFull} className="schedule-panel">
      {state !== "done" || !data ? <StateNote state={state} empty="" error={error} retry={reload} /> : (
        <>
          <p className="small muted">{L("משימות שרצות לבד מתחילות רק בשעות שבלוז, לפי שעון המחשב. משימה שאתה מריץ ידנית תמיד מותרת.", "Tasks that run by themselves start only in the scheduled hours, by the PC's clock. A task you run by hand is always allowed.")}</p>
          <WeeklyScheduleEditor value={data.settings.autonomousHours} masterLabel={L("רק בשעות האלה", "Only in these hours")} onChange={save} />
        </>
      )}
    </StatusPanel>
  );
}

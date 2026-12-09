/**
 * The weekly schedules inside the chat (the `schedule_status` tool): the autonomous work hours, the update hours and the
 * quiet hours. The card shows the "next change" line, the panel is the shared WeeklyScheduleEditor. Edits save through
 * `/api/task-inbox/settings` (autonomous) or `/api/schedules/:use` (no model turn); the phone and remote work the same
 * as the Settings page.
 */
import { api } from "../api";
import { toast } from "../library";
import { L, StateNote, StatusCard, StatusPanel, useLive } from "../StatusSurfaceShell";
import { loadState } from "../status-surfaces-view";
import { inboxSummaryPath } from "../inbox-delta";
import { ScheduleSummary, WeeklyScheduleEditor } from "../WeeklyScheduleEditor";
import { scheduleUseOf, USE_TITLE, USE_WORDS } from "../schedule-view";
import { ScheduleSetting, schedulePath, type ScheduleAnswer } from "./ScheduleSetting";
import { normalizeSchedule, type InboxState, type ScheduleUse, type WeeklySchedule } from "@kesher/shared";
import type { SurfaceCardProps, SurfacePanelProps } from "../surfaces";

const read = () => api<InboxState>(inboxSummaryPath());
const title = (use: ScheduleUse) => L(...USE_TITLE[use]);

/**
 * The chat's card: the next-change line of the schedule the item shows (autonomous, update or quiet hours).
 *
 * @param props - `item`: the item the tool made (its data says which schedule).
 */
export function ScheduleCard({ item }: SurfaceCardProps) {
  const use = scheduleUseOf(item.data);
  const { data, error, reload } = useLive(() => (use === "autonomous" ? read().then((s) => ({ value: s.settings.autonomousHours as unknown })) : api<ScheduleAnswer>(schedulePath(use)).then((a) => ({ value: a.value as unknown }))), 30_000);
  return (
    <StatusCard item={item} icon="🗓️" title={title(use)} state={loadState(data, error, false)} error={error} retry={reload} empty=""
      {...(data ? { stateWord: (normalizeSchedule(data.value)?.enabled ?? false) ? L("פעיל", "On") : L("כבוי", "Off"), tone: (normalizeSchedule(data.value)?.enabled ?? false) ? "good" as const : "muted" as const } : {})}>
      {data && <p className="small status-lines"><ScheduleSummary value={data.value} use={use} /></p>}
    </StatusCard>
  );
}

/**
 * The side panel: the editor of the schedule the item shows.
 *
 * @param props - `item`: says which schedule; `full` / `onFull`: full screen.
 */
export function SchedulePanel({ item, full, onFull }: SurfacePanelProps) {
  const use = scheduleUseOf(item.data);
  return (
    <StatusPanel icon="🗓️" title={title(use)} full={full} onFull={onFull} className="schedule-panel">
      {use === "autonomous" ? <AutonomousEditor /> : <ScheduleSetting use={use} />}
    </StatusPanel>
  );
}

/** The autonomous hours' editor: saved with the task inbox's settings (no model turn). */
function AutonomousEditor() {
  const { data, error, reload } = useLive(read, 0);
  const state = loadState(data, error, false);
  const save = (next: WeeklySchedule) => void api<InboxState>("/api/task-inbox/settings", { method: "PUT", body: { autonomousHours: next } }).then(reload, (e: Error) => toast(e.message));
  if (state !== "done" || !data) return <StateNote state={state} empty="" error={error} retry={reload} />;
  return (
    <>
      <p className="small muted">{L(...USE_WORDS.autonomous.hint)}</p>
      <WeeklyScheduleEditor value={data.settings.autonomousHours} masterLabel={L(...USE_WORDS.autonomous.master)} onChange={save} />
    </>
  );
}

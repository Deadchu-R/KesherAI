/**
 * The update hours and the quiet hours: the shared WeeklyScheduleEditor wired to `/api/schedules/:use` (the PC itself
 * or, from the phone, the same call through remote). Used in Settings › Updates, Settings › Notifications and the
 * chat's schedule surface. Saving is a plain API call, never a chat message.
 */
import { api } from "../api";
import { toast } from "../library";
import { L, StateNote, useLive } from "../StatusSurfaceShell";
import { loadState } from "../status-surfaces-view";
import { USE_WORDS } from "../schedule-view";
import { WeeklyScheduleEditor } from "../WeeklyScheduleEditor";
import type { WeeklySchedule } from "@kesher/shared";

/** The uses this component serves (the autonomous hours save with the task inbox's settings). */
export type SettableUse = "updates" | "quiet" | "unload";

/** What `GET /api/schedules/:use` answers. */
export interface ScheduleAnswer {
  use: SettableUse;
  value: WeeklySchedule;
  /** Update hours: an automatic install may start now. Quiet hours: the phone is quiet now. */
  active: boolean;
}

/** The path of one schedule. */
export const schedulePath = (use: SettableUse) => `/api/schedules/${use}`;

/**
 * The hint line and the editor for one schedule.
 *
 * @param props - `use`: which schedule; `hideHint`: leave the explanation out (the caller shows its own).
 */
export function ScheduleSetting({ use, hideHint }: { use: SettableUse; hideHint?: boolean }) {
  const { data, error, reload } = useLive(() => api<ScheduleAnswer>(schedulePath(use)), 0);
  const state = loadState(data, error, false);
  const w = USE_WORDS[use];
  const save = (next: WeeklySchedule) => void api<ScheduleAnswer>(schedulePath(use), { method: "PUT", body: next }).then(reload, (e: Error) => toast(e.message));
  if (state !== "done" || !data) return <StateNote state={state} empty="" error={error} retry={reload} />;
  return (
    <div className="stack" style={{ minWidth: 0 }}>
      {!hideHint && <p className="small muted" dir="auto" style={{ overflowWrap: "anywhere" }}>{L(...w.hint)}</p>}
      <WeeklyScheduleEditor value={data.value} use={use} masterLabel={L(...w.master)} onChange={save} />
    </div>
  );
}

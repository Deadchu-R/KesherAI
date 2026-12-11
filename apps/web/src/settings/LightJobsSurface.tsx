/**
 * Settings › Model team › light jobs inside the chat (the `light_jobs_status` tool): the same row as the Settings page
 * (`LightJobsRow`), live from `/api/light-jobs`. A change is `PUT /api/light-jobs` (no model turn), so the card works
 * the same on the phone and in remote.
 */
import { api } from "../api";
import { toast } from "../library";
import { L, StatusCard, StatusPanel, StateNote, useLive } from "../StatusSurfaceShell";
import { loadState } from "../status-surfaces-view";
import type { SurfaceCardProps, SurfacePanelProps } from "../surfaces";
import { LightJobsRow, type LightJobs, type LightJobsChange } from "./LightJobsRow";

const read = () => api<LightJobs>("/api/light-jobs");

/** How many of the three jobs are on. */
const onCount = (v: LightJobs) => [v.title, v.tags, v.query].filter(Boolean).length;

/** The row bound to the live setting: a change is saved and the view reads again. */
function LiveRow({ data, reload }: { data: LightJobs; reload: () => void }) {
  const save = (change: LightJobsChange) => void api<LightJobs>("/api/light-jobs", { method: "PUT", body: change }).then(reload, (e: Error) => toast(e.message));
  return <LightJobsRow value={data} save={save} />;
}

/**
 * The chat's card: the row itself, so it is changed without leaving the chat.
 *
 * @param props - `item`: the item the tool made.
 */
export function LightJobsCard({ item }: SurfaceCardProps) {
  const { data, error, reload } = useLive(read, 0);
  const state = loadState(data, error, false);
  return (
    <StatusCard item={item} icon="🪶" title={L("עבודות קלות למודל קטן", "Small-model light jobs")} state={state} error={error} retry={reload} empty="" {...(data ? { stateWord: L(`${onCount(data)} מתוך 3 פועלות`, `${onCount(data)} of 3 on`), tone: onCount(data) ? ("good" as const) : ("muted" as const) } : {})}>
      {data && <LiveRow data={data} reload={reload} />}
    </StatusCard>
  );
}

/**
 * The side panel: the same row with its explanation.
 *
 * @param props - `full` / `onFull`: full screen.
 */
export function LightJobsPanel({ full, onFull }: SurfacePanelProps) {
  const { data, error, reload } = useLive(read, 0);
  const state = loadState(data, error, false);
  return (
    <StatusPanel icon="🪶" title={L("עבודות קלות למודל קטן", "Small-model light jobs")} full={full} onFull={onFull} className="light-jobs-panel">
      {state !== "done" || !data ? <StateNote state={state} empty="" error={error} retry={reload} /> : <LiveRow data={data} reload={reload} />}
    </StatusPanel>
  );
}

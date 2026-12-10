/**
 * Settings › Browser and computer › Autonomy budget inside the chat (the `autonomy_budget_status` tool): the same row as
 * the Settings page (`AutonomyBudgetRow`), live from `/api/control/settings`. A change is `PUT /api/control/settings`
 * (no model turn), so the card works the same on the phone and in remote.
 */
import { api } from "../api";
import { toast } from "../library";
import { L, StatusCard, StatusPanel, StateNote, useLive } from "../StatusSurfaceShell";
import { loadState } from "../status-surfaces-view";
import type { SurfaceCardProps, SurfacePanelProps } from "../surfaces";
import { AutonomyBudgetRow } from "./AutonomyBudgetRow";

interface Budget { stepBudget: number }

const read = () => api<Budget>("/api/control/settings");

/** The row bound to the live setting: a change is saved and the view reads again. */
function LiveRow({ data, reload }: { data: Budget; reload: () => void }) {
  const save = (stepBudget: number) => void api<Budget>("/api/control/settings", { method: "PUT", body: { stepBudget } }).then(reload, (e: Error) => toast(e.message));
  return <AutonomyBudgetRow value={data.stepBudget} save={save} />;
}

/**
 * The chat's card: the row itself, so it is changed without leaving the chat.
 *
 * @param props - `item`: the item the tool made.
 */
export function AutonomyBudgetCard({ item }: SurfaceCardProps) {
  const { data, error, reload } = useLive(read, 0);
  const state = loadState(data, error, false);
  return (
    <StatusCard item={item} icon="🪜" title={L("תקציב צעדים לאוטונומיה", "Autonomy budget")} state={state} error={error} retry={reload} empty="" {...(data ? { stateWord: L(`${data.stepBudget} צעדים`, `${data.stepBudget} steps`), tone: "good" as const } : {})}>
      {data && <LiveRow data={data} reload={reload} />}
    </StatusCard>
  );
}

/**
 * The side panel: the same row with its explanation.
 *
 * @param props - `full` / `onFull`: full screen.
 */
export function AutonomyBudgetPanel({ full, onFull }: SurfacePanelProps) {
  const { data, error, reload } = useLive(read, 0);
  const state = loadState(data, error, false);
  return (
    <StatusPanel icon="🪜" title={L("תקציב צעדים לאוטונומיה", "Autonomy budget")} full={full} onFull={onFull} className="autonomy-budget-panel">
      {state !== "done" || !data ? <StateNote state={state} empty="" error={error} retry={reload} /> : <LiveRow data={data} reload={reload} />}
    </StatusPanel>
  );
}

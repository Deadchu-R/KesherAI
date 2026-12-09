/**
 * An agent task's review inside the chat (the `task_review_status` tool; WORK_LIST 04, every page also works inside
 * the chat). The card shows the changed files and the answer buttons through the same pane as the Tasks page; the panel
 * (full screen on a phone) is the same pane. The buttons call the page's own API: no chat message, no model turn.
 */
import { getLocale } from "../i18n";
import { L, StateNote, StatusCard, StatusPanel, useLive } from "../StatusSurfaceShell";
import { loadState } from "../status-surfaces-view";
import { reviewTaskId } from "../review-view";
import type { SurfaceCardProps, SurfacePanelProps } from "../surfaces";
import { ReviewPane, readReview } from "./ReviewPane";

/**
 * The chat's card: the task, how many files changed, and the pane (the first files open on a tap).
 *
 * @param props - `item`: the item the tool made (its data carries the task id).
 */
export function ReviewCard({ item }: SurfaceCardProps) {
  const id = reviewTaskId(item.data) ?? "";
  const { data, error, reload } = useLive(() => (id ? readReview(id) : Promise.reject(new Error("No task"))), 0);
  const state = loadState(data, error, !!data && data.files.length === 0 && !data.decision);
  const he = getLocale() === "he";
  return (
    <StatusCard item={item} icon="🔍" title={`${L("סקירה", "Review")} ${id}`} state={state} error={error} retry={reload} empty={L("אין שינויים לסקירה.", "No changes to review.")}
      stateWord={data ? `${data.totalFiles} ${he ? "קבצים" : "files"}` : undefined} tone="muted">
      {data && <ReviewPane id={id} compact onChanged={reload} />}
    </StatusCard>
  );
}

/**
 * The side panel (full screen on the phone): the whole pane.
 *
 * @param props - `item`, `full` / `onFull`.
 */
export function ReviewPanel({ item, full, onFull }: SurfacePanelProps) {
  const id = reviewTaskId(item.data);
  return (
    <StatusPanel icon="🔍" title={`${L("סקירה", "Review")} ${id ?? ""}`} full={full} onFull={onFull} className="review-panel">
      {id ? <ReviewPane id={id} compact /> : <StateNote state="error" empty="" error={L("אין משימה לסקירה.", "No task to review.")} retry={() => undefined} />}
    </StatusPanel>
  );
}

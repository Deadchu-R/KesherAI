/**
 * "Sensitive or clean" tasks inside the chat (the `task_sensitivity_status` tool): the same all / sensitive / clean
 * filter as the Tasks page, over the open tasks in WORK_LIST category order, and "Check again" for the labels. The
 * filter is local state and the check is the PC's own route (`POST /api/task-inbox/sensitivity/recheck`), so nothing
 * here sends a chat message or waits for a model turn, and it works the same on the phone and in remote.
 */
import { useState } from "react";
import { byCategoryOrder, filterBySensitivity, sensitivityCounts, type InboxState, type SensitivityFilter } from "@kesher/shared";
import { api } from "../api";
import { toast } from "../library";
import { inboxSummaryPath } from "../inbox-delta";
import { L, StateNote, StatusCard, StatusPanel, useLive } from "../StatusSurfaceShell";
import { loadState } from "../status-surfaces-view";
import { SensitivityChip, SensitivityFilterRow } from "../SensitivityChip";
import type { SurfaceCardProps, SurfacePanelProps } from "../surfaces";

const read = () => api<InboxState>(inboxSummaryPath());
const ENDED = ["done", "partial", "failed", "declined", "skipped"];

/** The filter, the rows of the chosen kind (at most `max`) and the check button, bound to the live list. */
function Body({ data, reload, max }: { data: InboxState; reload: () => void; max: number }) {
  const [f, setF] = useState<SensitivityFilter>("sensitive");
  const open = data.tasks.filter((t) => !ENDED.includes(t.status));
  const rows = byCategoryOrder(filterBySensitivity(open, f));
  const recheck = () => void api<{ changed: number }>("/api/task-inbox/sensitivity/recheck", { method: "POST", body: {} }).then((r) => { toast(L(`נבדק מחדש: ${r.changed} השתנו`, `Checked again: ${r.changed} changed`)); reload(); }, (e: Error) => toast(e.message));
  return (
    <div className="stack">
      <SensitivityFilterRow value={f} counts={sensitivityCounts(open)} onChange={setF} />
      {rows.slice(0, max).map((t) => (
        <div key={t.id} className="row small" style={{ minWidth: 0 }}>
          <a href={`#/task-inbox/${encodeURIComponent(t.id)}`} dir="auto" style={{ overflowWrap: "anywhere" }}>{t.id} · {t.title}</a>
          <SensitivityChip t={t} />
        </div>
      ))}
      {!rows.length && <p className="small muted" dir="auto">{L("אין משימות כאלה.", "No such tasks.")}</p>}
      {rows.length > max && <p className="small muted" dir="auto">{L(`ועוד ${rows.length - max}…`, `and ${rows.length - max} more…`)}</p>}
      <button type="button" className="ghost" onClick={recheck}>{L("בדיקה מחדש", "Check again")}</button>
    </div>
  );
}

/**
 * The chat's card: the filter and the first rows.
 *
 * @param props - `item`: the item the tool made.
 */
export function TaskSensitivityCard({ item }: SurfaceCardProps) {
  const { data, error, reload } = useLive(read, 0);
  const state = loadState(data, error, false);
  const n = data ? sensitivityCounts(data.tasks.filter((t) => !ENDED.includes(t.status))) : undefined;
  return (
    <StatusCard item={item} icon="🔒" title={L("משימות רגישות", "Sensitive tasks")} state={state} error={error} retry={reload} empty="" {...(n ? { stateWord: L(`${n.sensitive} רגישות`, `${n.sensitive} sensitive`), tone: n.sensitive ? "warn" : "good" } : {})}>
      {data && <Body data={data} reload={reload} max={4} />}
    </StatusCard>
  );
}

/**
 * The side panel (full screen on a phone): the same list, longer.
 *
 * @param props - `full` / `onFull`: full screen.
 */
export function TaskSensitivityPanel({ full, onFull }: SurfacePanelProps) {
  const { data, error, reload } = useLive(read, 15_000);
  const state = loadState(data, error, false);
  return (
    <StatusPanel icon="🔒" title={L("משימות רגישות", "Sensitive tasks")} full={full} onFull={onFull} className="task-sensitivity-panel">
      {state !== "done" || !data ? <StateNote state={state} empty="" error={error} retry={reload} /> : (
        <>
          <Body data={data} reload={reload} max={60} />
          <p className="small muted" dir="auto">{L("משימה רגישה (מילות אבטחה, סיכון גבוה, נתיב רגיש או מידע פרטי) הולכת רק ל-Claude או למודל המקומי. משימה שבחרתם לה מבצע ידנית לא זזה לעולם.", "A sensitive task (security words, high risk, a sensitive path or private data) goes only to Claude or the local model. A task you gave an executor by hand is never moved.")}</p>
        </>
      )}
    </StatusPanel>
  );
}

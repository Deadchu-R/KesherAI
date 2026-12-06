/**
 * Settings › Task inbox's "move tasks that wait for Run too long" inside the chat (the `stale_move_status` tool): the
 * hours (0 = off), the backup agent (the first in the code order that starts by itself) and a live preview of the
 * history line the move writes (`staleMoveLine`, the same text the server writes). The panel saves the hours through
 * `/api/task-inbox/settings` (no model turn); the phone can change it too, as on the Settings page.
 */
import { useState } from "react";
import { EXECUTOR_NAMES, FAILOVER_DEFAULTS, staleBackup, staleMoveLine, staleRunHours, type InboxState } from "@kesher/shared";
import { api } from "../api";
import { toast } from "../library";
import { L, StateNote, StatusCard, StatusPanel, useLive } from "../StatusSurfaceShell";
import { loadState } from "../status-surfaces-view";
import type { SurfaceCardProps, SurfacePanelProps } from "../surfaces";

const read = () => api<InboxState>(`/api/task-inbox?tz=${new Date().getTimezoneOffset()}`);

/** The words of the off state. */
const offWords = () => L("כבוי: משימות מחכות ל-Run בלי הגבלה.", "Off: tasks wait for Run with no limit.");

/** The backup agent and the history line for these hours (shared by the card and the panel). */
function Preview({ s, hours }: { s: InboxState; hours: number }) {
  const backup = staleBackup({ ...FAILOVER_DEFAULTS, ...s.settings.failover }.code);
  if (hours <= 0) return <p className="small muted status-lines" dir="auto">{offWords()}</p>;
  if (!backup) return <p className="small muted status-lines" dir="auto">{L("אין בסדר הקוד סוכן שמתחיל לבד, אז שום משימה לא תעבור.", "The code order has no agent that starts by itself, so nothing will move.")}</p>;
  return (
    <div className="stack small status-lines">
      <span dir="auto">{L(`מעבירה אחרי ${hours} שעות בלי Run`, `Moves after ${hours} h without Run`)}</span>
      <span dir="auto">{L("סוכן גיבוי", "Backup agent")}: <b>{EXECUTOR_NAMES[backup]}</b> {L("(הראשון בסדר הקוד שיש לו מכסה)", "(the first in the code order with quota)")}</span>
      <span dir="auto">{L("שורת ההיסטוריה", "History line")}: <bdi dir="ltr" className="mono">{staleMoveLine(hours, backup)}</bdi></span>
    </div>
  );
}

/**
 * The chat's card: the hours, the backup agent and the history line.
 *
 * @param props - `item`: the item the tool made.
 */
export function StaleMoveCard({ item }: SurfaceCardProps) {
  const { data, error, reload } = useLive(read, 0);
  const hours = data ? staleRunHours(data.settings.moveStaleHours) : 0;
  const state = loadState(data, error, !!data && hours <= 0);
  return (
    <StatusCard item={item} icon="⏱️" title={L("משימות שמחכות יותר מדי", "Tasks waiting too long")} state={state} error={error} retry={reload} empty={offWords()}>
      {data && <Preview s={data} hours={hours} />}
    </StatusCard>
  );
}

/**
 * The side panel: the hours field (saved on blur) with the live preview under it.
 *
 * @param props - `full` / `onFull`: full screen.
 */
export function StaleMovePanel({ full, onFull }: SurfacePanelProps) {
  const { data, error, reload } = useLive(read, 0);
  /** The field as typed (before it is saved), so the preview follows each key. */
  const [draft, setDraft] = useState<string | undefined>(undefined);
  const state = loadState(data, error, false);
  const saved = data?.settings.moveStaleHours ?? 12;
  const hours = staleRunHours(draft === undefined ? data?.settings.moveStaleHours : Math.floor(Number(draft) || 0));
  const save = (value: string) => {
    const n = Math.min(168, Math.max(0, Math.floor(Number(value) || 0)));
    setDraft(undefined);
    if (n !== saved) void api<InboxState>("/api/task-inbox/settings", { method: "PUT", body: { moveStaleHours: n } }).then(reload, (e: Error) => toast(e.message));
  };
  return (
    <StatusPanel icon="⏱️" title={L("משימות שמחכות יותר מדי", "Tasks waiting too long")} full={full} onFull={onFull} className="stale-move-panel">
      {state !== "done" || !data ? <StateNote state={state} empty="" error={error} retry={reload} /> : (
        <>
          <label className="row wrap small tinbox-stale-set">
            <span className="grow">{L("להעביר משימות שמחכות ל-Run יותר מדי (שעות, 0 = כבוי)", "Move tasks that wait for Run too long (hours, 0 = off)")}</span>
            <input type="number" inputMode="numeric" min={0} max={168} step={1} style={{ width: "5rem", minHeight: 44 }} defaultValue={saved} key={saved}
              aria-label={L("שעות המתנה ל-Run", "Hours waiting for Run")}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={(e) => save(e.target.value)} />
          </label>
          <Preview s={data} hours={hours} />
          <p className="small muted">{L("משימות עם מידע פרטי או אבטחה נשארות; Antigravity לא מתחיל בלי הלחיצה שלך.", "Private and security tasks stay; Antigravity never starts without your tap.")}</p>
        </>
      )}
    </StatusPanel>
  );
}

/**
 * Settings › Task inbox's "move tasks that wait for Run too long" inside the chat (the `stale_move_status` tool): the
 * hours (0 = off), the backup chain (GhostCLI → another available agent → Claude, reorderable) and a live preview of the
 * history line the move writes (`staleMoveLine`, the same text the server writes). The panel saves the hours and the chain through
 * `/api/task-inbox/settings` (no model turn); the phone can change it too, as on the Settings page.
 */
import { useState } from "react";
import { FAILOVER_DEFAULTS, staleChainOf, staleMoveLine, staleRunHours, type InboxState } from "@kesher/shared";
import { api } from "../api";
import { toast } from "../library";
import { L, StateNote, StatusCard, StatusPanel, useLive } from "../StatusSurfaceShell";
import { loadState } from "../status-surfaces-view";
import { StaleChainList, stepLabel } from "./StaleChain";
import { inboxSummaryPath } from "../inbox-delta";
import type { SurfaceCardProps, SurfacePanelProps } from "../surfaces";

const read = () => api<InboxState>(inboxSummaryPath());

/** The words of the off state. */
const offWords = () => L("כבוי: משימות מחכות ל-Run בלי הגבלה.", "Off: tasks wait for Run with no limit.");

/** The backup chain as saved (or moved from the older single backup). */
const chainOf = (s: InboxState) => staleChainOf(s.settings.staleChain, { ...FAILOVER_DEFAULTS, ...s.settings.failover }.code);

/** The chain (as one line, when `list` is off) and the history line for these hours (shared by the card and the panel). */
function Preview({ s, hours, list }: { s: InboxState; hours: number; list?: boolean }) {
  const chain = chainOf(s);
  if (hours <= 0) return <p className="small muted status-lines" dir="auto">{offWords()}</p>;
  return (
    <div className="stack small status-lines">
      <span dir="auto">{L(`מעבירה אחרי ${hours} שעות בלי Run`, `Moves after ${hours} h without Run`)}</span>
      {!list && <span dir="auto">{L("שרשרת גיבוי", "Backup chain")}: <b>{chain.map(stepLabel).join(" → ")}</b></span>}
      <span dir="auto">{L("שורת ההיסטוריה", "History line")}: <bdi dir="ltr" className="mono">{staleMoveLine(hours, chain[0]!)}</bdi></span>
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
    <StatusCard item={item} icon="⏱️" title={L("משימות שמחכות יותר מדי", "Tasks waiting too long")} state={state} error={error} retry={reload} empty={offWords()} stateWord={L("פעיל", "On")} tone="good">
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
          <StaleChainList chain={chainOf(data)} disabled={hours <= 0} onChange={(next) => void api<InboxState>("/api/task-inbox/settings", { method: "PUT", body: { staleChain: next } }).then(reload, (e: Error) => toast(e.message))} />
          <Preview s={data} hours={hours} list />
          <p className="small muted">{L("משימות עם מידע פרטי או אבטחה הולכות רק ל-Claude; Antigravity לא מתחיל בלי הלחיצה שלך.", "Private and security tasks go only to Claude; Antigravity never starts without your tap.")}</p>
        </>
      )}
    </StatusPanel>
  );
}

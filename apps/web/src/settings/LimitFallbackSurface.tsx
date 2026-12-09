/**
 * Settings › Task inbox's "switch when a limit is hit" inside the chat (the `limit_fallback_status` tool): the card shows
 * the state in a line and who waits for a reset; the panel has the switch and the order (settings/LimitFallback.tsx).
 * Saving goes through `/api/task-inbox/settings`, no model turn.
 */
import { FAILOVER_DEFAULTS, type InboxState } from "@kesher/shared";
import { api } from "../api";
import { toast } from "../library";
import { L, StateNote, StatusCard, StatusPanel, useLive } from "../StatusSurfaceShell";
import { loadState } from "../status-surfaces-view";
import { inboxSummaryPath } from "../inbox-delta";
import { LimitFallbackBody, LimitWaiting } from "./LimitFallback";
import type { SurfaceCardProps, SurfacePanelProps } from "../surfaces";

const read = () => api<InboxState>(inboxSummaryPath());

/**
 * The chat's card: on or off, and the providers waiting for a reset.
 *
 * @param props - `item`: the item the tool made.
 */
export function LimitFallbackCard({ item }: SurfaceCardProps) {
  const { data, error, reload } = useLive(read, 0);
  const on = data ? { ...FAILOVER_DEFAULTS, ...data.settings.failover }.enabled : false;
  const state = loadState(data, error, false);
  return (
    <StatusCard item={item} icon="↪" title={L("מעבר כשמגיעים למגבלה", "Switch when a limit is hit")} state={state} error={error} retry={reload} empty="" stateWord={on ? L("פעיל", "On") : L("כבוי", "Off")} tone={on ? "good" : "muted"}>
      {data && <LimitWaiting limits={data.limits} />}
    </StatusCard>
  );
}

/**
 * The side panel: the switch, the order and the waiting providers.
 *
 * @param props - `full` / `onFull`: full screen.
 */
export function LimitFallbackPanel({ full, onFull }: SurfacePanelProps) {
  const { data, error, reload } = useLive(read, 30_000);
  const state = loadState(data, error, false);
  const put = (body: Record<string, unknown>) => void api<InboxState>("/api/task-inbox/settings", { method: "PUT", body }).then(reload, (e: Error) => toast(e.message));
  return (
    <StatusPanel icon="↪" title={L("מעבר כשמגיעים למגבלה", "Switch when a limit is hit")} full={full} onFull={onFull} className="limit-fallback-panel">
      {state !== "done" || !data ? <StateNote state={state} empty="" error={error} retry={reload} /> : <LimitFallbackBody s={data} put={put} />}
    </StatusPanel>
  );
}

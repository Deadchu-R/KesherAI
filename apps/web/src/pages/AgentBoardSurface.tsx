/**
 * "All agents" inside the chat (the `agent_board_status` tool; WORK_LIST 05 and 07, every page also works inside the
 * chat). The card shows how many agents wait for you and the first rows that do, plus the first collision warning; the
 * panel (full screen on a phone) holds the whole strip. Reads only: opening a task goes to its page, and nothing here
 * sends a chat message or waits for a model turn.
 */
import { AGENT_STATE_WORDS } from "@kesher/shared";
import { getLocale } from "../i18n";
import { L, StateNote, StatusCard, StatusPanel, useLive } from "../StatusSurfaceShell";
import { loadState } from "../status-surfaces-view";
import { agentTone } from "../task-status-tone";
import type { SurfaceCardProps, SurfacePanelProps } from "../surfaces";
import { AgentBoardView, readAgentBoard } from "./AgentBoard";

/**
 * The chat's card: the count of agents waiting for you and the first rows of the strip.
 *
 * @param props - `item`: the item the tool made.
 */
export function AgentBoardCard({ item }: SurfaceCardProps) {
  const { data, error, reload } = useLive(readAgentBoard, 0);
  const state = loadState(data, error, !!data && data.rows.length === 0);
  const waits = data?.counts["needs-you"] ?? 0;
  const he = getLocale() === "he";
  return (
    <StatusCard item={item} icon="🛰" title={L("כל הסוכנים", "All agents")} state={state} error={error} retry={reload} empty={L("אין משימות סוכנים כרגע.", "No agent tasks right now.")}
      stateWord={waits ? L(`${waits} מחכים לך`, `${waits} waiting for you`) : AGENT_STATE_WORDS.working[he ? "he" : "en"]} tone={agentTone(waits ? "needs-you" : "working")}>
      {data && <AgentBoardView board={data} max={3} compact />}
    </StatusCard>
  );
}

/**
 * The side panel (full screen on the phone): the whole strip, refreshed every 15 seconds.
 *
 * @param props - `full` / `onFull`: full screen.
 */
export function AgentBoardPanel({ full, onFull }: SurfacePanelProps) {
  const { data, error, reload } = useLive(readAgentBoard, 15_000);
  const state = loadState(data, error, false);
  return (
    <StatusPanel icon="🛰" title={L("כל הסוכנים", "All agents")} full={full} onFull={onFull} className="agent-board-panel">
      {state !== "done" || !data ? <StateNote state={state} empty="" error={error} retry={reload} /> : <AgentBoardView board={data} max={40} compact />}
    </StatusPanel>
  );
}

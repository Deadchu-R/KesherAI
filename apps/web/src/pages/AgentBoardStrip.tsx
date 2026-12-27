/**
 * The "all agents in one place" strip on the Tasks page (task inbox): shown only while an agent works, waits for you,
 * failed, or two active tasks may change the same files; a calm inbox keeps the page as it was. Refreshes every 15 s
 * (paused while the window is hidden). An error shows the shared retry box, never a blank gap.
 */
import { boardWorthShowing } from "../agent-board-view";
import { L, useLive } from "../StatusSurfaceShell";
import { ErrorRetry } from "../ui/StateViews";
import { AgentBoardView, readAgentBoard } from "./AgentBoard";
import { Card } from "../ui/Look";

/** The strip (no props: it reads the board itself, through the same API on the PC and in remote). */
export function AgentBoardStrip() {
  const { data, error, reload } = useLive(readAgentBoard, 15_000);
  if (!data) return error ? <ErrorRetry what={L("כל הסוכנים לא נטען", "All agents did not load")} why={error} onRetry={reload} /> : null;
  if (!boardWorthShowing(data)) return null;
  return <Card variant="card" className="stack agent-board-card"><AgentBoardView board={data} max={8} /></Card>;
}

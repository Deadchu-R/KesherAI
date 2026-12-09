/**
 * "All agents in one place" (WORK_LIST 05 and 07): the strip on the Tasks page and the body of the chat surface. One
 * status per agent task (working / waiting for you / done / failed / queued) with the reason it waits for you, filter
 * chips with counts, and a warning for every pair of active tasks whose allowed paths overlap. Built from the shared
 * parts (CardHead, ChipRow, StatusRow, WarnBox, EmptyState, ErrorRetry) and the tones of task-status-tone.ts. It only
 * reads (`GET /api/task-inbox/agent-board`) and opens a task page; nothing here needs a model turn. Works on a 390 px
 * phone (rows stack, 44 px targets) and over remote, because it reads through the same API as the Tasks page.
 */
import { useState } from "react";
import { AGENT_STATE_WORDS, overlapLine, type AgentBoard, type AgentRow } from "@kesher/shared";
import { api } from "../api";
import { getLocale } from "../i18n";
import { agentTone } from "../task-status-tone";
import { BOARD_CHIPS, chipCount, DEFAULT_CHIPS, rowsFor } from "../agent-board-view";
import { ChipRow } from "../ui/ChipRow";
import { CardHead, StatusRow, WarnBox } from "../ui/Rows";
import { EmptyState } from "../ui/StateViews";
import "./agent-board.css";

/** The board from the PC (or, in remote, through the relay). */
export const readAgentBoard = () => api<AgentBoard>("/api/task-inbox/agent-board");

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

/** One row: the status word with its colour, the task, why it waits for you, and the collision warning. */
function BoardRow({ r, b, open }: { r: AgentRow; b: AgentBoard; open: (id: string) => void }) {
  const he = getLocale() === "he";
  const warn = overlapLine(r.id, b.overlaps, he);
  const why = r.reasonText?.[he ? "he" : "en"];
  return (
    <StatusRow
      name={<span className="agent-board-name"><b dir="auto">{r.title}</b> <bdi className="muted" dir="ltr">{r.id}</bdi></span>}
      state={AGENT_STATE_WORDS[r.state][he ? "he" : "en"]}
      tone={agentTone(r.state)}
      detail={[why, warn].filter(Boolean).join(" · ") || undefined}
      action={{ label: L("פתח", "Open"), onClick: () => open(r.id), ariaLabel: `${L("פתח משימה", "Open task")} ${r.id}` }}
    />
  );
}

/**
 * The strip: title with the count of agents waiting for you, the collision warnings, chips and rows.
 *
 * @param props - `board` (the read answer), `max` (most rows), `open` (opens a task page), `compact` (no title row).
 */
export function AgentBoardView({ board, max, open, compact }: { board: AgentBoard; max: number; open?: (id: string) => void; compact?: boolean }) {
  const [chips, setChips] = useState<string[]>([...DEFAULT_CHIPS]);
  const he = getLocale() === "he";
  const go = open ?? ((id: string) => { location.hash = `#/task-inbox/${id}`; });
  const waits = board.counts["needs-you"];
  const rows = rowsFor(board, chips, max);
  const pairs = board.overlaps.slice(0, 3);
  return (
    <section className="stack agent-board" aria-label={L("כל הסוכנים", "All agents")}>
      {!compact && <CardHead icon="bell" level={3} title={L("כל הסוכנים", "All agents")} state={waits ? L(`${waits} מחכים לך`, `${waits} waiting for you`) : L("אף אחד לא מחכה לך", "Nobody waits for you")} tone={waits ? "warn" : "good"} />}
      {pairs.map((o) => (
        <WarnBox key={`${o.a}-${o.b}`}>
          <span dir="auto">{he ? "שתי משימות פעילות עלולות לשנות אותם קבצים: " : "Two active tasks may change the same files: "}</span>
          <bdi dir="ltr">{o.a} + {o.b}</bdi>
          <span className="muted small" dir="ltr"> · {o.where[0]}</span>
        </WarnBox>
      ))}
      {board.overlaps.length > pairs.length && <p className="small muted" dir="auto">{he ? `ועוד ${board.overlaps.length - pairs.length} התנגשויות` : `+${board.overlaps.length - pairs.length} more collisions`}</p>}
      <ChipRow
        label={L("סינון לפי מצב", "Filter by status")}
        options={BOARD_CHIPS.map((s) => ({ id: s, label: AGENT_STATE_WORDS[s][he ? "he" : "en"], count: chipCount(board, s) }))}
        selected={chips}
        onToggle={(id) => setChips((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]))}
      />
      {rows.length === 0
        ? <EmptyState icon="box" text={chips.length ? L("אין משימות במצבים שנבחרו.", "No tasks in the chosen statuses.") : L("בחרו מצב אחד לפחות.", "Pick at least one status.")} />
        : <div className="stack agent-board-rows">{rows.map((r) => <BoardRow key={r.id} r={r} b={board} open={go} />)}</div>}
    </section>
  );
}

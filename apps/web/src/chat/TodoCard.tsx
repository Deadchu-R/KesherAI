import { useEffect, useState } from "react";
import { getLocale, he$ } from "../i18n";
import { clock } from "../turn-status";
import { LineIcon } from "../ui/Glyph";
import type { TodoView } from "./todo-view";
import { Card } from "../ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * The chat's live task list (as Claude's task list widget): the agent's steps for the current job, done ones greyed
 * with a check mark, the current one highlighted, the next ones with an empty circle, at the end of the thread above
 * the turn's status line. Its header: "Working 1:42 · 6/8 steps" with a spinner, later "Worked for 5:02 · …". While
 * steps are left it is open; when all are done it folds to the header (a tap opens it again). The same card is the phone's (remote) view: it wraps on a 390 px
 * screen, and the step texts take their own direction (`dir="auto"`), so Hebrew and English steps both read right.
 *
 * @param props.view - The list (todoView).
 * @param props.busy - The agent works now: the header and the step in progress spin.
 * @param props.since - When the running turn began (ISO time), for the header's clock.
 * @param props.ms - How long the ended turn took.
 */
export function TodoCard({ view, busy, since, ms }: { view: TodoView; busy: boolean; since?: string | undefined; ms?: number | undefined }) {
  const [open, setOpen] = useState(!view.finished);
  // Fold once the last step is done; open again when a new list (or a step put back) has work left.
  useEffect(() => {
    setOpen(!view.finished);
  }, [view.finished]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!busy) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [busy]);
  const start = since ? Date.parse(since) : NaN;
  const took = busy ? (Number.isFinite(start) ? now - start : undefined) : ms;
  const count = <bdi dir="ltr">{view.done}/{view.total}</bdi>;
  return (
    <Card as="details" variant="card" className={`todo-card${view.finished ? " finished" : ""}`} open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary className="row todo-head">
        <span className="todo-mark" aria-hidden="true">{busy ? <span className="spinner" /> : view.finished ? <LineIcon name="check" size={16} /> : <LineIcon name="half" size={16} />}</span>
        <strong className="grow">
          {busy ? L("עובד", "Working") : took === undefined ? L("משימות", "Tasks") : L("עבד", "Worked for")}
          {took !== undefined && <> <bdi className="todo-time" dir="ltr">{clock(took)}</bdi></>} · {count} {L("שלבים", "steps")}
        </strong>
      </summary>
      <div className="steps-bar" role="progressbar" aria-label={L("התקדמות", "Progress")} aria-valuemin={0} aria-valuemax={view.total} aria-valuenow={view.done}>
        <span style={{ width: `${(view.done / view.total) * 100}%` }} />
      </div>
      <ol className="todo-list">
        {view.lines.map((l) => (
          <li key={l.id} className={`todo-item ${l.state}`} aria-current={l.state === "in_progress" ? "step" : undefined}>
            <span className="todo-mark" role="img" aria-label={l.state === "done" ? L("בוצע", "Done") : l.state === "in_progress" ? L("בעבודה", "In progress") : L("ממתין", "Waiting")}>
              {l.state === "done" ? <LineIcon name="check" size={15} /> : l.state === "in_progress" && busy ? <span className="spinner" /> : <span className="todo-dot" />}
            </span>
            <span dir="auto">{l.text}</span>
          </li>
        ))}
      </ol>
    </Card>
  );
}

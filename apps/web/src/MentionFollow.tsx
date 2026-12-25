/**
 * The follow card under a chat message that named an agent (the MentionAgentChat board): queued, running, review,
 * done, with a link to the task, and says why when the task waits for the person. The task is found by the message itself (its text without the `@name` is the task's
 * goal), so the card is the same on the computer and on the phone and nothing extra is stored.
 */
import { useEffect, useState } from "react";
import { attentionLine, parseAgentMentions, type InboxMember, type InboxTaskView } from "@kesher/shared";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { FOLLOW_STEPS, followStep, sameGoal } from "./who-waits-view";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * The card; nothing while the message names no agent or no such task exists.
 *
 * @param props - `text`: the user's message.
 */
export function MentionFollow({ text }: { text: string }) {
  const [found, setFound] = useState<{ task: InboxTaskView; member: InboxMember } | null>(null);
  const ended = found ? followStep(found.task.status).step === 3 : false;
  useEffect(() => {
    let on = true;
    let timer: ReturnType<typeof setTimeout>;
    const read = async (tries: number) => {
      try {
        const members = await api<InboxMember[]>("/api/inbox/members");
        const mention = parseAgentMentions(text, members);
        if (!mention) return;
        const goal = mention.task.trim().slice(0, 6000);
        const { tasks } = await api<{ tasks: InboxTaskView[] }>("/api/task-inbox");
        const task = [...tasks].reverse().find((t) => sameGoal(t.goal, goal) && (t.executor === mention.agent || t.runBy === mention.agent));
        const member = members.find((m) => m.id === mention.agent);
        if (on && task && member) setFound({ task, member });
        // Ended (or waiting for review): the agent's own report is only in the whole task, not in the list.
        if (on && task && member && followStep(task.status).step >= 2) {
          const whole = await api<InboxTaskView>(`/api/task-inbox/tasks/${task.id}`);
          if (on) setFound({ task: whole, member });
        }
        // A task just added may not be listed yet: a few tries, then only an existing one is followed.
        if (on && (task ? followStep(task.status).step < 3 : tries < 4)) timer = setTimeout(() => void read(tries + 1), task ? 8000 : 2000);
      } catch {
        // no card; the message itself is there
      }
    };
    void read(0);
    return () => {
      on = false;
      clearTimeout(timer);
    };
  }, [text, ended]);
  if (!found) return null;
  const he = getLocale() === "he";
  const { step, failed } = followStep(found.task.status);
  const waits = attentionLine(found.task, he);
  const words = { queued: L("בתור", "Queued"), running: L("רץ", "Running"), review: L("מחכה לסקירה", "For review"), done: failed ? L("לא הצליח", "Failed") : L("הסתיים", "Done") };
  return (
    <a className="card stack mention-follow" href={`#/task-inbox/${found.task.id}`} data-testid="mention-follow">
      <strong dir="auto">{L(`${found.member.name.he} קיבל משימה`, `${found.member.name.en} got a task`)}</strong>
      <span className="muted small" dir="ltr">{found.task.id}</span>
      {waits && <span className="small" dir="auto" data-testid="mention-follow-waits"><span className="pill warn">{L("מחכה לך", "Waiting for you")}</span> {waits}</span>}
      {step >= 2 && found.task.summary ? <span className="small" dir="auto">{found.task.summary.length > 500 ? `${found.task.summary.slice(0, 500)}…` : found.task.summary}</span> : null}
      <span className="row wrap" role="list" aria-label={he ? "שלבים" : "Steps"}>
        {FOLLOW_STEPS.map((s, i) => <span key={s} role="listitem" aria-current={i === step ? "step" : undefined} className={i === step ? (failed ? "pill bad" : "pill good") : "pill"}>{words[s]}</span>)}
      </span>
      {/* Why it has not started yet (waits for Run, its hours, its quota): the task's own note. */}
      {step === 0 && found.task.note && <span className="muted small" dir="auto">{found.task.note}</span>}
    </a>
  );
}

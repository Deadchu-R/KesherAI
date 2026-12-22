import { ROUGH_MARK, ROUGH_WORK, TASK_CATEGORY_NAMES, type InboxEta, type TaskCategory } from "@kesher/shared";
import { getLocale, he$ } from "../i18n";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** "~12 min" / "~1 h 5 min", in the page's language. */
function minutes(m: number): string {
  if (m < 60) return L(`~${m} דק׳`, `~${m} min`);
  const h = Math.floor(m / 60);
  return L(`~${h} שע׳`, `~${h} h`) + (m % 60 ? L(` ${m % 60} דק׳`, ` ${m % 60} min`) : "");
}

/** A finish time: the clock, with the date when it is not today. */
function finish(at: number): string {
  const d = new Date(at);
  const today = d.toDateString() === new Date().toDateString();
  return d.toLocaleString(getLocale() === "he" ? "he-IL" : "en-GB", { ...(today ? {} : { day: "numeric", month: "numeric" }), hour: "2-digit", minute: "2-digit", hour12: false });
}

/** A task's "time left · done at" text. */
export function etaText(estMinutes: number, etaAt: number): string {
  return L(`נשאר ${minutes(estMinutes)} · סיום ${finish(etaAt)}`, `${minutes(estMinutes)} left · done ${finish(etaAt)}`);
}

/**
 * The time left: for the tasks now listed, per category over every open task, and the rough rows of work not yet split
 * into tasks (shared rough-work.ts).
 *
 * @param eta - The server's estimates.
 * @param ids - The ids of the tasks the list shows now.
 */
export function TimeLeftCard({ eta, ids }: { eta: InboxEta; ids: readonly string[] }) {
  const listed = ids.flatMap((id) => (Object.hasOwn(eta.tasks, id) ? [eta.tasks[id]!] : []));
  const last = listed.reduce((a, b) => (b.etaAt > a.etaAt ? b : a), { estMinutes: 0, etaAt: 0 });
  const name = (c: string) => (Object.hasOwn(TASK_CATEGORY_NAMES, c) ? `${c} ${L(TASK_CATEGORY_NAMES[c as TaskCategory].he, TASK_CATEGORY_NAMES[c as TaskCategory].en)}` : c === "other" ? L("אחר", "other") : c);
  return (
    <details className="card small tinbox-timeleft" open>
      <summary>
        <b>{L("זמן שנותר (הערכה)", "Time left (estimate)")}</b>
        {listed.length > 0 && <span className="muted"> · {L(`ברשימה: ${listed.length} פתוחות`, `listed: ${listed.length} open`)} · {etaText(last.estMinutes, last.etaAt)}</span>}
      </summary>
      {eta.categories.map((c) => (
        <div key={c.category}><bdi>{name(c.category)}</bdi> · {L(`${c.open} פתוחות`, `${c.open} open`)} · {etaText(c.estMinutes, c.etaAt)}</div>
      ))}
      {ROUGH_WORK.map((w) => (
        <div key={w.category + w.name.en}>
          <div>{w.category} · <bdi>{L(w.name.he, w.name.en)}</bdi> · {L(`~${w.hours} שעות סוכן`, `~${w.hours} agent-hours`)} · <span className="tinbox-chip">{L(ROUGH_MARK.he, ROUGH_MARK.en)}</span></div>
          <div className="muted">{L("בסיס: ", "Basis: ")}{L(w.basis.he, w.basis.en)} ({w.date})</div>
        </div>
      ))}
    </details>
  );
}

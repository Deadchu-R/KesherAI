import { getLocale } from "../i18n";
import { Select } from "../ui/Select";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

/** The step counts offered (the saved value is added when it is not one of them). Same limits as the server: 5 to 120. */
export const BUDGET_STEPS = [10, 20, 40, 60, 80, 120];

/** The built-in budget (packages/core config `controlStepBudget`). */
export const BUDGET_DEFAULT = 40;

/**
 * Settings › Browser and computer › Autonomy budget: the most steps one autonomous computer task may take. It is the
 * default of a task and the ceiling of a request, so a run that goes round in circles stops at it and says so. The
 * same row is the chat card and panel; a change is one `PUT /api/control/settings`, so it works from the phone and in
 * remote too.
 *
 * @param p.value - The budget now (steps).
 * @param p.save - Sends a new budget.
 */
export function AutonomyBudgetRow(p: { value: number; save: (steps: number) => void }) {
  return (
    <div className="autonomy-budget" style={{ minWidth: 0 }}>
      <div className="row wrap small">
        <span className="grow" dir="auto">{L("מקסימום צעדים לריצה אוטונומית אחת", "Most steps for one autonomous run")}</span>
        <Select className="ksel-field" aria-label={L("תקציב צעדים", "Step budget")} value={p.value} onChange={(e) => p.save(Number(e.target.value))}>
          {[...new Set([...BUDGET_STEPS, p.value])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n} {L("צעדים", "steps")}{n === BUDGET_DEFAULT ? L(" (ברירת מחדל)", " (default)") : ""}</option>)}
        </Select>
      </div>
      <p className="muted small" dir="auto">{L(
        "זו ברירת המחדל של משימה בשליטה במחשב והתקרה שלה: בקשה לעוד צעדים תוקטן לכאן. משימה שמגיעה לתקרה נעצרת ואומרת שלא סיימה.",
        "This is the default for a computer-control task and its ceiling: a request for more steps is lowered to it. A task that reaches it stops and says it did not finish.",
      )}</p>
    </div>
  );
}

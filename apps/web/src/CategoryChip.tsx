import { categoryLabel, TASK_CATEGORIES, TASK_CATEGORY_NAMES, type InboxTaskSummary, type TaskCategory } from "@kesher/shared";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { toast } from "./library";
import { Select } from "./ui/Select";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * A category (Roee's order of work, task-category.ts) as a small chip that is also the menu to set it by hand (kept; the
 * "Automatic" option goes back to the guess). A native select, so it is the phone's own picker on a 390 px screen.
 *
 * @param p.category - The category now.
 * @param p.manual - Whether the owner picked it (shows a pencil).
 * @param p.onPick - Called with the chosen id, or "" for automatic.
 */
export function CategorySelect({ category, manual, onPick }: { category: TaskCategory; manual?: boolean | undefined; onPick: (value: string) => void }) {
  return (
    <label className="chip small tinbox-cat" title={L("קטגוריה (סדר העבודה של רועי); לשנות ידנית", "Category (Roee's order of work); change by hand")}>
      <span dir="auto">{categoryLabel(category, getLocale() === "he")}{manual ? " ✎" : ""}</span>
      <Select className="ksel-field" value={category} aria-label={L("קטגוריה", "Category")} onChange={(e) => onPick(e.target.value)} style={{ minWidth: 40, maxWidth: "2.5rem", opacity: 0.6 }}>
        <option value="">{L("אוטומטי", "Automatic")}</option>
        {TASK_CATEGORIES.map((k) => <option key={k} value={k}>{categoryLabel(k, getLocale() === "he")}</option>)}
      </Select>
    </label>
  );
}

/**
 * An inbox task's category chip (the task list); saves to the PC, so it works from the phone in remote.
 *
 * @param p.t - The task.
 * @param p.onDone - Called after a change (to load the list again).
 */
export function CategoryChip({ t, onDone }: { t: InboxTaskSummary; onDone?: () => void }) {
  // A category this page does not know (a newer PC through the relay) gets no chip rather than a crash.
  if (!t.category || !Object.hasOwn(TASK_CATEGORY_NAMES, t.category)) return null;
  const set = (v: string): void => {
    api(`/api/task-inbox/tasks/${encodeURIComponent(t.id)}/category`, { method: "PUT", body: { category: v } }).then(
      () => onDone?.(),
      (e: Error) => toast(e.message),
    );
  };
  return <CategorySelect category={t.category} manual={t.categoryManual} onPick={set} />;
}

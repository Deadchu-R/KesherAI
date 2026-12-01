import { TASK_CATEGORIES, TASK_CATEGORY_NAMES, type InboxTaskView, type TaskCategory } from "@kesher/shared";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { toast } from "./library";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * A task's category (Roee's order of work, task-category.ts) as a small chip that is also the menu to set it by hand
 * (kept; the first option goes back to the automatic guess). Calls the PC's API, so it works from the phone in remote;
 * the select is the native picker on a 390 px screen.
 *
 * @param p.t - The task.
 * @param p.onDone - Called after a change (to load the list again).
 */
export function CategoryChip({ t, onDone }: { t: InboxTaskView; onDone?: () => void }) {
  const c: TaskCategory | undefined = t.category;
  if (!c) return null;
  const name = TASK_CATEGORY_NAMES[c];
  const set = (v: string): void => {
    api(`/api/task-inbox/tasks/${encodeURIComponent(t.id)}/category`, { method: "PUT", body: { category: v } }).then(
      () => onDone?.(),
      (e: Error) => toast(e.message),
    );
  };
  return (
    <label className="chip small tinbox-cat" title={L("קטגוריה (סדר העבודה של רועי); לשנות ידנית", "Category (Roee's order of work); change by hand")}>
      <span dir="auto">{c} {L(name.he, name.en)}{t.categoryManual ? " ✎" : ""}</span>
      <select value={c} aria-label={L("קטגוריה", "Category")} onChange={(e) => set(e.target.value)} style={{ maxWidth: "2.2rem", opacity: 0.6 }}>
        <option value="">{L("אוטומטי", "Automatic")}</option>
        {TASK_CATEGORIES.map((k) => <option key={k} value={k}>{k} {getLocale() === "he" ? TASK_CATEGORY_NAMES[k].he : TASK_CATEGORY_NAMES[k].en}</option>)}
      </select>
    </label>
  );
}

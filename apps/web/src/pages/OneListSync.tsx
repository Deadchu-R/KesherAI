/**
 * "One list" (WORK_LIST 0a): the open work list items that have no task on the board yet, with one button that adds the
 * first of them (`/api/task-inbox/one-list/drafts` and `/sync`). Folded until opened. Two taps, because a new task may
 * start to run at once. Part of the task inbox page, so it also shows where that page shows inside the chat.
 */
import { useCallback, useEffect, useState } from "react";
import type { WorkListDraft } from "@kesher/shared";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { EmptyState, ErrorRetry, LoadingRows } from "../ui/StateViews";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The most tasks one tap adds (the server's own cap is 5). */
export const SYNC_BATCH = 5;

/** What `POST /api/task-inbox/one-list/sync` answers. */
interface SyncResult {
  added: { id: string }[];
  failed: { itemId: string; error: string }[];
}

/**
 * The drafts list and its button.
 *
 * @param p - `drafts`: the missing tasks; `busy`: a sync is running; `armed`: the first tap was made; `onAdd`: a tap.
 * @returns The list, or the empty line when nothing is missing.
 */
export function OneListDrafts(p: { drafts: readonly WorkListDraft[]; busy: boolean; armed: boolean; onAdd: () => void }) {
  if (!p.drafts.length) return <EmptyState icon="box" text={L("לכל פריט פתוח ברשימה יש משימה בלוח.", "Every open item of the list has a task on the board.")} />;
  const n = Math.min(SYNC_BATCH, p.drafts.length);
  return (
    <>
      <p className="small muted">{L(`${p.drafts.length} פריטים פתוחים בלי משימה. הראשונים לפי סדר הקטגוריות:`, `${p.drafts.length} open items have no task. The first ones by category order:`)}</p>
      {p.drafts.slice(0, n).map((d) => (
        <div key={d.itemId} className="tinbox-wl-item">
          {/* "0a – אוטונומיה: …" starts with a Latin letter, so "auto" would lay a Hebrew title out left to right. */}
          <div className="grow tinbox-wl-t" dir={/[\u0590-\u05FF]/.test(d.title) ? "rtl" : "auto"}>{d.title}</div>
        </div>
      ))}
      {p.armed && <p className="small" role="status" dir="auto">{L("משימה חדשה עשויה להתחיל לרוץ מיד. לחץ שוב כדי להוסיף.", "A new task may start to run at once. Tap again to add.")}</p>}
      <button type="button" className={p.armed ? "primary" : undefined} disabled={p.busy} onClick={p.onAdd}>
        {p.busy ? L("מוסיף…", "Adding…") : p.armed ? L(`אישור: הוסף ${n}`, `Confirm: add ${n}`) : L(`הוסף ${n} ללוח`, `Add ${n} to the board`)}
      </button>
    </>
  );
}

/**
 * The folded card on the task inbox page.
 *
 * @param p.onAdded - Called after tasks were added (to load the list again).
 */
export function OneListSync({ onAdded }: { onAdded: () => void }) {
  const [open, setOpen] = useState(false);
  const [drafts, setDrafts] = useState<WorkListDraft[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [armed, setArmed] = useState(false);
  const load = useCallback(() => {
    setFailed(false);
    void api<{ drafts: WorkListDraft[] }>("/api/task-inbox/one-list/drafts").then((r) => setDrafts(r.drafts), () => setFailed(true));
  }, []);
  useEffect(() => {
    if (open) load();
    else setArmed(false);
  }, [open, load]);
  const add = () => {
    if (!armed) return setArmed(true);
    setArmed(false);
    setBusy(true);
    void api<SyncResult>("/api/task-inbox/one-list/sync", { method: "POST", body: { limit: SYNC_BATCH } })
      .then((r) => {
        toast(r.failed.length
          ? L(`נוספו ${r.added.length}, נכשלו ${r.failed.length}: ${r.failed[0]!.error}`, `Added ${r.added.length}, ${r.failed.length} failed: ${r.failed[0]!.error}`)
          : L(`נוספו ${r.added.length} משימות`, `Added ${r.added.length} tasks`));
        onAdded();
        load();
      }, (e: Error) => toast(e.message))
      .finally(() => setBusy(false));
  };
  return (
    <section className="card stack tinbox-wl">
      <button type="button" className="link row" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <b className="grow">{L("פריטים ברשימת העבודה בלי משימה", "Work list items without a task")}</b>
        <span aria-hidden>{open ? "▴" : "▾"}</span>
      </button>
      {open && failed && <ErrorRetry what={L("לא הצלחנו לקרוא את רשימת העבודה.", "The work list could not be read.")} onRetry={load} />}
      {open && !failed && !drafts && <LoadingRows what={L("את רשימת העבודה", "the work list")} />}
      {open && !failed && drafts && <OneListDrafts drafts={drafts} busy={busy} armed={armed} onAdd={add} />}
    </section>
  );
}

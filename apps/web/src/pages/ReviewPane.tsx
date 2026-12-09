/**
 * The review pane of an agent task (WORK_LIST 04; like Conductor and Paradev): what the agent changed (files, then one
 * unified diff per file) and the owner's three answers, Approve / Reject / Ask for changes, so the work is seen without
 * opening git. The body of the Tasks page section and of the chat surface (ReviewSurface.tsx). It reads
 * `GET /api/task-inbox/tasks/:id/review` and answers with `POST .../review/<approve|reject|changes>`; nothing here
 * needs a model turn, and over remote it uses the same API through the relay. Approve and Reject ask once more before
 * they act (they merge or close a pull request); Ask for changes needs a note. Rows and diffs wrap or scroll inside
 * their box (390 and 1280 px); on a phone the buttons are full width, 44 px tall.
 */
import { useState } from "react";
import { REVIEW_LIMITS, type ReviewFile, type TaskReview } from "@kesher/shared";
import { api } from "../api";
import { getLocale } from "../i18n";
import { L, useLive } from "../StatusSurfaceShell";
import { decisionLine, diffLineClass, fileStatusWord } from "../review-view";
import { CardHead, WarnBox } from "../ui/Rows";
import { EmptyState, ErrorRetry } from "../ui/StateViews";
import "./review-pane.css";

/** The review of one task, from the PC (or, in remote, through the relay). */
export const readReview = (id: string) => api<TaskReview>(`/api/task-inbox/tasks/${encodeURIComponent(id)}/review`);

/** One file: a button with its path and counts; opened, its diff (scrolls sideways inside the box, never wider than it). */
function FileRow({ f, open, toggle }: { f: ReviewFile; open: boolean; toggle: () => void }) {
  const he = getLocale() === "he";
  return (
    <div className="review-file">
      <button type="button" className="review-file-head" aria-expanded={open} onClick={toggle} disabled={f.binary || !f.patch}>
        <bdi className="review-path" dir="ltr">{f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}</bdi>
        <span className="small muted" dir="auto">{fileStatusWord(f, he)}</span>
        {!f.binary && <span className="small" dir="ltr"><span className="tinbox-plus">+{f.added}</span> <span className="tinbox-minus">−{f.removed}</span></span>}
      </button>
      {open && f.patch && (
        <pre className="review-diff" dir="ltr" tabIndex={0} aria-label={f.path}>
          {f.patch.split("\n").map((l, i) => <div key={i} className={diffLineClass(l)}>{l || " "}</div>)}
        </pre>
      )}
      {open && f.truncated && <p className="small muted" dir="auto">{L("ההצגה קוצרה בגלל הגודל.", "Shown cut short because of its size.")}</p>}
    </div>
  );
}

/**
 * The pane for one task.
 *
 * @param props - `id`: the task; `compact`: no title row (inside a card that has one); `onChanged`: called after an answer.
 */
export function ReviewPane({ id, compact, onChanged }: { id: string; compact?: boolean; onChanged?: () => void }) {
  const { data, error, reload } = useLive(() => readReview(id), 0);
  const [openFile, setOpenFile] = useState<string | null>(null);
  const [ask, setAsk] = useState<"approve" | "reject" | "changes" | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [fault, setFault] = useState("");
  const he = getLocale() === "he";

  if (!data) return error ? <ErrorRetry what={L("הסקירה לא נטענה", "The review did not load")} why={error} onRetry={reload} /> : <p className="muted small" role="status">{L("טוען שינויים…", "Loading changes…")}</p>;

  /** Sends the answer; the server decides (and refuses a stale one), the pane then reads the review again. */
  const send = async (what: "approve" | "reject" | "changes") => {
    setBusy(true);
    setFault("");
    try {
      await api(`/api/task-inbox/tasks/${encodeURIComponent(id)}/review/${what}`, { method: "POST", body: what === "changes" ? { note } : {} });
      setAsk(null);
      setNote("");
      reload();
      onChanged?.();
    } catch (e) {
      setFault((e as Error).message || "error");
    } finally {
      setBusy(false);
    }
  };
  const can = data.actions;
  const confirmText = ask === "approve"
    ? (data.prNumber ? L(`למזג את בקשת המשיכה #${data.prNumber}?`, `Merge pull request #${data.prNumber}?`) : L("לסמן כמאושר? שום דבר לא ימוזג: אין בקשת משיכה פתוחה.", "Mark as approved? Nothing is merged: no pull request is open."))
    : ask === "reject"
      ? L(`לדחות? ${data.prNumber ? `בקשת המשיכה #${data.prNumber} תיסגר. ` : ""}הענף נשמר ${REVIEW_LIMITS.keepDays} ימים.`, `Reject? ${data.prNumber ? `Pull request #${data.prNumber} is closed. ` : ""}The branch is kept ${REVIEW_LIMITS.keepDays} days.`)
      : "";
  return (
    <section className="stack review-pane" aria-label={L("סקירת שינויים", "Review changes")}>
      {!compact && <CardHead icon="box" level={3} title={L("סקירת שינויים", "Review changes")} state={`${data.totalFiles} ${L("קבצים", "files")} · +${data.added} −${data.removed}`} tone="muted" />}
      <p className="small muted review-branch" dir="ltr"><bdi>{data.branch}</bdi> ← <bdi>{data.base}</bdi>{data.source === "stored" ? ` · ${L("הענף לא זמין, מוצג ההפרש ששמרנו", "branch not at hand, showing the saved diff")}` : ""}</p>
      {data.decision && <WarnBox tone={data.decision.decision === "rejected" ? "bad" : "warn"}><span dir="auto">{decisionLine(data.decision, he)}</span></WarnBox>}
      {data.truncated && <WarnBox><span dir="auto">{L("ההפרש גדול: חלק מהקבצים או מהשורות לא מוצגים.", "The diff is large: some files or lines are not shown.")}</span></WarnBox>}
      {data.files.length === 0
        ? <EmptyState icon="box" text={L("אין שינויים להצגה.", "No changes to show.")} />
        : <div className="stack review-files">{data.files.map((f) => <FileRow key={f.path} f={f} open={openFile === f.path} toggle={() => setOpenFile(openFile === f.path ? null : f.path)} />)}</div>}
      {data.totalFiles > data.files.length && <p className="small muted" dir="auto">{L(`ועוד ${data.totalFiles - data.files.length} קבצים`, `+${data.totalFiles - data.files.length} more files`)}</p>}
      {(can.approve || can.reject || can.changes) && !ask && (
        <div className="review-actions">
          {can.approve && <button type="button" className="primary" disabled={busy} onClick={() => setAsk("approve")}>{L("אישור", "Approve")}</button>}
          {can.changes && <button type="button" disabled={busy} onClick={() => setAsk("changes")}>{L("בקשת שינויים", "Ask for changes")}</button>}
          {can.reject && <button type="button" className="danger" disabled={busy} onClick={() => setAsk("reject")}>{L("דחייה", "Reject")}</button>}
        </div>
      )}
      {(ask === "approve" || ask === "reject") && (
        <div className="stack review-confirm" role="group" aria-label={confirmText}>
          <p dir="auto">{confirmText}</p>
          <div className="review-actions">
            <button type="button" className={ask === "approve" ? "primary" : "danger"} disabled={busy} onClick={() => void send(ask)}>{busy ? L("שולח…", "Sending…") : ask === "approve" ? L("כן, לאשר", "Yes, approve") : L("כן, לדחות", "Yes, reject")}</button>
            <button type="button" disabled={busy} onClick={() => setAsk(null)}>{L("ביטול", "Cancel")}</button>
          </div>
        </div>
      )}
      {ask === "changes" && (
        <div className="stack review-confirm">
          <label className="stack"><span className="small muted">{L("מה לשנות", "What to change")}</span>
            <textarea rows={3} value={note} maxLength={REVIEW_LIMITS.noteChars} onChange={(e) => setNote(e.target.value)} dir="auto" /></label>
          <div className="review-actions">
            <button type="button" className="primary" disabled={busy || !note.trim()} onClick={() => void send("changes")}>{busy ? L("שולח…", "Sending…") : L("שליחה לסוכן", "Send to the agent")}</button>
            <button type="button" disabled={busy} onClick={() => setAsk(null)}>{L("ביטול", "Cancel")}</button>
          </div>
        </div>
      )}
      {fault && <WarnBox tone="bad"><span dir="auto">{fault}</span></WarnBox>}
    </section>
  );
}

import { useState } from "react";
import { CleanProgress } from "../CleanProgress";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { cleanupHead, cleanupReason, type WorktreeCleanupView } from "./worktree-cleanup-view";
import { Button } from "../ui/Button";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The automatic cleanup paused itself after drive errors (InboxState.cleanupPaused). */
export function CleanupPausedNote() {
  return <p className="small tinbox-err" role="alert">{L("הניקוי האוטומטי בהשהיה אחרי תקלה בכונן, ויחזור לבד. כדאי לבדוק את הכונן.", "Automatic cleanup paused after a drive error; it resumes by itself. Check the drive.")}</p>;
}

/**
 * Cleanup on request, with no chat and no model: "Check now" lists what would go; "Remove" appears only after it.
 * The rules are the automatic cleanup's (never unmerged work, never a running task).
 */
export function WorktreeCleanupButtons() {
  const [view, setView] = useState<WorktreeCleanupView | null>(null);
  const [busy, setBusy] = useState(false);
  const run = (remove: boolean) => {
    setBusy(true);
    void api<WorktreeCleanupView>("/api/task-inbox/worktree-cleanup", { method: "POST", body: { remove } })
      .then(setView, (e: Error) => toast(e.message))
      .finally(() => setBusy(false));
  };
  const he = getLocale() === "he";
  return (
    <div className="stack small">
      <div className="row wrap">
        <Button className="ghost small" disabled={busy} onClick={() => run(false)}>{busy ? L("בודק…", "Working…") : L("בדוק מה אפשר לנקות", "Check what can be cleaned")}</Button>
        {view?.dryRun && view.removed.length > 0 && <Button className="danger-btn small" disabled={busy} onClick={() => run(true)}>{L("הסר", "Remove")} ({view.removed.length})</Button>}
      </div>
      <CleanProgress kinds={["worktrees"]} busy={busy} />
      {view && <p className="muted" dir="auto">{cleanupHead(view, he)}</p>}
      {view && view.removed.length > 0 && (
        <ul className="muted">
          {view.removed.slice(0, 30).map((i) => <li key={i.name}><bdi dir="ltr">{i.branch ?? i.name}</bdi> · {cleanupReason(i.reason, he)}</li>)}
          {view.removed.length > 30 && <li>+{view.removed.length - 30}</li>}
        </ul>
      )}
    </div>
  );
}

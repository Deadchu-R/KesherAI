import { useState } from "react";
import type { InboxTaskSummary } from "@kesher/shared";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** Between runs: the only times the paths may change (the server checks the same). */
const EDITABLE = new Set(["waiting", "queued", "failed", "partial", "deferred-quota", "held"]);

/**
 * The files a task may change, on its page: the list, and for a code task between runs an editor (one path per line).
 * The server keeps the paths inside the ones Settings allows.
 *
 * @param props - The task.
 */
export function TaskPaths({ t }: { t: Pick<InboxTaskSummary, "id" | "status" | "kind" | "allowedPaths"> }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ was: string; now: string[] } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const has = t.allowedPaths?.join("\n") ?? "";
  // The page's copy of the task is read again a little after a save: until then, show what the server answered.
  const paths = saved && saved.was === has ? saved.now : (t.allowedPaths ?? []);
  if (!paths.length) return null;
  const editable = EDITABLE.has(t.status) && t.kind !== "research" && t.kind !== "design";
  const save = async () => {
    setBusy(true);
    try {
      const r = await api<{ allowedPaths: string[] }>(`/api/task-inbox/tasks/${encodeURIComponent(t.id)}/paths`, { method: "PUT", body: { paths: (draft ?? "").split("\n") } });
      setSaved({ was: has, now: r.allowedPaths });
      setDraft(null);
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  return (
    <div style={{ minWidth: 0 }}>
      <b className="small">{L("נתיבים מותרים", "Allowed paths")}</b>
      {draft === null ? (
        <div className="row wrap">
          {paths.map((p) => <code key={p} dir="ltr">{p}</code>)}
          {editable && <button type="button" className="ghost small" style={{ minHeight: 44 }} onClick={() => setDraft(paths.join("\n"))}>{L("עריכה", "Edit")}</button>}
        </div>
      ) : (
        <div className="stack">
          <textarea dir="ltr" rows={Math.min(8, paths.length + 2)} style={{ width: "100%", boxSizing: "border-box" }} aria-label={L("נתיב אחד בכל שורה", "One path per line")} value={draft} onChange={(e) => setDraft(e.target.value)} />
          <span className="muted small" dir="auto">{L("נתיב אחד בכל שורה, בתוך הנתיבים שההגדרות מאפשרות.", "One path per line, inside the paths Settings allows.")}</span>
          <div className="row wrap">
            <button type="button" className="primary" style={{ minHeight: 44 }} disabled={busy} onClick={() => void save()}>{L("שמירה", "Save")}</button>
            <button type="button" className="ghost" style={{ minHeight: 44 }} disabled={busy} onClick={() => { setDraft(null); setError(""); }}>{L("ביטול", "Cancel")}</button>
          </div>
        </div>
      )}
      {error && <p className="error small" dir="auto">{error}</p>}
    </div>
  );
}

import { useEffect, useState } from "react";
import { api } from "./api";
import { getLocale } from "./i18n";
import { Button } from "./ui/Button";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

interface Limit { own?: number; published?: number; known?: number; cut?: boolean; unsupported?: boolean }

/** One cloud connection's longest answer: empty is automatic; a tap fills in the recommendation. */
export function AnswerLimit({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState<Limit>();
  const [value, setValue] = useState("");
  const [note, setNote] = useState("");
  const path = `/api/providers/${encodeURIComponent(id)}/limit`;

  useEffect(() => {
    if (!open) return;
    api<Limit>(path).then((l) => {
      setLimit(l);
      setValue(l.own ? String(l.own) : "");
    }).catch((e: Error) => setNote(e.message));
  }, [open, path]);

  async function save() {
    setNote("");
    try {
      const l = await api<Limit>(path, { method: "PUT", body: { maxTokens: value.trim() ? Number(value) : null } });
      setValue(l.own ? String(l.own) : "");
      setNote(l.cut ? L(`הוקטן ל-${l.own}, המקסימום שהשירות מפרסם.`, `Cut to ${l.own}, the most the service states.`) : L("נשמר.", "Saved."));
    } catch (e) {
      setNote((e as Error).message);
    }
  }

  return (
    <details className="small" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>{L("אורך תשובה מרבי", "Longest answer")}</summary>
      {limit?.unsupported && <p className="muted">{L("לחיבור הזה אין הגדרה כזו.", "This connection has no such setting.")}</p>}
      {limit && !limit.unsupported && (
        <>
          <label>
            {L("טוקנים (ריק = אוטומטי, לפי כל מודל)", "Tokens (empty = automatic, per model)")}
            <input type="number" inputMode="numeric" min={1} dir="ltr" value={value} onChange={(e) => setValue(e.target.value)} />
          </label>
          <div className="row">
            <Button size="small" onClick={() => void save()}>{L("שמירה", "Save")}</Button>
            {limit.known && <Button size="small" onClick={() => setValue(String(limit.known))}>{L("מומלץ", "Recommended")}: {limit.known}</Button>}
          </div>
          {limit.known && (
            <p className="muted">
              {limit.published ? L("המקסימום שהשירות מפרסם", "The most the service states") : L("המקסימום הידוע למודלים כאלה", "The known maximum for these models")}
              {L(": משאיר מקום גם לחשיבה וגם לתשובה.", ": leaves room for both thinking and the answer.")}
            </p>
          )}
        </>
      )}
      {note && <p role="status">{note}</p>}
    </details>
  );
}

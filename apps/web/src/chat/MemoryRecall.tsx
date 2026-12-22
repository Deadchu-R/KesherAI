import { useEffect, useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

type MemoryView = {
  topics: Array<{ id: string; title: string; facts: Array<{ id: string; text: string }> }>;
};

/**
 * Shows the stored facts supplied to this answer and lets the user correct them.
 *
 * @param props.factIds - IDs captured when the turn prompt was built.
 */
export function MemoryRecall({ factIds }: { factIds: string[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="memory-chips">
      <details className="memory-chip memory-recall" onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary><span aria-hidden>🧠 </span>{L("זיכרון שנכלל בהקשר", "Memory included in context")}</summary>
        {open && <RecalledFacts factIds={factIds} />}
      </details>
    </div>
  );
}

function RecalledFacts({ factIds }: { factIds: string[] }) {
  const [memory, setMemory] = useState<MemoryView>();
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<{ id: string; text: string }>();
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let active = true;
    void api<MemoryView>("/api/memory").then(
      (data) => { if (active) setMemory(data); },
      () => { if (active) setError(L("טעינת הזיכרון נכשלה", "Could not load memory")); },
    );
    return () => { active = false; };
  }, []);

  const recalled = new Set(factIds);
  const facts = memory?.topics.flatMap((topic) => topic.facts.flatMap((fact, index) =>
    recalled.has(fact.id) ? [{ fact, topic, index }] : []));

  return (
    <>
      {error && <p role="alert">{error}</p>}
      {!facts && !error && <p role="status">{L("טוען זיכרון…", "Loading memory…")}</p>}
      {facts && (
        <>
          {facts.length < factIds.length && <p className="muted">{L("חלק מהפריטים כבר אינם בזיכרון", "Some recalled facts are no longer in memory")}</p>}
          {facts.length > 0 && <p className="muted">{L("הנוסח העדכני בזיכרון. עריכות יחולו על תשובות עתידיות.", "Current wording in memory. Edits apply to future replies.")}</p>}
          {facts.length > 0 && (
            <ul>
              {facts.map(({ fact, topic, index }) => (
                <li key={fact.id}>
                  <strong dir="auto">{topic.title}</strong>
                  {editing?.id === fact.id ? (
                    <form onSubmit={(e) => {
                      e.preventDefault();
                      if (saving || !editing.text.trim()) return;
                      setSaving(true);
                      setError("");
                      void api<MemoryView>(`/api/memory/topics/${encodeURIComponent(topic.id)}/facts/${index}`, {
                        method: "PUT", body: { text: editing.text, expected: fact },
                      }).then((data) => {
                        setMemory(data);
                        setEditing(undefined);
                      }, () => {
                        setError(L("השמירה נכשלה. אפשר לסגור ולפתוח שוב כדי לטעון את הזיכרון העדכני.", "Could not save. Close and reopen to load the current memory."));
                      }).finally(() => setSaving(false));
                    }}>
                      <input dir="auto" aria-label={L("פריט זיכרון", "Memory fact")} value={editing.text} maxLength={300} disabled={saving}
                        onChange={(e) => setEditing({ id: fact.id, text: e.target.value })} />
                      <button type="submit" className="chip-text" disabled={saving || !editing.text.trim()}>{L("שמירה", "Save")}</button>
                      <button type="button" className="chip-text" disabled={saving} onClick={() => setEditing(undefined)}>{L("ביטול", "Cancel")}</button>
                    </form>
                  ) : (
                    <div>
                      <span dir="auto">{fact.text}</span>{" "}
                      <button type="button" className="chip-text" disabled={saving} onClick={() => setEditing({ id: fact.id, text: fact.text })}>{L("עריכה", "Edit")}</button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <a className="chip-text" href="#/memory">{L("ניהול זיכרון", "Manage memory")}</a>
    </>
  );
}

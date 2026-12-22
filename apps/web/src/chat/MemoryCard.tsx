import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { EmptyState, ErrorRetry, LoadingRows } from "../ui/StateViews";
import { askText } from "../ui/askText";
import { findFact, type MemoryTopicView } from "./chat-inline";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

type Row = { key: string; note: string; topic?: string; text: string; at: { topicId: string; index: number } | null; done: "" | "undone" | "edited" };

/**
 * The memory card in the chat (max 560 px): what KesherAI just learned, each fact with a 1-tap Undo and Edit. It has
 * the four states: loading (skeleton rows), empty (nothing left to show), error (with Retry) and done (the rows).
 * Facts are found again by their text, so it works after a reload and on the phone. Buttons are 44 px; the text uses
 * `dir="auto"` and logical CSS so Hebrew reads right to left.
 *
 * @param props.items - The facts the `remember` calls kept (note, and the topic when it was named).
 */
export function MemoryCard({ items }: { items: Array<{ key: string; note: string; topic?: string }> }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState("");
  // `items` is a new array on every render of the caller; reload only when its content changes.
  const sig = JSON.stringify(items);
  const load = useCallback(async () => {
    setFailed(false);
    try {
      const d = await api<{ topics: MemoryTopicView[] }>("/api/memory");
      const list = JSON.parse(sig) as Array<{ key: string; note: string; topic?: string }>;
      setRows(list.map((i) => ({ ...i, text: i.note, at: findFact(d.topics, i.note, i.topic), done: "" })));
    } catch {
      setFailed(true);
    }
  }, [sig]);
  useEffect(() => { void load(); }, [load]);

  const put = async (r: Row, text: string, done: Row["done"]) => {
    if (!r.at) return;
    setBusy(r.key);
    try {
      await api(`/api/memory/topics/${encodeURIComponent(r.at.topicId)}/facts/${r.at.index}`, { method: "PUT", body: { text } });
      setRows((all) => (all ?? []).map((x) => (x.key === r.key ? { ...x, text: text || x.text, done } : x)));
    } catch (e) {
      toast((e as Error).message);
    }
    setBusy("");
  };
  const edit = async (r: Row) => {
    const next = await askText(L("עריכת העובדה בזיכרון:", "Edit the fact in memory:"), r.text);
    if (next?.trim() && next.trim() !== r.text) await put(r, next.trim(), "edited");
  };

  const shown = rows?.filter((r) => r.at || r.done) ?? [];
  return (
    <section className="memory-card" aria-label={L("מה נשמר בזיכרון", "What was saved to memory")}>
      <header className="memory-card-head"><span aria-hidden>🧠</span> <strong>{L("נשמר בזיכרון", "Saved to memory")}</strong> <a className="chip-text" href="#/memory">{L("ניהול", "Manage")}</a></header>
      {failed && <ErrorRetry what={L("לא הצלחנו לקרוא את הזיכרון.", "Could not read the memory.")} onRetry={() => void load()} />}
      {!failed && !rows && <LoadingRows what={L("את הזיכרון", "the memory")} rows={1} />}
      {!failed && rows && shown.length === 0 && <EmptyState icon="layers" text={L("אין כאן עובדות פעילות (נמחקו או נערכו בדף הזיכרון).", "No active facts here (they were removed or edited on the Memory page).")} />}
      {!failed && shown.length > 0 && (
        <ul className="memory-card-list" role="status">
          {shown.map((r) => (
            <li key={r.key} className={`memory-card-row${r.done === "undone" ? " undone" : ""}`}>
              <span className="grow memory-chip-text" dir="auto">
                {r.done === "undone" ? <strong>{L("הוסר מהזיכרון", "Removed from memory")}</strong> : r.text}
                {r.done === "edited" && <span className="muted"> · {L("נערך", "Edited")}</span>}
              </span>
              {r.done !== "undone" && (
                <>
                  <button type="button" className="chip-text" disabled={busy === r.key} onClick={() => void edit(r)}>✎ {L("עריכה", "Edit")}</button>
                  <button type="button" className="chip-text" disabled={busy === r.key} onClick={() => void put(r, "", "undone")}>↶ {L("ביטול", "Undo")}</button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

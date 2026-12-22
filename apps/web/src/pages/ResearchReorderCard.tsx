/**
 * A compact in-chat card (max 560 px) to reorder the top research items (board ResearchMoveMode). The order lives
 * only on this screen: nothing is sent to the chat and nothing is saved to the server. Four states: loading, empty,
 * error (with retry) and done (the list, with a "Done" line once the order was confirmed).
 */
import { useEffect, useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { safeResearchPrompts, type PromptItem } from "../research-safe";
import { shownResearchTitle } from "../research-title";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
const TOP = 5;

/**
 * Moves one item by one place; out-of-range moves return the list as it was.
 *
 * @param items - The list.
 * @param from - The index to move.
 * @param by - -1 for up, 1 for down.
 * @returns A new list.
 */
export function moveItem<T>(items: readonly T[], from: number, by: -1 | 1): T[] {
  const to = from + by;
  const out = [...items];
  if (from < 0 || from >= out.length || to < 0 || to >= out.length) return out;
  const [x] = out.splice(from, 1);
  out.splice(to, 0, x as T);
  return out;
}

/** The reorder card. */
export function ResearchReorderCard() {
  const [state, setState] = useState<"loading" | "error" | "ready">("loading");
  const [items, setItems] = useState<PromptItem[]>([]);
  const [done, setDone] = useState(false);
  const load = () => {
    setState("loading");
    setDone(false);
    void api<unknown>("/api/gemini-reader/prompts").then(
      (r) => { setItems(safeResearchPrompts(r).prompts.filter((p) => p.kind === "research").slice(0, TOP)); setState("ready"); },
      () => setState("error"),
    );
  };
  useEffect(load, []);
  const move = (i: number, by: -1 | 1) => { setDone(false); setItems((xs) => moveItem(xs, i, by)); };
  return (
    <section className="card research-reorder" aria-label={L("סידור מחקרים", "Reorder research")} aria-busy={state === "loading"}>
      <strong className="small">{L("סדר את המחקרים המובילים", "Reorder top research")}</strong>
      {state === "loading" && <p className="small muted" role="status"><span className="spinner" aria-hidden /> {L("טוען…", "Loading…")}</p>}
      {state === "error" && (
        <p className="small error" role="alert">⚠ {L("לא הצלחתי לטעון.", "Could not load.")}{" "}
          <button type="button" className="chip-text" onClick={load}>{L("נסה שוב", "Retry")}</button></p>
      )}
      {state === "ready" && items.length === 0 && <p className="small muted">{L("אין מחקרים לסידור.", "No research to reorder.")}</p>}
      {state === "ready" && items.length > 0 && (
        <>
          <ol className="research-reorder-list">
            {items.map((p, i) => (
              <li key={p.id} className="row research-reorder-item">
                <span className="grow small" dir="auto"><bdi>{shownResearchTitle(p.title)}</bdi></span>
                <button type="button" disabled={i === 0} aria-label={L("הזז למעלה", "Move up")} onClick={() => move(i, -1)}>▲</button>
                <button type="button" disabled={i === items.length - 1} aria-label={L("הזז למטה", "Move down")} onClick={() => move(i, 1)}>▼</button>
              </li>
            ))}
          </ol>
          <div className="row wrap research-reorder-foot">
            <button type="button" onClick={() => setDone(true)}>{L("סיום", "Done")}</button>
            {done && <span className="small muted" role="status">✓ {L("הסדר נשמר במסך הזה.", "Order kept on this screen.")}</span>}
          </div>
        </>
      )}
    </section>
  );
}

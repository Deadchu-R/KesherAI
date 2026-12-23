/**
 * The compact in-chat research card (board ResearchMoveMode, `#in-chat`, up to 560 px): the top waiting research items
 * with up / down buttons to reorder them. The order is kept here only (no chat message is sent, no request is made).
 * Four states: loading, empty, error (with Retry) and done (the order is set, with "Edit").
 */
import { useState } from "react";
import { getLocale, he$ } from "../i18n";
import { shownResearchTitle } from "../research-title";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The fields of a research item the card shows. */
export interface ReorderItem { id: number; title: string }

/** How many of the top items the card shows. */
export const REORDER_TOP = 5;

/**
 * Moves one item by `delta` places in a copy of the list (out-of-range moves return the same order).
 *
 * @param ids - The current order.
 * @param index - The item to move.
 * @param delta - -1 for up, 1 for down.
 */
export function moveInOrder(ids: number[], index: number, delta: number): number[] {
  const to = index + delta;
  if (index < 0 || index >= ids.length || to < 0 || to >= ids.length) return ids;
  const next = ids.slice();
  const [x] = next.splice(index, 1);
  next.splice(to, 0, x as number);
  return next;
}

/**
 * The card. `items === undefined` means loading; `failed` shows the error state.
 *
 * @param props - The waiting items, the failed flag and the retry action.
 */
export function ResearchReorderCard({ items, failed, onRetry }: { items: ReorderItem[] | undefined; failed?: boolean; onRetry?: () => void }) {
  const [order, setOrder] = useState<number[]>([]);
  const [done, setDone] = useState(false);
  const top = (items ?? []).slice(0, REORDER_TOP);
  const byId = new Map(top.map((i) => [i.id, i]));
  const ids = [...order.filter((id) => byId.has(id)), ...top.map((i) => i.id).filter((id) => !order.includes(id))];
  const title = <h3 className="research-reorder-title">{L("סדר המחקרים הראשונים", "Top research order")}</h3>;
  let body;
  if (failed) {
    body = (
      <p className="small error" role="alert" dir="auto">
        ⚠ {L("לא הצלחתי לטעון את המחקרים.", "Could not load the research items.")}{" "}
        {onRetry && <button type="button" className="chip-text" onClick={onRetry}>{L("נסה שוב", "Retry")}</button>}
      </p>
    );
  } else if (!items) {
    body = <p className="small muted" role="status" aria-busy="true"><span className="spinner" aria-hidden /> {L("טוען…", "Loading…")}</p>;
  } else if (!top.length) {
    body = <p className="small muted" dir="auto">{L("אין מחקרים ממתינים לסידור.", "No waiting research to reorder.")}</p>;
  } else if (done) {
    body = (
      <>
        <p className="small" role="status" dir="auto">✓ {L("הסדר נקבע", "Order set")}: {ids.map((id) => `#${id}`).join(" › ")}</p>
        <button type="button" onClick={() => setDone(false)}>{L("עריכה", "Edit")}</button>
      </>
    );
  } else {
    body = (
      <>
        <ol className="research-reorder-list">
          {ids.map((id, i) => (
            <li key={id} className="row research-reorder-item">
              <span className="grow research-reorder-name" dir="auto"><bdi dir="ltr">#{id}</bdi> <bdi>{shownResearchTitle(byId.get(id)?.title ?? "")}</bdi></span>
              <button type="button" disabled={i === 0} aria-label={L("הזז למעלה", "Move up")} onClick={() => setOrder(moveInOrder(ids, i, -1))}>▲</button>
              <button type="button" disabled={i === ids.length - 1} aria-label={L("הזז למטה", "Move down")} onClick={() => setOrder(moveInOrder(ids, i, 1))}>▼</button>
            </li>
          ))}
        </ol>
        <button type="button" className="primary" onClick={() => { setOrder(ids); setDone(true); }}>{L("סיום", "Done")}</button>
      </>
    );
  }
  return <section id="in-chat" className="card research-reorder-card" aria-label={L("סידור מחקרים", "Reorder research")}>{title}{body}</section>;
}

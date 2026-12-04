/**
 * One research card's own "Copy as batch" button (ResearchTab.tsx): copies that card's batch with the page's own
 * copyBatch — the same function the batch bar at the top uses, no second copy of it — and shows a short "Copied" on
 * itself. It is not rendered at all when there is nothing to batch (fewer than two prompts: the plain Copy button
 * already covers a single one), so no dead control sits in the card. Its own CSS class keeps it inside the card on a
 * 390 px phone without text escaping the button.
 */

import { useEffect, useRef, useState } from "react";
import { getLocale } from "../i18n";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

/** How long the button keeps showing "Copied" after a successful copy (ms). */
const CONFIRM_MS = 1800;

/**
 * A research card's "Copy as batch (N)" button, or nothing when the card has no batch to copy.
 *
 * @param ids - The prompts this button sends as one batch, in order (this card's pick; see research-batch-pick.ts).
 * @param onCopy - Copies the batch (the page's copyBatch); resolves whether it was copied.
 * @param onCopied - Called after a successful copy (the page clears its ticks and refreshes the list).
 */
export function CopyBatchButton({ ids, onCopy, onCopied }: { ids: readonly number[]; onCopy: (ids: number[]) => Promise<boolean>; onCopied?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  // One prompt or none is no batch: the card's own "Copy" already copies it, so the button stays out of the way.
  if (ids.length < 2) return null;
  const run = async () => {
    if (busy) return;
    setBusy(true);
    const ok = await onCopy([...ids]);
    setBusy(false);
    if (!ok) return;
    setDone(true);
    onCopied?.();
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setDone(false), CONFIRM_MS);
  };
  return (
    <button
      type="button"
      className="research-card-batch"
      disabled={busy}
      onClick={() => void run()}
      title={ids.map((i) => `KesherAI#${i}`).join(" ")}
    >
      {done ? `✓ ${L("הועתק", "Copied")}` : `📦 ${L(`העתק כאצווה (${ids.length})`, `Copy as batch (${ids.length})`)}`}
    </button>
  );
}

/**
 * "Move to deep / regular research" on a research card (board ResearchMoveMode): the button with its moving, error and
 * disabled-with-a-reason states, and the tab-level "Moved … · Undo" line that stays 8 seconds (the card itself leaves
 * the tab once it moved, so the line lives above the list). On a phone the button sits under a 44 px "More" (the
 * board's overflow variant). Used in Tasks › Research / Deep Research and in the chat
 * panel of the research reader (same ResearchTab).
 */
import { useEffect, useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { canMoveDeep, makeMoveRecord, MOVE_UNDO_MS, type MoveRecord, moveDeepBlocked, moveDeepLabel, moveDeepRequest, movedText, undoMoveRequests } from "../research-deep-toggle";
import { shownResearchTitle } from "../research-title";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The last move, shared by every open research tab so the Undo line shows on the tab the card left. */
let lastMove: MoveRecord | undefined;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((l) => l());

/**
 * Moves a group of waiting research prompts to the other mode at once, and sets the one Undo line for all of them.
 * Local only: no chat message is sent.
 *
 * @param items - The prompts to move.
 * @param toDeep - true to move them to Deep Research.
 * @returns The ids that moved.
 */
export async function moveResearchGroup(items: MovePrompt[], toDeep: boolean): Promise<number[]> {
  const moved: MovePrompt[] = [];
  for (const p of items) {
    if (!canMoveDeep(p) || !!p.deep === toDeep) continue;
    try {
      await api(`/api/gemini-reader/prompts/${p.id}/deep`, { method: "POST", body: { deep: toDeep } });
      moved.push(p);
    } catch {
      /* Skipped; the rest still move. */
    }
  }
  const rec = makeMoveRecord(moved, toDeep, Date.now());
  if (rec) {
    lastMove = rec;
    tell();
  }
  return moved.map((p) => p.id);
}

/** The prompt fields the button needs. */
interface MovePrompt { id: number; kind: "research" | "plan"; status: string; title: string; deep?: boolean }

/**
 * The move button of one research card. Waiting prompts move; sent or done ones show the button greyed out with the
 * reason in words; plan prompts show nothing.
 *
 * @param props - The prompt, and what to reload after a move.
 */
export function ResearchMoveButton({ p, onLoad }: { p: MovePrompt; onLoad?: () => void }) {
  const [state, setState] = useState<"idle" | "moving" | "error">("idle");
  const [more, setMore] = useState(false);
  const he = getLocale() === "he";
  const blocked = moveDeepBlocked(p, he);
  if (p.kind !== "research" || (!canMoveDeep(p) && !blocked)) return null;
  const move = async () => {
    setState("moving");
    const r = moveDeepRequest(p.id, p);
    try {
      await api(r.path, { method: "POST", body: r.body });
      lastMove = makeMoveRecord([p], r.body.deep, Date.now());
      tell();
      setState("idle");
      onLoad?.();
    } catch {
      setState("error");
    }
  };
  // On a phone (≤600 px, CSS) the move lives under a 44 px "More" so the card's main buttons stay first; a move in
  // progress or a failed one keeps it open so its state stays in sight.
  const open = more || state !== "idle";
  return (
    <div className={`research-move-wrap${open ? " open" : ""}`}>
      <button type="button" className="chip-text research-move-more" aria-expanded={open} aria-controls={`research-move-${p.id}`} onClick={() => setMore((x) => !x)}>
        {L("עוד", "More")} {open ? "▴" : "▾"}
      </button>
      <div className="row wrap research-move-row" id={`research-move-${p.id}`}>
        <button type="button" className="research-move-deep" disabled={!!blocked || state === "moving"} aria-busy={state === "moving"} onClick={() => void move()}>
          {state === "moving" ? <><span className="spinner" aria-hidden /> {L("מעביר…", "Moving…")}</> : <>{p.deep ? "📄" : "🔭"} {moveDeepLabel(p, he)}</>}
        </button>
        {blocked && <span className="small muted research-move-why" dir="auto">{blocked}</span>}
        {state === "error" && (
          <span className="small error research-move-why" role="alert" dir="auto">
            ⚠ {L("לא הצלחתי להעביר.", "Could not move it.")}{" "}
            <button type="button" className="chip-text" onClick={() => void move()}>{L("נסה שוב", "Retry")}</button>
          </span>
        )}
      </div>
    </div>
  );
}

/**
 * The "Moved to Deep Research · Undo" line above the list, for 8 seconds after a move. Undo moves it back.
 *
 * @param props - What to reload after an undo.
 */
export function ResearchMoveUndo({ onLoad }: { onLoad?: () => void }) {
  const [, bump] = useState(0);
  const [undoing, setUndoing] = useState(false);
  useEffect(() => {
    const l = () => bump((n) => n + 1);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  const m = lastMove;
  const left = m ? m.at + MOVE_UNDO_MS - Date.now() : 0;
  useEffect(() => {
    if (left <= 0) return;
    const t = setTimeout(() => bump((n) => n + 1), left);
    return () => clearTimeout(t);
  }, [m, left]);
  if (!m || left <= 0) return null;
  const undo = async () => {
    setUndoing(true);
    try {
      for (const r of undoMoveRequests(m)) await api(r.path, { method: "POST", body: r.body });
      lastMove = undefined;
      tell();
      onLoad?.();
    } catch {
      /* The line stays; a second tap tries again. */
    } finally {
      setUndoing(false);
    }
  };
  const he = getLocale() === "he";
  return (
    <div className="row wrap card research-move-undo" role="status">
      <span className="grow small" dir="auto">✓ <bdi>{m.ids.length > 1 ? `${m.ids.length} ${L("פריטים", "items")}` : shownResearchTitle(m.title)}</bdi> ·{movedText(m.toDeep, he)}</span>
      <button type="button" disabled={undoing} onClick={() => void undo()}>↶ {L("ביטול", "Undo")}</button>
    </div>
  );
}

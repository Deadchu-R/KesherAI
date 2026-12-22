import { useState } from "react";
import { getLocale } from "../i18n";

/** One chip of a {@link ChipRow}. */
export interface ChipOption {
  /** What the chip is called in code. */
  id: string;
  /** The chip's words. */
  label: string;
  /** The count shown in the chip (a 0 is shown too). */
  count?: number;
}

/** How many chips show before the rest fold into "+N" (DESIGN_RULES section 2). */
export const MAX_CHIPS = 5;

/**
 * Which chips show and which fold into the "+N" chip. The first `max` show, but a chosen chip is never hidden: it
 * takes the place of an unchosen one, and the order stays as given.
 *
 * @param ids - Every chip id, in display order.
 * @param selected - The chosen ids.
 * @param max - How many chips may show before the fold.
 * @returns The ids that show and the ids that fold.
 */
export function splitChips(ids: readonly string[], selected: readonly string[], max = MAX_CHIPS): { shown: string[]; folded: string[] } {
  const keep = new Set(ids.filter((i) => selected.includes(i)));
  for (const i of ids) {
    if (keep.size >= max) break;
    keep.add(i);
  }
  return { shown: ids.filter((i) => keep.has(i)), folded: ids.filter((i) => !keep.has(i)) };
}

/**
 * A row of filter chips with counts: a chosen chip shows a check and `--accent-soft` (never colour alone: `aria-pressed`
 * says it too), at most five show and the rest fold into a "+N" chip that opens in place. Wraps inside its box at 390 px.
 *
 * @param p.options - The chips.
 * @param p.selected - The chosen ids (one for a filter, several for a multi-choice).
 * @param p.onToggle - Called with the id of the chip that was pressed.
 * @param p.label - The group's name for a screen reader.
 * @param p.max - How many chips show before the fold (default 5).
 */
export function ChipRow(p: { options: readonly ChipOption[]; selected: readonly string[]; onToggle: (id: string) => void; label: string; max?: number }) {
  const [open, setOpen] = useState(false);
  const byId = new Map(p.options.map((o) => [o.id, o]));
  const { shown, folded } = splitChips(p.options.map((o) => o.id), p.selected, p.max);
  const he = getLocale() === "he";
  const show = open ? [...shown, ...folded] : shown;
  return (
    <div className="chip-row" role="group" aria-label={p.label}>
      {show.map((id) => {
        const o = byId.get(id)!;
        const on = p.selected.includes(id);
        return (
          <button key={id} type="button" className={`chip-text${on ? " on" : ""}`} aria-pressed={on} onClick={() => p.onToggle(id)}>
            {on && <span aria-hidden="true">✓ </span>}
            <span dir="auto">{o.label}</span>
            {o.count !== undefined && " "}
            {o.count !== undefined && <span className="chip-count" dir="ltr">{o.count}</span>}
          </button>
        );
      })}
      {folded.length > 0 && (
        <button type="button" className="chip-text chip-more" aria-expanded={open} aria-label={he ? `עוד ${folded.length} סינונים` : `${folded.length} more filters`} onClick={() => setOpen((v) => !v)}>
          {open ? (he ? "פחות" : "Less") : <bdi dir="ltr">+{folded.length}</bdi>}
        </button>
      )}
    </div>
  );
}

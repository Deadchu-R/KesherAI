/** One titled row of choices in the media editor's sheets (export, sound), on the shared segmented control. */
import { Segmented } from "./ui/Segmented";

/**
 * @param p.label - The row's title, and its name for a screen reader.
 * @param p.value - The chosen option.
 * @param p.options - The choices, in display order.
 * @param p.text - What each choice shows.
 * @param p.onPick - Called with the newly chosen option.
 * @param p.ltr - Keep the order left to right (sizes and numbers).
 */
export function Choices<T extends string | number>({ label, value, options, text, onPick, ltr }: { label: string; value: T; options: readonly T[]; text: (v: T) => string; onPick: (v: T) => void; ltr?: boolean }) {
  return (
    <div className="me-choice">
      <span className="muted small">{label}</span>
      <div dir={ltr ? "ltr" : undefined}>
        <Segmented kind="radio" aria-label={label} value={String(value)} options={options.map((o) => ({ id: String(o), label: text(o) }))}
          onChange={(id) => { const o = options.find((x) => String(x) === id); if (o !== undefined) onPick(o); }} />
      </div>
    </div>
  );
}

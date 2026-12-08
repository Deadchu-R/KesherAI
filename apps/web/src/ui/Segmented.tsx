import type { ReactNode } from "react";

/** One choice of a {@link Segmented} control. */
export interface SegmentedOption<T extends string> {
  /** What the choice is called in code (what `onChange` gets). */
  id: T;
  /** What the button shows. */
  label: ReactNode;
  /** A longer hint on hover (also the name for a screen reader when the label is only an icon). */
  title?: string;
  disabled?: boolean;
}

export interface SegmentedProps<T extends string> {
  options: ReadonlyArray<SegmentedOption<T>>;
  /** The chosen one (`undefined` or an unknown id: none lit). */
  value: T | undefined;
  onChange: (id: T) => void;
  /** The group's name for a screen reader (required: a control without a name is not accessible). */
  "aria-label": string;
  /** Extra class for the wrapper (positioning only; the look is `seg-pills`). */
  className?: string;
}

/**
 * The one segmented control of the app (the redesign's shared base): a pill with a few mutually exclusive choices,
 * the same on the computer, the phone and in remote. It is a `tablist`, so the app-wide arrow keys (tabKeys.ts) and
 * the sideways swipe work without code here; a label that is too long is cut with "…" instead of leaving its box,
 * and a row that is wider than the screen scrolls inside the pill (390 px safe).
 *
 * @example
 * <Segmented aria-label="Which device" value={device} onChange={setDevice}
 *   options={[{ id: "pc", label: "The computer" }, { id: "phone", label: "This phone" }]} />
 */
export function Segmented<T extends string>(p: SegmentedProps<T>) {
  return (
    <div className={`seg-pills${p.className ? ` ${p.className}` : ""}`} role="tablist" aria-label={p["aria-label"]}>
      {p.options.map((o) => {
        const on = o.id === p.value;
        return (
          <button key={o.id} type="button" role="tab" aria-selected={on} className={on ? "on" : ""} title={o.title} disabled={o.disabled} onClick={() => !on && p.onChange(o.id)}>
            {typeof o.label === "string" ? <span className="seg-label" dir="auto">{o.label}</span> : o.label}
          </button>
        );
      })}
    </div>
  );
}

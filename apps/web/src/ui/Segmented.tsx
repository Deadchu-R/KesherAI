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
  /** The spoken name, when the label alone does not say enough (e.g. a number). */
  name?: string;
}

/** The roles of each kind of row: tabs switch a view, radios pick a value, pressed buttons are a filter. */
const KINDS = {
  tabs: { group: "tablist", item: "tab", state: "aria-selected" },
  radio: { group: "radiogroup", item: "radio", state: "aria-checked" },
  pressed: { group: "group", item: undefined, state: "aria-pressed" },
} as const;

export interface SegmentedProps<T extends string> {
  options: ReadonlyArray<SegmentedOption<T>>;
  /** The chosen one (`undefined` or an unknown id: none lit). */
  value: T | undefined;
  onChange: (id: T) => void;
  /** The group's name for a screen reader (required: a control without a name is not accessible). */
  "aria-label": string;
  /** Extra class for the wrapper (the look is `seg-pills`; `inline`, `wraps` and `scrolls` say how it sits). */
  className?: string;
  /** The row's roles (default "tabs"; only tabs get the arrow keys and the swipe). */
  kind?: keyof typeof KINDS;
  /** Call `onChange` for the chosen option too (when choosing it again does something, like a reload). */
  repick?: boolean;
}

/**
 * The one segmented control of the app (the redesign's shared base): a pill with a few mutually exclusive choices,
 * the same on the computer, the phone and in remote. By default it is a `tablist`, so the app-wide arrow keys (tabKeys.ts) and
 * the sideways swipe work without code here; a label that is too long is cut with "…" instead of leaving its box,
 * and a row that is wider than the screen scrolls inside the pill (390 px safe).
 *
 * @example
 * <Segmented aria-label="Which device" value={device} onChange={setDevice}
 *   options={[{ id: "pc", label: "The computer" }, { id: "phone", label: "This phone" }]} />
 */
export function Segmented<T extends string>(p: SegmentedProps<T>) {
  const roles = KINDS[p.kind ?? "tabs"];
  return (
    <div className={`seg-pills${p.className ? ` ${p.className}` : ""}`} role={roles.group} aria-label={p["aria-label"]}>
      {p.options.map((o) => {
        const on = o.id === p.value;
        return (
          <button key={o.id} type="button" role={roles.item} {...{ [roles.state]: on }} className={on ? "on" : ""} title={o.title} aria-label={o.name} disabled={o.disabled} onClick={() => (!on || p.repick) && p.onChange(o.id)}>
            {typeof o.label === "string" ? <span className="seg-label" dir="auto">{o.label}</span> : o.label}
          </button>
        );
      })}
    </div>
  );
}

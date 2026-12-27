/**
 * Use for every button with a word. Variants: primary, normal, quiet, danger, link; sizes small and normal.
 * Old classes: `primary` -> primary, plain `<button>`/`btn` -> normal, `danger-btn` -> danger, `link-btn` -> link.
 * `busy` keeps the size and shows `busyLabel` (default: the children) with a dot. For icon-only buttons use IconButton.
 */
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import "./base.css";

export type ButtonVariant = "primary" | "normal" | "quiet" | "danger" | "link";

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  primary: "primary",
  normal: "",
  quiet: "ui-btn-quiet",
  danger: "danger-btn",
  link: "link-btn",
};

/** @returns The class list for a button of this variant and size. */
export function buttonClass(variant: ButtonVariant, small: boolean, extra?: string): string {
  return ["btn", "ui-btn", VARIANT_CLASS[variant], small ? "ui-btn-small" : "", extra].filter(Boolean).join(" ");
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: "small" | "normal";
  icon?: ReactNode;
  busy?: boolean;
  /** The word shown while busy (default: the normal children). */
  busyLabel?: ReactNode;
}

/** A button; forwards its ref and every aria/data attribute. A busy button cannot be pressed. */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "normal", size = "normal", icon, busy, busyLabel, className, children, disabled, type = "button", ...rest },
  ref,
) {
  return (
    <button {...rest} ref={ref} type={type} className={buttonClass(variant, size === "small", className)}
      disabled={disabled || busy} aria-busy={busy ? true : undefined}>
      {busy ? <span className="ui-btn-busy-dot" aria-hidden="true" /> : icon != null && <span className="ui-btn-icon" aria-hidden="true">{icon}</span>}
      {busy && busyLabel != null ? busyLabel : children}
    </button>
  );
});

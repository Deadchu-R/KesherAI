/**
 * Use for a button that is only an icon. The aria label is required (it is also the tooltip).
 * Old class: `icon-btn` -> IconButton.
 */
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import "./base.css";

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label"> {
  "aria-label": string;
  children?: ReactNode;
}

/** An icon-only button; forwards its ref. */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { className, type = "button", title, ...rest },
  ref,
) {
  return <button {...rest} ref={ref} type={type} title={title ?? rest["aria-label"]} className={["icon-btn", "ui-icon-btn", className].filter(Boolean).join(" ")} />;
});

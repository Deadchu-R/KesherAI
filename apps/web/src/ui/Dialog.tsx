/**
 * Use for every modal: a sheet from the bottom on a phone (390 px), a centred dialog on a computer.
 * Keeps the focus inside, closes on Escape, and gives the focus back to what opened it (as Menu.tsx does).
 * A child that uses Escape itself (Select, Menu, an input) calls preventDefault or keeps its popup trigger expanded.
 * A screen with its own look uses `bare` and gives its classes; it then gets only the behaviour.
 * Old: hand-made `role="dialog"` overlays -> Dialog.
 */
import { useEffect, useId, useRef, type FormEventHandler, type HTMLAttributes, type MouseEvent, type ReactNode } from "react";
import "./base.css";

const FOCUSABLE = 'a[href], area[href], button, input, select, textarea, summary, iframe, [contenteditable="true"], [tabindex]';

/** The elements Tab can reach now: not disabled, not `tabindex="-1"`, not hidden. */
const tabbable = (box: HTMLElement) =>
  [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.tabIndex >= 0 && !el.matches(":disabled") && el.getClientRects().length > 0);

/**
 * Where Tab must go to stay inside the dialog.
 *
 * @returns The element to focus, `null` to stay put (nothing to reach), or `undefined` to let the browser move.
 */
export function trapTarget<T>(list: readonly T[], active: T | null, outside: boolean, back: boolean): T | null | undefined {
  if (!list.length) return null;
  const i = active === null ? -1 : list.indexOf(active);
  if (back) return i === 0 || (i < 0 && outside) ? list[list.length - 1] : undefined;
  return i === list.length - 1 || (i < 0 && outside) ? list[0] : undefined;
}

/** The open dialogs, the top one last. */
const stack: HTMLElement[] = [];

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  /** The heading; with `bare` no heading is drawn and a string only names the dialog. */
  title?: ReactNode;
  children?: ReactNode;
  /** Closes on a tap on the backdrop (default true). */
  closeOnBackdrop?: boolean;
  /** No `ui-dialog` classes and no heading: `className` and `backdropClassName` give the whole look. */
  bare?: boolean;
  className?: string;
  backdropClassName?: string;
  /** "form" for a dialog that is submitted (give `boxProps.onSubmit`). */
  as?: "div" | "form";
  /** More attributes of the box (`dir`, `aria-labelledby`, `data-*`, `onKeyDown`, which runs first). */
  boxProps?: HTMLAttributes<HTMLElement> & { onSubmit?: FormEventHandler<HTMLElement> };
  /** Focus the box itself on open, not its first control (a sheet whose first control would raise the keyboard). */
  focusBox?: boolean;
  /** A question that needs an answer: `role="alertdialog"`. */
  alert?: boolean;
}

/** @returns A modal dialog when `open`, nothing otherwise. */
export function Dialog({ open, onClose, title, children, closeOnBackdrop = true, bare, className, backdropClassName, as, boxProps, focusBox, alert }: DialogProps) {
  const box = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const close = useRef(onClose);
  close.current = onClose;
  // Read while rendering: a child's autoFocus moves the focus before the effect runs.
  const opener = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  if (open && !wasOpen.current && typeof document !== "undefined") opener.current = document.activeElement as HTMLElement | null;
  wasOpen.current = open;
  const pressedBackdrop = useRef(false);

  const onKey = (e: KeyboardEvent) => {
    const el = box.current;
    if (!el || e.defaultPrevented || e.isComposing) return;
    const active = document.activeElement as HTMLElement | null;
    if (e.key === "Escape") {
      // An open Menu or Select on its own button closes itself first.
      if (active?.matches('[aria-haspopup][aria-expanded="true"]')) return;
      e.preventDefault();
      e.stopPropagation();
      close.current();
    } else if (e.key === "Tab") {
      const to = trapTarget(tabbable(el), active, active === el || !el.contains(active), e.shiftKey);
      if (to === undefined) return;
      e.preventDefault();
      to?.focus();
    }
  };
  const keys = useRef(onKey);
  keys.current = onKey;

  useEffect(() => {
    const el = box.current;
    if (!open || !el) return;
    stack.push(el);
    if (!el.contains(document.activeElement)) ((focusBox ? undefined : tabbable(el)[0]) ?? el).focus();
    // The focused control can be disabled or removed (a busy button): the keys then arrive at the body.
    const lost = (e: KeyboardEvent) => {
      if (e.target === document.body && stack[stack.length - 1] === el) keys.current(e);
    };
    document.addEventListener("keydown", lost);
    return () => {
      document.removeEventListener("keydown", lost);
      stack.splice(stack.lastIndexOf(el), 1);
      const now = document.activeElement;
      // Not when something else took the focus on purpose.
      if (!now || now === document.body || el.contains(now)) opener.current?.focus?.();
    };
  }, [open]);

  if (!open) return null;
  const onBackdrop = (e: MouseEvent) => e.target === e.currentTarget;
  const named = typeof title === "string";
  const classes = (base: string, extra?: string) => [bare ? "" : base, extra].filter(Boolean).join(" ") || undefined;
  // "form" shares the props used here with "div".
  const Box = (as ?? "div") as "div";
  return (
    <div
      className={classes("ui-dialog-backdrop", backdropClassName)}
      role="presentation"
      onMouseDown={(e) => {
        pressedBackdrop.current = onBackdrop(e);
        if (pressedBackdrop.current) e.preventDefault();
      }}
      // On click, so a drag that ends outside does not close, and a tap does not fall through to the page.
      onClick={(e) => { if (closeOnBackdrop && pressedBackdrop.current && onBackdrop(e)) onClose(); }}
    >
      <Box {...boxProps} ref={box} className={classes("ui-dialog", className)} role={alert ? "alertdialog" : "dialog"} aria-modal="true"
        aria-label={named ? title : boxProps?.["aria-label"]}
        aria-labelledby={named || bare || title == null ? boxProps?.["aria-labelledby"] : titleId}
        tabIndex={-1} onKeyDown={(e) => { boxProps?.onKeyDown?.(e); keys.current(e.nativeEvent); }}>
        {!bare && title != null && <h2 id={titleId} className="ui-dialog-title" dir="auto">{title}</h2>}
        {children}
      </Box>
    </div>
  );
}

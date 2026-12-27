import type { ReactNode } from "react";
import { getLocale } from "../i18n";
import { LineIcon } from "./Glyph";

/** A status shown as colour AND a word (never colour alone). */
export type Tone = "good" | "warn" | "bad" | "muted";

/**
 * The text next to a switch: "On" / "Off", with "(default)" when the switch is at its default.
 *
 * @param checked - The switch position.
 * @param defaultChecked - What the default is (omit when there is no default to name).
 * @param he - Whether to write Hebrew.
 */
export function switchStateText(checked: boolean, defaultChecked: boolean | undefined, he: boolean): string {
  const word = he ? (checked ? "פעיל" : "כבוי") : (checked ? "on" : "off");
  if (defaultChecked === undefined || defaultChecked !== checked) return word;
  return `${word} ${he ? "(ברירת מחדל)" : "(default)"}`;
}

/**
 * Card title row: a 20 px line icon, the 18 px title, and the one-line state at the end (`.card-head`).
 *
 * @param p.icon - A line-icon name from `GLYPHS`.
 * @param p.title - The title text.
 * @param p.state - The state at the end (a word, a count; pair a colour with a word).
 * @param p.tone - Colour of the state.
 * @param p.level - Heading level of the title (default 2).
 */
export function CardHead(p: { icon?: string; title: ReactNode; state?: ReactNode; tone?: Tone; level?: 2 | 3 }) {
  const Tag = p.level === 3 ? "h3" : "h2";
  return (
    <div className="card-head">
      {p.icon && <span className="card-head-icon"><LineIcon name={p.icon} size={20} /></span>}
      <Tag className="card-head-title" dir="auto">{p.title}</Tag>
      {p.state != null && <span className={`card-head-state tone-${p.tone ?? "muted"}`} dir="auto">{p.state}</span>}
    </div>
  );
}

/**
 * A status row: icon and name, value on the end, a word for the state beside its colour, a muted detail line and one
 * action. At 390 px the row stacks and the action sits on its own 44 px row (so "Stop" is never squeezed).
 *
 * @param p.icon - Line-icon name (optional).
 * @param p.name - The row's name.
 * @param p.value - Value at the end (numbers are shown LTR).
 * @param p.state - The word for the state ("Running", "Failed"); with `tone` it also gets the colour.
 * @param p.detail - Muted small line under the name.
 * @param p.action - The row's one action (label, handler, busy word, danger, aria-label).
 */
export function StatusRow(p: {
  icon?: string; name: ReactNode; value?: ReactNode; state?: string; tone?: Tone; detail?: ReactNode;
  action?: { label: string; onClick: () => void; busy?: boolean; busyLabel?: string; danger?: boolean; ariaLabel?: string };
}) {
  return (
    <div className="status-row">
      {p.icon && <span className="status-row-icon"><LineIcon name={p.icon} size={16} /></span>}
      <div className="status-row-main">
        <span className="status-row-name" dir="auto">{p.name}</span>
        {p.detail != null && <span className="status-row-detail muted small" dir="auto">{p.detail}</span>}
      </div>
      {p.state && <span className={`status-row-state tone-${p.tone ?? "muted"}`} dir="auto">{p.state}</span>}
      {p.value != null && <b className="status-row-value" dir="ltr">{p.value}</b>}
      {p.action && (
        <button type="button" className={`status-row-action${p.action.danger ? " danger" : ""}`} disabled={p.action.busy}
          aria-label={p.action.ariaLabel} onClick={p.action.onClick}>
          {p.action.busy && p.action.busyLabel ? p.action.busyLabel : p.action.label}
        </button>
      )}
    </div>
  );
}

/**
 * A setting switch with its state as TEXT next to it ("off (default)" / "on"), an optional hint line under it, and a
 * 44 px target. A real checkbox with `role="switch"`, so keyboard and screen readers work.
 *
 * @param p.checked - The switch position.
 * @param p.onChange - Called with the new position.
 * @param p.label - What the switch does.
 * @param p.hint - One muted line explaining it.
 * @param p.defaultChecked - The default position (names "(default)" when it matches).
 * @param p.disabled - Whether it cannot change now.
 * @param p.className - Extra class on the row (a screen's own spacing).
 * @param p.showState - `false` hides the "on"/"off" word, for a row whose label already says it.
 * @param p.title - Tooltip.
 */
export function SwitchRow(p: {
  checked: boolean; onChange: (v: boolean) => void; label: ReactNode; hint?: ReactNode; defaultChecked?: boolean; disabled?: boolean;
  className?: string; showState?: boolean; title?: string; "aria-label"?: string;
}) {
  return (
    <div className={p.className ? `switch-row ${p.className}` : "switch-row"}>
      <label className="switch-row-line" title={p.title}>
        <input type="checkbox" role="switch" checked={p.checked} disabled={p.disabled} aria-label={p["aria-label"]} onChange={(e) => p.onChange(e.target.checked)} />
        <span className="switch-row-label" dir="auto">{p.label}</span>
        {p.showState !== false && <span className="switch-row-state muted small" dir="auto">{switchStateText(p.checked, p.defaultChecked, getLocale() === "he")}</span>}
      </label>
      {p.hint != null && <p className="switch-row-hint muted small" dir="auto">{p.hint}</p>}
    </div>
  );
}

/**
 * A warning box: an icon, the sentence, and the colour of its tone, with a left stripe (`.warn-box`). The words carry
 * the meaning, the colour only helps. Announced politely (`role="status"`).
 *
 * @param p.children - The sentence (one or two lines).
 * @param p.tone - "warn" (default) or "bad".
 * @param p.icon - Line-icon name (default "bell").
 */
export function WarnBox(p: { children: ReactNode; tone?: "warn" | "bad"; icon?: string }) {
  return (
    <div className={`warn-box tone-border-${p.tone ?? "warn"}`} role="status">
      <span className={`warn-box-icon tone-${p.tone ?? "warn"}`}><LineIcon name={p.icon ?? "bell"} size={16} /></span>
      <div className="warn-box-text small" dir="auto">{p.children}</div>
    </div>
  );
}

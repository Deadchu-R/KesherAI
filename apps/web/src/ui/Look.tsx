/**
 * The phone redesign's building blocks for wide screens. The CSS is the phone app's own file, so the two stay alike.
 * Buttons are plain `<button>` (and `className="primary"`); the status pill is `<span className="pill good">`.
 */
import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from "react";
import "../../../android/www/look.css";
import "./base.css";

/** The stripe at a card's starting edge (right in Hebrew, left in English). */
export type Tone = "good" | "warn" | "bad" | "idle";

/**
 * A card, with a coloured stripe when it has a `tone`. Use it instead of a hand-written `card` class;
 * `padded` gives equal start and end padding.
 *
 * @param props - `tone`, `padded`, and any `div` attribute.
 */
export function Card({ tone, padded, className, ...rest }: HTMLAttributes<HTMLDivElement> & { tone?: Tone; padded?: boolean }) {
  return <div {...rest} className={["hm-card", tone, padded ? "ui-card" : "", className].filter(Boolean).join(" ")} />;
}

/**
 * The small heading above a group of cards.
 *
 * @param props - The heading's text.
 */
export function SectionHeading({ children }: { children: ReactNode }) {
  return <h2 className="hm-h">{children}</h2>;
}

/**
 * A whole-width row that opens something: a name, and a short note at the end.
 *
 * @param props - `name`, `note`, and any `button` attribute.
 */
export function LinkRow({ name, note, className, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "name"> & { name: ReactNode; note?: ReactNode }) {
  return (
    <button type="button" {...rest} className={["hm-link", className].filter(Boolean).join(" ")}>
      <span className="hm-grow hm-title">{name}</span>
      {note != null && <span className="hm-muted">{note}</span>}
    </button>
  );
}

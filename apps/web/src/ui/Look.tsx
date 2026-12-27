/**
 * The phone redesign's building blocks for wide screens. The CSS is the phone app's own file, so the two stay alike.
 * Buttons are plain `<button>` (and `className="primary"`); the status pill is `<span className="pill good">`.
 */
import type { ButtonHTMLAttributes, ComponentPropsWithRef, ElementType, ReactNode } from "react";
import "../../../android/www/look.css";
import "./base.css";

/** The stripe at a card's starting edge (right in Hebrew, left in English). */
export type Tone = "good" | "warn" | "bad" | "idle";

/** The elements a card can be. */
export type CardTag = "div" | "section" | "article" | "aside" | "li" | "ul" | "p" | "span" | "label" | "form" | "details" | "button" | "a";

interface CardOwn {
  tone?: Tone;
  padded?: boolean;
  /** The base class: "hm" (default, `hm-card`), "card" (the desktop `.card` look), "bare" (only your `className`). */
  variant?: "hm" | "card" | "bare";
}

export type CardProps<T extends CardTag = "div"> = CardOwn & { as?: T } & Omit<ComponentPropsWithRef<T>, keyof CardOwn | "as">;

const CARD_BASE = { hm: "hm-card", card: "card", bare: "" } as const;

/**
 * A card, with a coloured stripe when it has a `tone` (the stripe and `padded` are styled on `hm-card` only).
 * Use it instead of a hand-written card: `variant="card"` keeps the look of an old `.card`, `variant="bare"` keeps the
 * look of a card with its own class (`item-card`, `fl-card`).
 *
 * @param props - `as` (default `div`), `variant`, `tone`, `padded`, and any attribute (and `ref`) of that element.
 */
export function Card<T extends CardTag = "div">({ as, variant = "hm", tone, padded, className, ...rest }: CardProps<T> & { className?: string }) {
  const Tag = (as ?? "div") as ElementType;
  return <Tag {...rest} className={[CARD_BASE[variant], tone, padded ? "ui-card" : "", className].filter(Boolean).join(" ") || undefined} />;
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

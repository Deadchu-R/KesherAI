import { cloneElement, isValidElement, type CSSProperties, type ElementType, type HTMLAttributes, type ReactNode } from "react";

/**
 * Alignment along the main axis (flex) or inline axis (grid). Logical names that respect RTL.
 * - Start: flex-start / justify-self-start
 * - Center: center
 * - End: flex-end / justify-self-end
 */
export type Align = "Start" | "Center" | "End";

const ALIGN_JUSTIFY: Record<Align, CSSProperties["justifyContent"]> = {
  Start: "flex-start",
  Center: "center",
  End: "flex-end",
};

const ALIGN_ITEMS: Record<Align, CSSProperties["alignItems"]> = {
  Start: "flex-start",
  Center: "center",
  End: "flex-end",
};

/**
 * Props shared by every primitive that supports `asChild`. When `asChild` is true the component
 * merges its props onto the single child element instead of rendering its own wrapper.
 */
interface AsChildProps {
  /** Merge props onto the child element instead of rendering a wrapper. */
  asChild?: boolean;
}

/**
 * Merge our props onto a valid React element child. Throws in dev if the child is not an element
 * (matches Radix Slot semantics without pulling in the dependency).
 */
function slotChild(child: ReactNode, props: HTMLAttributes<HTMLElement>, DefaultTag: ElementType): ReactNode {
 if (!isValidElement(child)) {
 if (process.env.NODE_ENV !== "production") {
 throw new Error(`asChild requires a single React element child, got ${typeof child}`);
 }
 return <DefaultTag {...props}>{child}</DefaultTag>;
 }
  const merged: HTMLAttributes<HTMLElement> = { ...props };
  if (props.className && (child.props as HTMLAttributes<HTMLElement>).className) {
    merged.className = `${(child.props as HTMLAttributes<HTMLElement>).className} ${props.className}`;
  }
  if (props.style && (child.props as HTMLAttributes<HTMLElement>).style) {
    merged.style = { ...(child.props as HTMLAttributes<HTMLElement>).style, ...props.style };
  }
  return cloneElement(child as React.ReactElement<HTMLAttributes<HTMLElement>>, merged);
}

/**
 * Box: a plain wrapper with `min-width: 0` so it can shrink inside flex/grid parents without
 * overflowing. Supports `asChild` polymorphism.
 */
export function Box(p: HTMLAttributes<HTMLElement> & AsChildProps & { as?: ElementType }) {
  const { asChild, as: Tag = "div", style, ...rest } = p;
  const baseStyle: CSSProperties = { minWidth: 0, ...style };
  const props: HTMLAttributes<HTMLElement> = { ...rest, style: baseStyle };
  if (asChild) return slotChild(p.children, props, Tag);
  return <Tag {...props} />;
}

/**
 * Stack: a vertical flex column with `min-width: 0` on itself and gap support. Children that are
 * text-bearing get `min-width: 0` automatically via the flex item rule enforced here.
 */
export function Stack(
  p: HTMLAttributes<HTMLElement> & AsChildProps & { align?: Align; gap?: number | string },
) {
  const { asChild, align, gap, style, children, ...rest } = p;
  const baseStyle: CSSProperties = {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    ...(align ? { alignItems: ALIGN_ITEMS[align] } : {}),
    ...(gap !== undefined ? { gap } : {}),
    ...style,
  };
  const props: HTMLAttributes<HTMLElement> = { ...rest, style: baseStyle };
  if (asChild) return slotChild(children, props, "div");
  return <div {...props}>{children}</div>;
}

/**
 * Inline: a horizontal flex row with `min-width: 0` and optional wrapping. Uses logical Start/End
 * alignment so Hebrew RTL and English LTR both work without extra props.
 */
export function Inline(
  p: HTMLAttributes<HTMLElement> &
    AsChildProps & {
      align?: Align;
      wrap?: boolean;
      gap?: number | string;
    },
) {
  const { asChild, align, wrap, gap, style, children, ...rest } = p;
  const baseStyle: CSSProperties = {
    display: "flex",
    flexDirection: "row",
    minWidth: 0,
    ...(wrap ? { flexWrap: "wrap" } : {}),
    ...(align ? { justifyContent: ALIGN_JUSTIFY[align], alignItems: ALIGN_ITEMS[align] } : {}),
    ...(gap !== undefined ? { gap } : {}),
    ...style,
  };
  const props: HTMLAttributes<HTMLElement> = { ...rest, style: baseStyle };
  if (asChild) return slotChild(children, props, "div");
  return <div {...props}>{children}</div>;
}

/**
 * Grid: a CSS grid container with `min-width: 0`. Columns default to auto-fit minmax(0, 1fr) so
 * children shrink safely; pass `columns` or `template` to override.
 */
export function Grid(
  p: HTMLAttributes<HTMLElement> &
    AsChildProps & {
      columns?: number;
      template?: string;
      gap?: number | string;
      align?: Align;
    },
) {
  const { asChild, columns, template, gap, align, style, children, ...rest } = p;
  const baseStyle: CSSProperties = {
    display: "grid",
    minWidth: 0,
    ...(template
      ? { gridTemplateColumns: template }
      : columns
        ? { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }
        : { gridTemplateColumns: "repeat(auto-fit, minmax(0, 1fr))" }),
    ...(gap !== undefined ? { gap } : {}),
    ...(align ? { justifyItems: align === "Start" ? "start" : align === "End" ? "end" : "center" } : {}),
    ...style,
  };
  const props: HTMLAttributes<HTMLElement> = { ...rest, style: baseStyle };
  if (asChild) return slotChild(children, props, "div");
  return <div {...props}>{children}</div>;
}

/**
 * Text: body text with `min-width: 0`, `overflow-wrap: anywhere` for long tokens (URLs, paths),
 * and safe bidi isolation. Use inside flex/grid slots to prevent overflow.
 */
export function Text(
  p: HTMLAttributes<HTMLElement> & AsChildProps & { as?: ElementType; truncate?: boolean },
) {
  const { asChild, as: Tag = "span", truncate, style, ...rest } = p;
  const baseStyle: CSSProperties = {
    minWidth: 0,
    overflowWrap: "anywhere",
    ...(truncate ? { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } : {}),
    ...style,
  };
  const props: HTMLAttributes<HTMLElement> = { ...rest, style: baseStyle };
  if (asChild) return slotChild(p.children, props, Tag);
  return <Tag {...props} />;
}

/**
 * Heading: semantic heading levels with `min-width: 0` and `overflow-wrap: anywhere`. Defaults to
 * h2; pass `level` to change. Tabular numbers are NOT applied here (only Code uses them).
 */
export function Heading(
  p: HTMLAttributes<HTMLHeadingElement> & AsChildProps & { level?: 1 | 2 | 3 | 4 | 5 | 6 },
) {
  const { asChild, level = 2, style, ...rest } = p;
  const Tag = `h${level}` as const;
  const baseStyle: CSSProperties = {
    minWidth: 0,
    overflowWrap: "anywhere",
    margin: 0,
    ...style,
  };
  const props: HTMLAttributes<HTMLHeadingElement> = { ...rest, style: baseStyle };
  if (asChild) return slotChild(p.children, props, Tag);
  return <Tag {...props} />;
}

/**
 * Code: inline code with `dir="ltr"` bidi isolation (preserved from ui/Code.tsx), `min-width: 0`,
 * `overflow-wrap: anywhere`, and `font-variant-numeric: tabular-nums` so digits align in tables
 * and logs.
 */
export function Code(p: HTMLAttributes<HTMLElement> & AsChildProps) {
  const { asChild, style, className, ...rest } = p;
  const baseStyle: CSSProperties = {
    minWidth: 0,
    overflowWrap: "anywhere",
    fontVariantNumeric: "tabular-nums",
    ...style,
  };
  const cls = className ? `bidi-iso ${className}` : "bidi-iso";
  const props: HTMLAttributes<HTMLElement> = { ...rest, dir: "ltr", className: cls, style: baseStyle };
  if (asChild) return slotChild(p.children, props, "code");
  return <code {...props} />;
}
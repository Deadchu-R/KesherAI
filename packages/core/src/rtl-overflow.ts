/**
 * RTL/LTR overflow checks for narrow phone widths (KesherAI#122).
 *
 * The helper is pure: it takes the rectangles and container sizes a Playwright page measured and
 * reports every element that crosses the viewport's edges (`rect.left < 0` or `rect.right >
 * viewportWidth`) and every container whose content is wider than its box (`scrollWidth >
 * clientWidth`). The page-side measurement lives in {@link RTL_OVERFLOW_PAGE_JS}, a plain-JavaScript
 * string a test hands to `page.evaluate`, so this module needs no DOM and no Playwright import.
 *
 * A test sets the viewport to 320 or 390 px, puts the page in `dir="rtl"` with long Hebrew strings,
 * measures, and fails on any violation:
 *
 * ```ts
 * const measured = await page.evaluate(RTL_OVERFLOW_PAGE_JS, { rootSelector: "body", dir: "rtl" });
 * assertNoOverflow(checkOverflow(measured.rects, measured.containers, viewportWidth));
 * ```
 */

/** The phone widths the overflow check runs at (the smallest supported, and the common phone width). */
export const RTL_OVERFLOW_WIDTHS = [320, 390] as const;

/** A measured rectangle, as `getBoundingClientRect()` reports it (only the horizontal edges matter here). */
export interface OverflowRect {
  /** The element's description, for the failure message (tag, class, short text). */
  label: string;
  /** The element's left edge, in CSS pixels from the viewport's left. */
  left: number;
  /** The element's right edge, in CSS pixels from the viewport's left. */
  right: number;
}

/** A measured container: how wide its box is, and how wide its content is. */
export interface OverflowContainer {
  /** The container's description, for the failure message. */
  label: string;
  /** The container's visible width (`clientWidth`). */
  clientWidth: number;
  /** The container's content width (`scrollWidth`). */
  scrollWidth: number;
}

/** One element or container that crossed a bound. */
export interface OverflowViolation {
  /** The element's description. */
  label: string;
  /** What crossed: `left`, `right`, or `scrollWidth`. */
  kind: "left" | "right" | "scrollWidth";
  /** The measured value that crossed the bound. */
  value: number;
  /** The bound it crossed (0 for `left`, the viewport width for `right`, the box width for `scrollWidth`). */
  bound: number;
}

/** The result of {@link checkOverflow}: whether the page fits, and every crossing found. */
export interface OverflowReport {
  /** True when no element crossed a bound. */
  ok: boolean;
  /** The viewport width the check ran at. */
  viewportWidth: number;
  /** Every crossing, in the order the elements were measured. */
  violations: OverflowViolation[];
}

/** How far past a bound an element may sit before it counts as overflow (sub-pixel rounding). */
export const RTL_OVERFLOW_TOLERANCE_PX = 1;

/** A long Hebrew string, long enough to overflow a narrow box when it cannot wrap. */
export const LONG_HEBREW = "שם ארוך מאוד של מחשב בעברית שחייב לעטוף בתוך הקופסה שלו ".repeat(3) + "ו".repeat(60);

/** A long English string, the same shape as {@link LONG_HEBREW} for the LTR control. */
export const LONG_ENGLISH = "averyveryverylongunbrokenidentifier_".repeat(4) + " and a long sentence that must wrap inside its box on a phone";

/**
 * Checks one rectangle against the viewport's horizontal edges.
 *
 * @param rect - The measured rectangle.
 * @param viewportWidth - The viewport width in CSS pixels.
 * @param tolerance - How far past an edge an element may sit before it counts (default {@link RTL_OVERFLOW_TOLERANCE_PX}).
 * @returns The crossings found: `left` when `rect.left < -tolerance`, `right` when `rect.right > viewportWidth + tolerance`.
 */
export function checkRectOverflow(rect: OverflowRect, viewportWidth: number, tolerance: number = RTL_OVERFLOW_TOLERANCE_PX): OverflowViolation[] {
  const violations: OverflowViolation[] = [];
  if (rect.left < -tolerance) violations.push({ label: rect.label, kind: "left", value: rect.left, bound: 0 });
  if (rect.right > viewportWidth + tolerance) violations.push({ label: rect.label, kind: "right", value: rect.right, bound: viewportWidth });
  return violations;
}

/**
 * Checks one container's content width against its box and the viewport.
 *
 * @param container - The measured container.
 * @param viewportWidth - The viewport width in CSS pixels.
 * @param tolerance - How far past a bound a container may sit before it counts (default {@link RTL_OVERFLOW_TOLERANCE_PX}).
 * @returns A `scrollWidth` violation when the content is wider than the box (or wider than the viewport).
 */
export function checkContainerOverflow(container: OverflowContainer, viewportWidth: number, tolerance: number = RTL_OVERFLOW_TOLERANCE_PX): OverflowViolation[] {
  if (container.scrollWidth <= container.clientWidth + tolerance && container.scrollWidth <= viewportWidth + tolerance) return [];
  return [{ label: container.label, kind: "scrollWidth", value: container.scrollWidth, bound: Math.min(container.clientWidth, viewportWidth) }];
}

/**
 * Checks every measured rectangle and container at one viewport width.
 *
 * @param rects - Every visible element's rectangle, as measured in the page.
 * @param containers - Every measured container's `clientWidth` and `scrollWidth`.
 * @param viewportWidth - The viewport width in CSS pixels (320 or 390 for the phone check).
 * @param tolerance - How far past a bound an element may sit before it counts (default {@link RTL_OVERFLOW_TOLERANCE_PX}).
 * @returns The report: `ok` when nothing crossed, plus every violation.
 */
export function checkOverflow(rects: readonly OverflowRect[], containers: readonly OverflowContainer[], viewportWidth: number, tolerance: number = RTL_OVERFLOW_TOLERANCE_PX): OverflowReport {
  const violations: OverflowViolation[] = [];
  for (const rect of rects) violations.push(...checkRectOverflow(rect, viewportWidth, tolerance));
  for (const container of containers) violations.push(...checkContainerOverflow(container, viewportWidth, tolerance));
  return { ok: violations.length === 0, viewportWidth, violations };
}

/**
 * Formats a report as one line per violation, for a failure message.
 *
 * @param report - The report to format.
 * @returns One line per violation, or an empty array when the report is clean.
 */
export function formatOverflowReport(report: OverflowReport): string[] {
  return report.violations.map((v) => `${v.label}: ${v.kind} ${Math.round(v.value)}px crosses ${v.kind === "left" ? "the left edge" : `the ${Math.round(v.bound)}px bound`}`);
}

/**
 * Fails (throws) when a report has any violation, so a Playwright test fails on the first bad width.
 *
 * @param report - The report to assert on.
 * @throws An error listing every violation, when the report is not clean.
 */
export function assertNoOverflow(report: OverflowReport): void {
  if (report.ok) return;
  throw new Error(`Overflow at ${report.viewportWidth}px:\n${formatOverflowReport(report).join("\n")}`);
}

/**
 * Page-side measurement, run with `page.evaluate(RTL_OVERFLOW_PAGE_JS, { rootSelector, dir })`.
 *
 * Sets `documentElement.dir` when `dir` is given, then measures every visible element under
 * `rootSelector` (default `body`): its `getBoundingClientRect()` edges and its `scrollWidth` /
 * `clientWidth`. Hidden elements (`display: none`, `visibility: hidden`) and zero-size boxes are
 * skipped. Returns `{ rects, containers }` in the shapes {@link checkOverflow} takes.
 */
export const RTL_OVERFLOW_PAGE_JS = `(args) => {
  if (args && args.dir) document.documentElement.dir = args.dir;
  const root = (args && args.rootSelector ? document.querySelector(args.rootSelector) : null) || document.body;
  const name = (el) => {
    const cls = typeof el.className === "string" && el.className ? "." + el.className.trim().split(/\\s+/)[0] : "";
    const text = (el.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 28);
    return el.tagName.toLowerCase() + cls + (text ? ' "' + text + '"' : "");
  };
  const rects = [];
  const containers = [];
  for (const el of root.querySelectorAll("*")) {
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    rects.push({ label: name(el), left: r.left, right: r.right });
    if (el.scrollWidth > el.clientWidth + 1) containers.push({ label: name(el), clientWidth: el.clientWidth, scrollWidth: el.scrollWidth });
  }
  return { rects, containers };
}`;

/**
 * The teaching canvas (screen co-pilot): arrows, highlights and notes drawn over the whole screen, so KesherAI can
 * point at a button instead of describing it. The desktop app shows it with a global key in a transparent,
 * click-through window that is kept out of screen pictures (so the co-pilot never reads its own drawings back).
 * This file is the pure part: the marks, their cleaning and the page that draws them (no scripts, a strict CSP).
 */

/** An arrow from one point to another (pixels from the monitor's work area top-left). */
export interface TeachArrow {
  type: "arrow";
  from: { x: number; y: number };
  to: { x: number; y: number };
  color?: string;
}

/** A highlighted rectangle (a box around a button or an area). */
export interface TeachHighlight {
  type: "highlight";
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
}

/** A short note at a point. */
export interface TeachNote {
  type: "note";
  x: number;
  y: number;
  text: string;
  color?: string;
}

/** One mark on the canvas. */
export type TeachMark = TeachArrow | TeachHighlight | TeachNote;

/** At most this many marks are drawn (the rest are dropped). */
export const TEACH_MAX_MARKS = 40;
/** A note is cut to this many characters. */
export const TEACH_NOTE_MAX = 280;

const DEFAULT_COLOR = "#ff3b6b";
const COLOR = /^#[0-9a-fA-F]{3,8}$/;

/** A finite pixel number within a sane range, else undefined. */
function px(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 100_000 ? Math.round(v) : undefined;
}

/** A point `{x, y}`, else undefined. */
function point(v: unknown): { x: number; y: number } | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  const x = px(o.x);
  const y = px(o.y);
  return x === undefined || y === undefined ? undefined : { x, y };
}

/** Only a `#rgb`-style color passes (it goes into the page's style). */
function colorOf(v: unknown): string {
  return typeof v === "string" && COLOR.test(v) ? v : DEFAULT_COLOR;
}

/**
 * The marks that can be drawn, from untrusted input (a model's tool call or an API body): unknown kinds, bad numbers
 * and bad colors are dropped or replaced, notes are cut, and at most {@link TEACH_MAX_MARKS} are kept.
 *
 * @param input - Anything; an array of mark-like objects is expected.
 */
export function cleanTeachMarks(input: unknown): TeachMark[] {
  if (!Array.isArray(input)) return [];
  const out: TeachMark[] = [];
  for (const raw of input) {
    if (out.length >= TEACH_MAX_MARKS) break;
    if (!raw || typeof raw !== "object") continue;
    const m = raw as Record<string, unknown>;
    const color = colorOf(m.color);
    if (m.type === "arrow") {
      const from = point(m.from);
      const to = point(m.to);
      if (from && to) out.push({ type: "arrow", from, to, color });
    } else if (m.type === "highlight") {
      const x = px(m.x);
      const y = px(m.y);
      const width = px(m.width);
      const height = px(m.height);
      if (x !== undefined && y !== undefined && width && height && width > 0 && height > 0) out.push({ type: "highlight", x, y, width, height, color });
    } else if (m.type === "note") {
      const x = px(m.x);
      const y = px(m.y);
      const text = typeof m.text === "string" ? m.text.trim().slice(0, TEACH_NOTE_MAX) : "";
      if (x !== undefined && y !== undefined && text) out.push({ type: "note", x, y, text, color });
    }
  }
  return out;
}

/** Text made safe for HTML. */
function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/**
 * The canvas page: one SVG the size of the monitor with every mark. No scripts (the CSP forbids them) and no
 * pointer events (the window lets every click through to the apps under it).
 *
 * @param marks - Clean marks ({@link cleanTeachMarks}).
 * @param size - The window's size in pixels.
 */
export function teachCanvasHtml(marks: readonly TeachMark[], size: { width: number; height: number }): string {
  const parts: string[] = [];
  const colors = [...new Set(marks.map((m) => m.color ?? DEFAULT_COLOR))];
  const defs = colors
    .map((c, i) => `<marker id="h${i}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,0L10,5L0,10z" fill="${c}"/></marker>`)
    .join("");
  for (const m of marks) {
    const c = m.color ?? DEFAULT_COLOR;
    if (m.type === "arrow") {
      parts.push(`<line x1="${m.from.x}" y1="${m.from.y}" x2="${m.to.x}" y2="${m.to.y}" stroke="${c}" stroke-width="5" stroke-linecap="round" marker-end="url(#h${colors.indexOf(c)})"/>`);
    } else if (m.type === "highlight") {
      parts.push(`<rect x="${m.x}" y="${m.y}" width="${m.width}" height="${m.height}" rx="8" fill="${c}" fill-opacity="0.14" stroke="${c}" stroke-width="4"/>`);
    } else {
      const lines = m.text.split(/\r?\n/).slice(0, 8);
      const w = Math.min(420, 24 + Math.max(...lines.map((l) => l.length)) * 9);
      const h = 16 + lines.length * 22;
      const tspans = lines.map((l, i) => `<tspan x="${m.x + 12}" y="${m.y + 26 + i * 22}">${esc(l)}</tspan>`).join("");
      parts.push(`<g><rect x="${m.x}" y="${m.y}" width="${w}" height="${h}" rx="10" fill="#111a" stroke="${c}" stroke-width="3"/><text fill="#fff" font-size="16" font-family="Segoe UI, Arial, sans-serif" unicode-bidi="plaintext">${tspans}</text></g>`);
    }
  }
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>html,body{margin:0;background:transparent;overflow:hidden;pointer-events:none}svg{display:block}</style></head><body>
<svg xmlns="http://www.w3.org/2000/svg" width="${size.width}" height="${size.height}"><defs>${defs}</defs>${parts.join("")}</svg></body></html>`;
}

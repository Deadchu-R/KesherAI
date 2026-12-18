/**
 * The alignment pass of the design boards (docs/skills/gridlines/SKILL.md, after pritamux/gridlines, MIT): a probe
 * measures the ink edges of every row in the sidebars, toolbars, menus, lists and tables of a rendered board, and
 * {@link analyzeAlignment} finds the shared guide lines and lists each item that misses its line by a little (leading
 * edge, icon centre, label start, trailing edge, vertical centre). The fix goes in the spacing tokens, never a one-off
 * value. All x values are measured from the start side of the group (the right in Hebrew), so one report reads for both.
 */

/** Which edge of a row an item is measured on. */
export type AlignKind = "leading" | "icon" | "label" | "trailing" | "vcenter";

/** One row as the probe measured it (px, from the group's start side; `trailing` from its end side). */
export interface ProbeRow {
  /** The group (container) the row belongs to, e.g. `nav.sidebar#0`. */
  group: string;
  /** A short way to find the row: tag, first class, first words. */
  item: string;
  /** First ink of the row (icon or text). */
  leading?: number;
  /** Centre of the first icon (svg or img). */
  icon?: number;
  /** Start of the first text. */
  label?: number;
  /** Distance of the last ink from the group's end side. */
  trailing?: number;
  /** Middle of the ink minus middle of the row box (0 when centred). */
  vcenter?: number;
}

/** One item off its guide line. */
export interface AlignMiss {
  group: string;
  item: string;
  kind: AlignKind;
  /** Where it is (for vcenter: its offset from the row's middle). */
  at: number;
  /** The guide line it misses (for vcenter: 0). */
  guide: number;
  /** at - guide, rounded to 0.5 px. */
  delta: number;
}

/** The alignment report of one board. */
export interface AlignReport {
  board: string;
  viewport: string;
  rows: number;
  groups: { group: string; rows: number; guides: Partial<Record<Exclude<AlignKind, "vcenter">, number[]>> }[];
  misses: AlignMiss[];
}

/** Off by at most this much (px) is on the line (sub-pixel text rendering). */
export const ALIGN_TOLERANCE = 1;
/** Further than this from every guide is a line of its own (an indented level), not a miss. */
export const ALIGN_NEAR = 8;

const X_KINDS = ["leading", "icon", "label", "trailing"] as const;
const half = (n: number) => Math.round(n * 2) / 2;

/**
 * Groups close values into lines: each line is the mean of values within the tolerance of its first value.
 * @param values Positions in px.
 * @param tol How close is the same line.
 * @returns The lines with how many values sit on each, most used first.
 */
export function clusterLines(values: number[], tol = ALIGN_TOLERANCE): { at: number; n: number }[] {
  const sorted = [...values].sort((a, b) => a - b);
  const lines: { start: number; sum: number; n: number }[] = [];
  for (const v of sorted) {
    const last = lines[lines.length - 1];
    if (last && v - last.start <= tol) {
      last.sum += v;
      last.n++;
    } else lines.push({ start: v, sum: v, n: 1 });
  }
  return lines.map((l) => ({ at: half(l.sum / l.n), n: l.n })).sort((a, b) => b.n - a.n || a.at - b.at);
}

/**
 * Finds the guide lines of each group and the items that miss them.
 * A guide is a line two or more rows share; a value alone within {@link ALIGN_NEAR} px of a guide misses it, a value
 * alone further away is a deliberate other line (it counts as an extra guide). A row whose ink is not centred on its
 * box by more than the tolerance misses the vertical centre.
 * @param board The board id (file name of the shot).
 * @param viewport "desktop" or "phone".
 * @param rows What the probe measured ({@link ALIGN_PROBE_JS}).
 * @returns The report: guides per group and every miss.
 */
export function analyzeAlignment(board: string, viewport: string, rows: ProbeRow[]): AlignReport {
  const byGroup = new Map<string, ProbeRow[]>();
  for (const r of rows) byGroup.set(r.group, [...(byGroup.get(r.group) ?? []), r]);
  const report: AlignReport = { board, viewport, rows: rows.length, groups: [], misses: [] };
  for (const [group, list] of byGroup) {
    if (list.length < 2) continue;
    const guides: AlignReport["groups"][number]["guides"] = {};
    for (const kind of X_KINDS) {
      const items = list.filter((r) => typeof r[kind] === "number");
      if (items.length < 2) continue;
      const lines = clusterLines(items.map((r) => r[kind]!));
      const shared = lines.filter((l) => l.n >= 2).map((l) => l.at);
      if (!shared.length) continue;
      const extra: number[] = [];
      for (const r of items) {
        const v = r[kind]!;
        const nearest = shared.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a));
        const d = v - nearest;
        if (Math.abs(d) <= ALIGN_TOLERANCE) continue;
        if (Math.abs(d) <= ALIGN_NEAR) report.misses.push({ group, item: r.item, kind, at: half(v), guide: nearest, delta: half(d) });
        else if (!extra.some((e) => Math.abs(e - v) <= ALIGN_TOLERANCE)) extra.push(half(v));
      }
      guides[kind] = [...shared, ...extra].sort((a, b) => a - b);
    }
    for (const r of list)
      if (typeof r.vcenter === "number" && Math.abs(r.vcenter) > ALIGN_TOLERANCE) report.misses.push({ group, item: r.item, kind: "vcenter", at: half(r.vcenter), guide: 0, delta: half(r.vcenter) });
    report.groups.push({ group, rows: list.length, guides });
  }
  return report;
}

/**
 * The report as a few lines for a log or a chat: one line per miss.
 * @param r A board's report.
 * @returns "Board (viewport): N misses" and the misses.
 */
export function formatAlignment(r: AlignReport): string {
  const head = `${r.board} (${r.viewport}): ${r.misses.length} miss${r.misses.length === 1 ? "" : "es"} in ${r.groups.length} group${r.groups.length === 1 ? "" : "s"}`;
  return [head, ...r.misses.map((m) => `  ${m.group} | ${m.item} | ${m.kind} ${m.delta > 0 ? "+" : ""}${m.delta}px (at ${m.at}, line ${m.guide})`)].join("\n");
}

/**
 * Runs in the page (page.evaluate): measures the ink of every leaf row (link, button, menu item, option, tab, list item,
 * table row) in each sidebar, header, toolbar, menu, list and table, and returns {@link ProbeRow}s.
 */
export const ALIGN_PROBE_JS = `(() => {
  const GROUPS = "nav, aside, header, table, ul, ol, [role=toolbar], [role=menu], [role=listbox], [role=tablist], [role=navigation]";
  const ROWS = "a, button, li, tr, [role=menuitem], [role=option], [role=tab]";
  const seen = new Map();
  const shown = (el) => { const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return s.visibility !== "hidden" && s.display !== "none" && r.width > 0 && r.height > 0; };
  const name = (el) => el.tagName.toLowerCase() + (typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\\s+/)[0] : "");
  const out = [];
  for (const row of document.querySelectorAll(ROWS)) {
    if (!shown(row) || row.querySelector(ROWS)) continue;
    const box = row.parentElement && row.parentElement.closest(GROUPS);
    if (!box || !shown(box)) continue;
    if (!seen.has(box)) seen.set(box, name(box) + "#" + seen.size);
    const rtl = getComputedStyle(box).direction === "rtl";
    const g = box.getBoundingClientRect();
    const start = (r) => rtl ? g.right - r.right : r.left - g.left;
    const ink = [];
    let icon, label, labelNode, lastNode;
    const walk = (el) => {
      for (const n of el.childNodes) {
        if (n.nodeType === 3) {
          if (!n.nodeValue.trim()) continue;
          const range = document.createRange();
          range.selectNodeContents(n);
          for (const r of range.getClientRects()) if (r.width > 0) { ink.push(r); lastNode = n; if (!label) { label = r; labelNode = n; } }
        } else if (n.nodeType === 1) {
          if (!shown(n)) continue;
          const tag = n.tagName.toLowerCase();
          if (tag === "svg" || tag === "img" || tag === "canvas") { const r = n.getBoundingClientRect(); ink.push(r); lastNode = n; if (!icon) icon = r; }
          else walk(n);
        }
      }
    };
    walk(row);
    if (!ink.length) continue;
    const rb = row.getBoundingClientRect();
    const lead = Math.min(...ink.map(start));
    // Trailing only when the row ends in its own item (a badge, a count, a chevron), not in the label's ragged end.
    const last = ink[ink.length - 1];
    const tail = ink.length > 1 && lastNode !== labelNode ? (rtl ? last.left - g.left : g.right - last.right) : undefined;
    const top = Math.min(...ink.map((r) => r.top)), bottom = Math.max(...ink.map((r) => r.bottom));
    const text = (row.textContent || row.getAttribute("aria-label") || "").trim().replace(/\\s+/g, " ").slice(0, 32);
    out.push({
      group: seen.get(box),
      item: name(row) + (text ? " \\"" + text + "\\"" : ""),
      leading: lead,
      ...(icon ? { icon: start(icon) + icon.width / 2 } : {}),
      ...(label ? { label: start(label) } : {}),
      ...(tail === undefined ? {} : { trailing: tail }),
      vcenter: (top + bottom) / 2 - (rb.top + rb.bottom) / 2,
    });
  }
  return out;
})()`;

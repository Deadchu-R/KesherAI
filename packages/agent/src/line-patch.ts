import { diffLines, structuredPatch, type StructuredPatch } from "diff";

/**
 * The most added plus removed lines the diff searches for. The search costs the square of this on the app's event loop
 * (measured 24.12: a full rewrite of 5,000 lines blocked it for 4 s, of 10,000 for 16 s; 2,000 changes take about
 * 0.3 s). kesherd's agent/diff.rs has the same number: change both together.
 */
export const MAX_DIFF_EDITS = 2000;

/** A text's lines, each with its line break. */
const lines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+/g) ?? [];

/** Everything between the first and the last line that differ, as removed and added: found in one pass. */
function middle(before: string, after: string) {
  const a = lines(before);
  const b = lines(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  return { a, head, tail, removed: a.slice(head, a.length - tail), added: b.slice(head, b.length - tail) };
}

/**
 * The patch from `before` to `after` with 3 lines of context. Past {@link MAX_DIFF_EDITS} the changed stretch is one
 * hunk (all its old lines, then all its new ones) instead of the shortest edit; a new or emptied file reads the same.
 *
 * @param oldName - The old file's name in the header.
 * @param newName - The new file's name.
 * @param before - Old content.
 * @param after - New content.
 * @returns The patch.
 */
export function linePatch(oldName: string, newName: string, before: string, after: string): StructuredPatch {
  const found = structuredPatch(oldName, newName, before, after, "", "", { context: 3, maxEditLength: MAX_DIFF_EDITS });
  if (found) return found;
  const { a, head, tail, removed, added } = middle(before, after);
  const lead = a.slice(Math.max(0, head - 3), head);
  const trail = a.slice(a.length - tail, a.length - tail + 3);
  const marked = (sign: string, part: string[]) =>
    part.flatMap((l) => (l.endsWith("\n") ? [sign + l.slice(0, -1)] : [sign + l, "\\ No newline at end of file"]));
  const start = head - lead.length + 1;
  const hunk = {
    oldStart: start,
    oldLines: lead.length + removed.length + trail.length,
    newStart: start,
    newLines: lead.length + added.length + trail.length,
    lines: [marked(" ", lead), marked("-", removed), marked("+", added), marked(" ", trail)].flat(),
  };
  return { oldFileName: oldName, newFileName: newName, oldHeader: "", newHeader: "", hunks: [hunk] };
}

/**
 * How many lines were added and removed; past {@link MAX_DIFF_EDITS}, those of the whole changed stretch.
 *
 * @param before - Old content.
 * @param after - New content.
 * @returns The two counts.
 */
export function changedLines(before: string, after: string): { added: number; removed: number } {
  const parts = diffLines(before, after, { maxEditLength: MAX_DIFF_EDITS });
  if (!parts) {
    const m = middle(before, after);
    return { added: m.added.length, removed: m.removed.length };
  }
  const count = (kind: "added" | "removed") => parts.filter((p) => p[kind]).reduce((n, p) => n + (p.count ?? 0), 0);
  return { added: count("added"), removed: count("removed") };
}

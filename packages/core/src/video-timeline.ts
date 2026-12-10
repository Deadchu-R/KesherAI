/**
 * Timeline helpers for the video editor's pro editing (Premiere's markers, snapping and Ripple Delete of an In-Out range;
 * CapCut's magnet and markers): markers on the timeline, snapping a moment to the nearest edge, and cutting a range of the
 * edit out and closing the gap. Pure functions (no page, no clock). The page keeps its own copy
 * (plugins/video-editor/ui/timeline.js); a test keeps the two the same.
 *
 * Times are seconds of the edit (as played), not of the source, unless it says "source".
 */
import { sliceKeys, type RampSource } from "./video-ramp.js";

/** One marker: a moment on the timeline with a short name. */
export interface Marker {
  t: number;
  label: string;
}

/** At most this many markers in one edit. */
export const MAX_MARKERS = 200;
/** A marker's name is cut to this many characters. */
export const MAX_LABEL = 40;
/** Two markers closer than this (seconds) are one. */
const SAME = 0.1;
/** A piece of a clip shorter than this much of the source is dropped (the export needs stretches of at least 0.1 s). */
export const MIN_SOURCE = 0.1;

const round3 = (x: number): number => Math.round(x * 1000) / 1000;

/**
 * Safe markers from anything saved or sent: finite times between 0 and a day, names trimmed and cut, sorted by time,
 * markers closer than 0.1 s merged (the later one wins), at most 200.
 *
 * @param given - Untrusted markers (`t`, `label`).
 * @returns The markers in time order.
 */
export function cleanMarkers(given: unknown): Marker[] {
  if (!Array.isArray(given)) return [];
  const out: Marker[] = [];
  for (const g of given.slice(0, MAX_MARKERS * 2) as Array<Record<string, unknown> | null>) {
    const t = g?.t;
    if (typeof t !== "number" || !Number.isFinite(t) || t < 0 || t > 86_400) continue;
    out.push({ t: round3(t), label: typeof g?.label === "string" ? g.label.replace(/\s+/g, " ").trim().slice(0, MAX_LABEL) : "" });
  }
  out.sort((a, b) => a.t - b.t);
  const merged: Marker[] = [];
  for (const m of out) {
    if (merged.length && m.t - merged[merged.length - 1]!.t < SAME) merged[merged.length - 1] = m;
    else merged.push(m);
  }
  return merged.slice(0, MAX_MARKERS);
}

/**
 * The markers with one at `t` (a marker already within 0.1 s is replaced, so its name can be changed).
 *
 * @param markers - A clean list.
 * @param t - Where.
 * @param label - Its name.
 */
export function addMarker(markers: readonly Marker[], t: number, label = ""): Marker[] {
  return cleanMarkers([...markers.filter((m) => Math.abs(m.t - t) >= SAME), { t, label }]);
}

/**
 * The marker at `t` (within 0.1 s), or undefined.
 *
 * @param markers - A clean list.
 * @param t - A moment (s of the edit).
 */
export function markerNear(markers: readonly Marker[], t: number): Marker | undefined {
  return markers.find((m) => Math.abs(m.t - t) < SAME);
}

/**
 * The markers with the name of the one at `t` (within 0.1 s) changed; the name is trimmed and cut to 40 characters, an empty
 * name clears it. No marker there: the list comes back as it was.
 *
 * @param markers - A clean list.
 * @param t - Where the marker is.
 * @param label - Its new name.
 */
export function renameMarker(markers: readonly Marker[], t: number, label: string): Marker[] {
  const at = markerNear(markers, t);
  return at ? cleanMarkers(markers.map((m) => (m === at ? { t: m.t, label } : m))) : [...markers];
}

/**
 * The next (`dir` 1) or previous (-1) marker's time from `t`, or undefined when there is none that way.
 *
 * @param markers - A clean list.
 * @param t - The playhead.
 * @param dir - 1 for forward, -1 for back.
 */
export function stepMarker(markers: readonly Marker[], t: number, dir: 1 | -1): number | undefined {
  const eps = 0.02;
  return dir > 0 ? markers.find((m) => m.t > t + eps)?.t : [...markers].reverse().find((m) => m.t < t - eps)?.t;
}

/**
 * Snaps a moment to the nearest of some points (clip edges, markers, the playhead) when it is within `within` seconds
 * (the page passes about 8 pixels worth), else leaves it as it is.
 *
 * @param t - The moment.
 * @param points - Where it may stick.
 * @param within - How near counts, in seconds.
 * @returns The new moment and the point it stuck to (undefined when it did not).
 */
export function snap(t: number, points: readonly number[], within: number): { t: number; to?: number } {
  let best: number | undefined;
  for (const p of points) if (Number.isFinite(p) && Math.abs(p - t) <= within && (best === undefined || Math.abs(p - t) < Math.abs(best - t))) best = p;
  return best === undefined ? { t } : { t: best, to: best };
}

/** The part of a clip the timeline helpers need (the page's clips and the export's stretches both fit). */
export type TimelineClip = RampSource;

/** A clip's length as played. */
const played = (c: { from: number; to: number; speed?: number }): number => (c.to - c.from) / (c.speed ?? 1);

/** The edit's length: every clip's played length added up. */
export function editLength(clips: ReadonlyArray<{ from: number; to: number; speed?: number }>): number {
  return clips.reduce((t, c) => t + played(c), 0);
}

/**
 * The moments where one clip ends and the next begins, plus the start and the end of the edit: the points a drag sticks to.
 *
 * @param clips - The clips in order.
 */
export function edgeTimes(clips: ReadonlyArray<{ from: number; to: number; speed?: number }>): number[] {
  const out = [0];
  let at = 0;
  for (const c of clips) { at += played(c); out.push(round3(at)); }
  return out;
}

/**
 * Cuts the range `a` to `b` of the edit out of the clips and closes the gap (Premiere's Ripple Delete of an In-Out range,
 * CapCut's delete on a selection): clips inside the range go, clips it touches are shortened (a clip that holds the whole
 * range is split in two), the rest move up. A clip keeps its fields; its keyframe curves are cut and kept in step, and
 * the way in (`into`) stays only on a clip that was not cut at its start. A piece under 0.1 s of the source is dropped.
 *
 * @param clips - The clips in order (each `from`, `to`, optional `speed`).
 * @param a - Start of the range (s of the edit).
 * @param b - End of the range.
 * @param newId - Gives an id to each piece made by splitting (when the clips have ids), or none.
 * @returns The new clips, and how many seconds were removed (0 when the range misses the edit or would remove all of it).
 */
export function rippleDelete<T extends TimelineClip & { id?: number }>(clips: readonly T[], a: number, b: number, newId?: () => number): { clips: T[]; removed: number } {
  const lo = Math.min(a, b), hi = Math.max(a, b), total = editLength(clips);
  if (!(hi - lo > 0.001) || hi <= 0 || lo >= total) return { clips: [...clips], removed: 0 };
  const out: T[] = [];
  let at = 0;
  for (const c of clips) {
    const len = played(c), speed = c.speed ?? 1, start = at, end = at + len;
    at = end;
    if (hi <= start || lo >= end) { out.push(c); continue; }
    // The parts before and after the range, as played inside this clip.
    const head = lo > start ? lo - start : 0, tail = hi < end ? end - hi : 0;
    const piece = (from: number, to: number, ta: number, tb: number, cutStart: boolean): T | undefined => {
      if (to - from < MIN_SOURCE - 1e-9) return undefined;
      const p = { ...c, from: round3(from), to: round3(to) } as T & Record<string, unknown>;
      if (cutStart) delete p.into;
      for (const k of ["opacity", "scale", "x", "y", "cb", "cc", "cs"] as const) if (c[k]?.length) p[k] = sliceKeys(c[k], ta, tb, 1);
      if (newId && c.id !== undefined && out.some((o) => o.id === c.id)) p.id = newId();
      return p;
    };
    const h = head > 0 ? piece(c.from, c.from + head * speed, 0, head, false) : undefined;
    if (h) out.push(h);
    const t = tail > 0 ? piece(c.to - tail * speed, c.to, len - tail, len, true) : undefined;
    if (t) out.push(t);
  }
  if (!out.length) return { clips: [...clips], removed: 0 };
  return { clips: out, removed: round3(total - editLength(out)) };
}

/**
 * The stretches to keep of one video of `seconds` when the listed ranges are cut out (the chat tool's plain case): the
 * gaps between the ranges, each at least 0.1 s, in order.
 *
 * @param seconds - The video's length.
 * @param ranges - Ranges to remove (`start`, `end`), in any order, overlapping allowed.
 * @returns The stretches to keep (`from`, `to`), empty when nothing would be left.
 */
export function keepAround(seconds: number, ranges: ReadonlyArray<{ start: number; end: number }>): Array<{ from: number; to: number }> {
  const cuts = ranges.map((r) => ({ a: Math.max(0, Math.min(r.start, r.end)), b: Math.min(seconds, Math.max(r.start, r.end)) })).filter((r) => r.b - r.a > 0.001).sort((x, y) => x.a - y.a);
  const keep: Array<{ from: number; to: number }> = [];
  let at = 0;
  for (const r of cuts) {
    if (r.a - at >= MIN_SOURCE) keep.push({ from: round3(at), to: round3(r.a) });
    at = Math.max(at, r.b);
  }
  if (seconds - at >= MIN_SOURCE) keep.push({ from: round3(at), to: round3(seconds) });
  return keep;
}

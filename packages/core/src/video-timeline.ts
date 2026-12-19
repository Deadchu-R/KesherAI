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

/** The fields of a clip that are curves in played seconds (cut and kept in step when an edge is trimmed). */
const TRIM_CURVES = ["opacity", "scale", "x", "y", "cb", "cc", "cs"] as const;

/** A copy of a clip with its edges moved by `dFrom` and `dTo` source seconds, its curves cut or held to follow. */
function trimmed<T extends TimelineClip>(c: T, dFrom: number, dTo: number): T {
  const speed = c.speed ?? 1, len = played(c);
  const p = { ...c, from: round3(c.from + dFrom), to: round3(c.to + dTo) } as T & Record<string, unknown>;
  const a = dFrom / speed, b = len + dTo / speed;
  for (const k of TRIM_CURVES) if (c[k]?.length) p[k] = sliceKeys(c[k], a, b, 1);
  return p;
}

/**
 * Drags one edge of a clip (Premiere's ripple trim, CapCut's drag of a clip's end): the start moves later or earlier (the
 * picture that was there is not moved: the clip just begins at another part of the video), the end longer or shorter; the
 * clips after it follow, so there is never a gap. A clip keeps at least 0.1 s of the source and stays inside the file
 * (from 0 to `sourceLen`). Its keyframe curves are cut, or held at their end values where the clip grows.
 *
 * @param clips - The clips in order.
 * @param i - Which clip.
 * @param edge - "start" or "end".
 * @param dt - How far to drag the edge, in seconds as played (positive = to the right).
 * @param sourceLen - The length of the file the clip comes from (`Infinity` for a picture).
 * @returns The new clips and how far the edge really moved (s as played; 0 when it could not).
 */
export function trimEdge<T extends TimelineClip>(clips: readonly T[], i: number, edge: "start" | "end", dt: number, sourceLen: number): { clips: T[]; moved: number } {
  const c = clips[i];
  if (!c || !Number.isFinite(dt)) return { clips: [...clips], moved: 0 };
  const speed = c.speed ?? 1;
  const d = edge === "start"
    ? Math.min(c.to - MIN_SOURCE - c.from, Math.max(-c.from, dt * speed))
    : Math.max(c.from + MIN_SOURCE - c.to, Math.min(sourceLen - c.to, dt * speed));
  if (Math.abs(d) < 0.0005) return { clips: [...clips], moved: 0 };
  const out = clips.map((x, j) => (j === i ? trimmed(x, edge === "start" ? d : 0, edge === "end" ? d : 0) : x));
  return { clips: out, moved: round3(d / speed) };
}

/**
 * Drags the cut between two clips (Premiere's rolling edit): the first clip's end and the second clip's start move together
 * by the same time as played, so the edit's length stays the same. Limited by what both files and the 0.1 s minimum allow.
 *
 * @param clips - The clips in order.
 * @param i - The first clip (the cut is between `i` and `i + 1`).
 * @param dt - How far to drag the cut (s as played; positive = later).
 * @param lens - The source length of the first and of the second clip's file (`Infinity` for a picture).
 * @returns The new clips and how far the cut really moved (0 when it could not).
 */
export function rollEdge<T extends TimelineClip>(clips: readonly T[], i: number, dt: number, lens: readonly [number, number]): { clips: T[]; moved: number } {
  const a = clips[i], b = clips[i + 1];
  if (!a || !b || !Number.isFinite(dt)) return { clips: [...clips], moved: 0 };
  const ka = a.speed ?? 1, kb = b.speed ?? 1;
  // The cut may move as far as both clips allow, as played seconds.
  const lo = Math.max((a.from + MIN_SOURCE - a.to) / ka, -b.from / kb);
  const hi = Math.min((lens[0] - a.to) / ka, (b.to - MIN_SOURCE - b.from) / kb);
  const d = lo > hi ? 0 : Math.min(hi, Math.max(lo, dt));
  if (Math.abs(d) < 0.0005) return { clips: [...clips], moved: 0 };
  const out = clips.map((x, j) => (j === i ? trimmed(x, 0, d * ka) : j === i + 1 ? trimmed(x, d * kb, 0) : x));
  return { clips: out, moved: round3(d) };
}

/** A change to the edit's length that texts, music and other things on the timeline must follow: `gap` = the range `lo`..`hi` was cut out; `open` = `by` seconds were added at `at`. */
export type TimeChange = { kind: "gap"; lo: number; hi: number } | { kind: "open"; at: number; by: number };

/**
 * Where a moment of the edit lands after a change. A moment inside a cut range goes to where the cut closes; a moment at or after an
 * opening moves on by its length (an end exactly at the opening stays: a thing that ended there does not grow).
 *
 * @param t - The moment (s).
 * @param ch - The change.
 * @param isEnd - True for the end of a span (it stays before an opening that starts right there).
 * @returns The new moment (s, never below 0).
 */
export function mapTime(t: number, ch: TimeChange, isEnd = false): number {
  if (ch.kind === "gap") {
    const lo = Math.min(ch.lo, ch.hi), hi = Math.max(ch.lo, ch.hi);
    return round3(Math.max(0, t <= lo ? t : t < hi ? lo : t - (hi - lo)));
  }
  return round3(Math.max(0, (isEnd ? t > ch.at : t >= ch.at) ? t + ch.by : t));
}

/**
 * The change a ripple trim makes: the clip's end moves by `delta` and everything after follows.
 *
 * @param clipEnd - Where the clip ended before the trim (s of the edit).
 * @param delta - How much the clip's length changed (negative = shorter).
 * @returns The change, or undefined when nothing moved.
 */
export function trimChange(clipEnd: number, delta: number): TimeChange | undefined {
  if (!Number.isFinite(clipEnd) || !Number.isFinite(delta) || Math.abs(delta) < 0.0005) return undefined;
  return delta < 0 ? { kind: "gap", lo: clipEnd + delta, hi: clipEnd } : { kind: "open", at: clipEnd, by: delta };
}

/**
 * Moves spans (texts, `start` to `end`) along with a change; one that falls wholly inside a cut range is dropped (`null`).
 *
 * @param spans - The spans (s of the edit).
 * @param ch - The change.
 * @param minLen - A span shorter than this after the change is dropped (default 0.05 s).
 * @returns One result per span, in order: the moved span, or null when nothing of it is left.
 */
export function moveSpans<T extends { start: number; end: number }>(spans: readonly T[], ch: TimeChange, minLen = 0.05): Array<T | null> {
  return spans.map((s) => {
    const start = mapTime(s.start, ch), end = mapTime(s.end, ch, true);
    return end - start < minLen ? null : { ...s, start, end };
  });
}

/** A stretch of the music file left out (seconds into the file), when a deleted range of the edit fell inside the music. */
export interface MusicSkip { from: number; to: number }

/** At most this many cuts in one music track (each is a term of the export's select filter). */
export const MAX_MUSIC_SKIPS = 50;

/**
 * Music cuts from untrusted data (a saved edit, a request): numbers only, each at least 0.01 s, sorted, overlapping and
 * touching ones merged, at most {@link MAX_MUSIC_SKIPS}.
 *
 * @param skips - Anything.
 * @returns Clean cuts, in order.
 */
export function cleanSkips(skips: unknown): MusicSkip[] {
  if (!Array.isArray(skips)) return [];
  const list = skips
    .map((s) => ({ a: Number((s as MusicSkip)?.from), b: Number((s as MusicSkip)?.to) }))
    .filter((s) => Number.isFinite(s.a) && Number.isFinite(s.b))
    .map((s) => ({ from: Math.max(0, Math.min(s.a, s.b)), to: Math.max(0, Math.max(s.a, s.b)) }))
    .filter((s) => s.to - s.from >= 0.01)
    .sort((x, y) => x.from - y.from);
  const out: MusicSkip[] = [];
  for (const s of list) {
    const last = out[out.length - 1];
    if (last && s.from <= last.to) last.to = Math.max(last.to, s.to);
    else out.push({ ...s });
  }
  return out.slice(0, MAX_MUSIC_SKIPS).map((s) => ({ from: round3(s.from), to: round3(s.to) }));
}

/**
 * Where in the music file a moment of the music as it plays is, once its cuts are left out: `rel` seconds after the
 * music starts is the file's `rel` plus every cut before it.
 *
 * @param rel - Seconds since the music started on the timeline.
 * @param skips - Its cuts ({@link cleanSkips}).
 * @returns Seconds into the file.
 */
export function musicFileTime(rel: number, skips: readonly MusicSkip[]): number {
  let f = Math.max(0, rel);
  for (const s of skips) if (f >= s.from) f += s.to - s.from; else break;
  return f;
}

/**
 * The music's cuts after a range of the edit is deleted (Premiere cuts every track in a ripple delete): the part of the
 * music that played in [`lo`, `hi`) of the timeline is cut out of it too, so what comes after stays in time with the
 * picture. Nothing changes when the range is wholly before the music's start (its start moves instead) or after its end.
 *
 * @param skips - Its cuts now.
 * @param start - Where the music starts on the timeline (before the delete).
 * @param playLen - How long it plays now (the file's length less its cuts).
 * @param lo - The deleted range's start.
 * @param hi - Its end.
 * @returns The new cuts.
 */
export function addMusicSkip(skips: readonly MusicSkip[], start: number, playLen: number, lo: number, hi: number): MusicSkip[] {
  const a = Math.max(0, Math.min(lo, hi) - start), b = Math.min(playLen, Math.max(lo, hi) - start);
  if (b - a < 0.01) return cleanSkips(skips);
  return cleanSkips([...skips, { from: musicFileTime(a, skips), to: musicFileTime(b, skips) }]);
}

/**
 * How long the music plays once its cuts are left out.
 *
 * @param duration - The file's length.
 * @param skips - Its cuts.
 * @returns Seconds, never below 0.
 */
export function musicPlayLen(duration: number, skips: readonly MusicSkip[]): number {
  return Math.max(0, duration - skips.reduce((t, s) => t + Math.max(0, Math.min(s.to, duration) - Math.min(s.from, duration)), 0));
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

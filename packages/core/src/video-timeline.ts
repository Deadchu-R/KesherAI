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
      for (const k of ["opacity", "scale", "x", "y", "cb", "cc", "cs", "kz", "kx", "ky"] as const) if (c[k]?.length) p[k] = sliceKeys(c[k], ta, tb, 1);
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
const TRIM_CURVES = ["opacity", "scale", "x", "y", "cb", "cc", "cs", "kz", "kx", "ky"] as const;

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

/**
 * Slip edit: the clip keeps its place and length on the timeline, but shows another part of its file (both source in and
 * out move by the same time). Limited by the file (0 to `sourceLen`). The input is not changed.
 *
 * @param clips - The clips in order.
 * @param i - Which clip.
 * @param dt - How far to slip, in seconds as played (positive = later in the file).
 * @param sourceLen - The length of the clip's file (`Infinity` for a picture).
 * @returns The new clips and how far the source really moved (s as played; 0 when it could not).
 */
export function slipClip<T extends TimelineClip>(clips: readonly T[], i: number, dt: number, sourceLen: number): { clips: T[]; moved: number } {
  const c = clips[i];
  if (!c || !Number.isFinite(dt)) return { clips: [...clips], moved: 0 };
  const speed = c.speed ?? 1;
  const d = Math.min(sourceLen - c.to, Math.max(-c.from, dt * speed));
  if (Math.abs(d) < 0.0005) return { clips: [...clips], moved: 0 };
  // Same place and length: the curves stay as they are.
  const out = clips.map((x, j) => (j === i ? { ...x, from: round3(x.from + d), to: round3(x.to + d) } : x));
  return { clips: out, moved: round3(d / speed) };
}

/**
 * Slide edit: the clip moves along the track with its content unchanged; the end of the clip before it and the start of
 * the clip after it trim by the same time, so the track stays gap-free and the edit's length the same. Needs both
 * neighbours. Neighbours keep at least 0.1 s of source and stay inside their files. The input is not changed.
 *
 * @param clips - The clips in order.
 * @param i - Which clip slides.
 * @param dt - How far to slide (s as played; positive = later).
 * @param lens - The source length of the previous and of the next clip's file (`Infinity` for a picture).
 * @returns The new clips and how far the clip really moved (0 when it could not).
 */
export function slideClip<T extends TimelineClip>(clips: readonly T[], i: number, dt: number, lens: readonly [number, number]): { clips: T[]; moved: number } {
  const a = clips[i - 1], b = clips[i + 1];
  if (!clips[i] || !a || !b || !Number.isFinite(dt)) return { clips: [...clips], moved: 0 };
  const ka = a.speed ?? 1, kb = b.speed ?? 1;
  const lo = Math.max((a.from + MIN_SOURCE - a.to) / ka, -b.from / kb);
  const hi = Math.min((lens[0] - a.to) / ka, (b.to - MIN_SOURCE - b.from) / kb);
  const d = lo > hi ? 0 : Math.min(hi, Math.max(lo, dt));
  if (Math.abs(d) < 0.0005) return { clips: [...clips], moved: 0 };
  const out = clips.map((x, j) => (j === i - 1 ? trimmed(x, 0, d * ka) : j === i + 1 ? trimmed(x, d * kb, 0) : x));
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

/**
 * Moves markers along with a change (Premiere's ripple sequence markers); one inside a cut range is dropped.
 *
 * @param markers - A clean list.
 * @param ch - The change.
 * @returns The markers in time order.
 */
export function moveMarkers(markers: readonly Marker[], ch: TimeChange): Marker[] {
  const lo = ch.kind === "gap" ? Math.min(ch.lo, ch.hi) : 0, hi = ch.kind === "gap" ? Math.max(ch.lo, ch.hi) : 0;
  return cleanMarkers(markers.filter((m) => ch.kind !== "gap" || m.t <= lo || m.t >= hi).map((m) => ({ t: mapTime(m.t, ch), label: m.label })));
}

/**
 * The numbers shown while a clip's end is dragged: each touched clip's length now and how much it changed.
 *
 * @param was - The length before the drag (s).
 * @param now - The length now (s).
 * @returns `len` ("3.2") and `delta` ("+0.5", "−0.8", "0.0"), one decimal.
 */
export function trimReadout(was: number, now: number): { len: string; delta: string } {
  const d = Math.round((now - was) * 10) / 10;
  return { len: now.toFixed(1), delta: d === 0 ? "0.0" : `${d > 0 ? "+" : "−"}${Math.abs(d).toFixed(1)}` };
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

/** Stretches cut out of a music file: [from, to] in the file's seconds, in order, not touching. */
export type MusicCuts = ReadonlyArray<readonly [number, number]>;

/**
 * Where `rel` seconds of the music as heard is in its file.
 *
 * @param cuts - What was cut out of it.
 * @param rel - Seconds since the music started.
 */
export function musicSource(cuts: MusicCuts | undefined, rel: number): number {
  let s = rel;
  for (const [a, b] of cuts ?? []) if (s >= a) s += b - a;
  return round3(s);
}

/**
 * The cuts after the edit's range `lo`..`hi` is deleted under music that starts at `start` (Premiere's Ripple Delete with
 * the audio track targeted): the music that sounded in the range goes too, so what follows it comes right after.
 *
 * @param cuts - The cuts so far.
 * @param start - Where the music starts in the edit, before the delete.
 * @param duration - The music file's length.
 * @param lo - The range's start (s of the edit).
 * @param hi - The range's end.
 * @returns The new cuts (the same ones when the range misses the music).
 */
export function cutMusic(cuts: MusicCuts | undefined, start: number, duration: number, lo: number, hi: number): Array<[number, number]> {
  const from = Math.max(lo, start) - start, to = hi - start;
  const old = (cuts ?? []).map(([a, b]): [number, number] => [a, b]);
  if (!(to - from > 0.001)) return old;
  const a = musicSource(old, from), b = Math.min(duration, musicSource(old, to));
  if (!(b - a > 0.001)) return old;
  const out: Array<[number, number]> = [];
  for (const [x, y] of [...old, [a, b] as [number, number]].sort((p, q) => p[0] - q[0])) {
    const last = out[out.length - 1];
    if (last && x <= last[1] + 0.001) last[1] = Math.max(last[1], y);
    else out.push([x, y]);
  }
  return out;
}

/** A major (labelled) ruler tick: its time and its label. */
export interface RulerTick { t: number; label: string }

/** Steps a ruler may use (seconds) and how each splits into minor ticks, largest split first; frame steps are added per frame rate. */
const RULER_STEPS: ReadonlyArray<readonly [number, readonly number[]]> = [[1, [5, 2]], [2, [2]], [5, [5]], [10, [5, 2]], [15, [3]], [30, [3]], [60, [6, 2]], [120, [2]], [300, [5]], [600, [5, 2]], [900, [3]], [1800, [3]], [3600, [6, 2]], [7200, [2]]];

/** A ruler label: frames below one second's step ("3s12f"), else m:ss or h:mm:ss. */
function rulerLabel(t: number, step: number, fps: number): string {
  const nominal = Math.max(1, Math.round(fps)), f = Math.round(t * fps);
  if (step < 1) {
    const s = Math.floor(f / nominal), ff = f % nominal;
    return ff === 0 ? `${s}s` : `${s}s${ff}f`;
  }
  const total = Math.round(t), h = Math.floor(total / 3600), m = Math.floor(total / 60) % 60, s = total % 60;
  const two = (n: number): string => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/**
 * Ruler ticks for the seconds start..end shown at `pps` pixels per second and `fps` frames a second: frames at deep zoom,
 * then seconds, then minutes. Labelled (major) ticks are never closer than `minGap` pixels nor than their widest label
 * (6 px a character), minor ticks never closer than `minMinor` pixels. A tick's place is (t - start) * pps.
 *
 * @param pps - Pixels per second.
 * @param start - First visible second.
 * @param end - Last visible second.
 * @param fps - Frames per second.
 * @param minGap - Least pixels between labelled ticks.
 * @param minMinor - Least pixels between minor ticks.
 */
export function rulerTicks(pps: number, start: number, end: number, fps: number, minGap = 64, minMinor = 8): { step: number; major: RulerTick[]; minor: number[] } {
  const out: { step: number; major: RulerTick[]; minor: number[] } = { step: 0, major: [], minor: [] };
  if (!(pps > 0) || !(end > start) || !(fps > 0) || !Number.isFinite(start + end)) return out;
  const nominal = Math.max(1, Math.round(fps));
  const cands: Array<{ step: number; divs: readonly number[] }> = [];
  for (const k of [1, 2, 5, 10]) if (k < nominal) cands.push({ step: k / fps, divs: k === 1 ? [] : k === 2 ? [2] : k === 5 ? [5] : [5, 2] });
  for (const [s, d] of RULER_STEPS) cands.push({ step: s, divs: d });
  const ticksFor = (step: number): RulerTick[] => {
    const list: RulerTick[] = [];
    for (let i = Math.ceil(start / step - 1e-9), last = Math.floor(end / step + 1e-9); i <= last && list.length < 2000; i++) {
      const t = Math.round(i * step * 1e6) / 1e6;
      list.push({ t, label: rulerLabel(t, step, fps) });
    }
    return list;
  };
  let pick = cands[cands.length - 1]!;
  for (const c of cands) {
    const need = Math.max(minGap, 6 * Math.max(...ticksFor(c.step).map((k) => k.label.length), 1) + 8);
    if (c.step * pps >= need) { pick = c; break; }
  }
  out.step = pick.step;
  out.major = ticksFor(pick.step);
  const div = pick.divs.find((d) => pick.step / d * pps >= minMinor);
  if (div) {
    const ms = pick.step / div;
    for (let j = Math.ceil(start / ms - 1e-9), last = Math.floor(end / ms + 1e-9); j <= last && out.minor.length < 8000; j++) {
      if (j % div !== 0) out.minor.push(Math.round(j * ms * 1e6) / 1e6);
    }
  }
  return out;
}

/**
 * Safe cuts from what a page sends: pairs of finite times in order and apart, at most 100.
 *
 * @param given - Untrusted pairs.
 */
export function cleanMusicCuts(given: unknown): Array<[number, number]> {
  if (!Array.isArray(given)) return [];
  const out: Array<[number, number]> = [];
  for (const g of given.slice(0, 100) as unknown[]) {
    const a = Number(Array.isArray(g) ? g[0] : NaN), b = Number(Array.isArray(g) ? g[1] : NaN);
    if (Number.isFinite(a) && Number.isFinite(b) && a >= (out[out.length - 1]?.[1] ?? 0) && b - a > 0.001 && b <= 86_400) out.push([a, b]);
  }
  return out;
}

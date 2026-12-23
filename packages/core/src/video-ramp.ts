/**
 * Speed ramps for the video editor (CapCut's "Curve" speed, Premiere's time remapping, DaVinci's Retime Curve): the
 * speed of one stretch of the source changes smoothly (slow motion that eases in and out, a hero moment, a speed-up).
 *
 * FFmpeg's export already plays every stretch at one constant speed (`Segment.speed`), so a ramp is made of that: the
 * stretch is cut into a few short pieces, each at the speed the curve has there. Nothing new is needed in the export,
 * the timeline, the player or the transcript: after a ramp the clip simply is several clips. The page keeps its own
 * copy of the maths (plugins/video-editor/ui/ramp.js); a test keeps the two the same.
 *
 * A ramp curve is a list of keys on the stretch as a share of the source (`t` 0 = its start, 1 = its end) with the
 * speed `v` (0.25 to 4) there; `ease` is as in keyframes.ts.
 */
import { keyValueAt, type Keyframe } from "./keyframes.js";

/** The lowest and highest speed a stretch may have (the same limits as `Segment.speed`). */
export const RAMP_SPEED = { min: 0.25, max: 4 } as const;
/** At most this many pieces a ramp is cut into (each piece is a stretch in the export, at most 400 of those). */
export const MAX_RAMP_PIECES = 24;
/** A piece is never shorter than this much of the source (seconds): the export refuses shorter stretches. */
export const MIN_PIECE = 0.1;

/** A ready-made curve: its id, the Hebrew and English name, and its keys over the stretch (0 to 1). */
export interface RampPreset {
  id: string;
  he: string;
  en: string;
  keys: readonly Keyframe[];
}

/** The ready-made ramps (the shapes CapCut and Premiere offer most: slow-down, speed-up, hero and bullet time). */
export const RAMP_PRESETS: readonly RampPreset[] = [
  { id: "slowdown", he: "האטה", en: "Slow down", keys: [{ t: 0, v: 1, ease: "ease" }, { t: 1, v: 0.25 }] },
  { id: "speedup", he: "האצה", en: "Speed up", keys: [{ t: 0, v: 0.5, ease: "ease" }, { t: 1, v: 3 }] },
  { id: "hero", he: "רגע גיבור", en: "Hero moment", keys: [{ t: 0, v: 1, ease: "ease" }, { t: 0.35, v: 1, ease: "ease" }, { t: 0.5, v: 0.3, ease: "ease" }, { t: 0.65, v: 1, ease: "ease" }, { t: 1, v: 1 }] },
  { id: "bullet", he: "זמן קליעה", en: "Bullet time", keys: [{ t: 0, v: 1.5, ease: "ease" }, { t: 0.3, v: 1.5, ease: "ease" }, { t: 0.45, v: 0.25 }, { t: 0.55, v: 0.25, ease: "ease" }, { t: 0.7, v: 1.5, ease: "ease" }, { t: 1, v: 1.5 }] },
];

/** Two keys closer than this (seconds) are one key (as in keyframes.ts). */
const SAME = 0.04;
const round3 = (x: number): number => Math.round(x * 1000) / 1000;
const round2 = (x: number): number => Math.round(x * 100) / 100;
const clampSpeed = (v: number): number => Math.min(RAMP_SPEED.max, Math.max(RAMP_SPEED.min, v));

/**
 * The speed of a curve at `u` (0 to 1 of the stretch), kept between 0.25 and 4.
 *
 * @param keys - The curve (keys at 0 to 1).
 * @param u - Where in the stretch.
 */
export function speedAt(keys: readonly Keyframe[], u: number): number {
  return clampSpeed(keyValueAt(keys, Math.min(1, Math.max(0, u)), 1));
}

/**
 * Safe ramp keys from anything sent: finite, `t` kept in 0 to 1, speed in 0.25 to 4, sorted, at most 16 keys; a curve
 * with a single speed, or fewer than two keys, is not a ramp (empty).
 *
 * @param given - Untrusted keys (`t`, `v`, `ease`).
 * @returns The keys, or an empty list.
 */
export function cleanRamp(given: unknown): Keyframe[] {
  if (!Array.isArray(given)) return [];
  const keys: Keyframe[] = [];
  for (const g of given.slice(0, 64) as Array<Record<string, unknown> | null>) {
    const t = g?.t, v = g?.v;
    if (typeof t !== "number" || typeof v !== "number" || !Number.isFinite(t) || !Number.isFinite(v) || t < 0 || t > 1) continue;
    const k: Keyframe = { t: round3(t), v: round2(clampSpeed(v)) };
    if (g?.ease === "ease" || g?.ease === "hold") k.ease = g.ease;
    keys.push(k);
  }
  keys.sort((a, b) => a.t - b.t);
  const out = keys.filter((k, i) => i === 0 || k.t - keys[i - 1]!.t >= 0.01).slice(0, 16);
  return out.length >= 2 && out.some((k) => k.v !== out[0]!.v) ? out : [];
}

/** One piece of a ramped stretch: a stretch of the source and the constant speed it plays at. */
export interface RampPiece {
  from: number;
  to: number;
  speed: number;
}

/**
 * Cuts the stretch `from` to `to` (source seconds) into pieces of about equal length as played, each at the curve's
 * speed in its middle. The pieces join exactly (each starts where the one before ended), none is shorter than
 * {@link MIN_PIECE}, and there are at most {@link MAX_RAMP_PIECES}. A stretch too short for two pieces is one piece at
 * the average speed. The curve is checked first, so junk gives one piece at normal speed.
 *
 * @param from - Start of the stretch in the source (s).
 * @param to - End of the stretch (s).
 * @param ramp - The curve (keys at 0 to 1); see {@link cleanRamp}.
 * @returns The pieces in order.
 */
export function rampPieces(from: number, to: number, ramp: unknown): RampPiece[] {
  const keys = cleanRamp(ramp), span = to - from;
  if (!(span > 0)) return [];
  if (!keys.length) return [{ from: round3(from), to: round3(to), speed: 1 }];
  // The time the stretch takes as played up to each point of it (a fine sum), so the cuts fall at equal played times.
  const N = 240, played: number[] = [0];
  for (let i = 0; i < N; i++) played.push(played[i]! + span / N / speedAt(keys, (i + 0.5) / N));
  const total = played[N]!;
  const at = (target: number): number => {
    // The source position (0 to 1) where the played time reaches `target` (a binary search over the sum).
    let lo = 0, hi = N;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (played[m]! <= target) lo = m; else hi = m; }
    const seg = played[hi]! - played[lo]!;
    return (lo + (seg > 0 ? (target - played[lo]!) / seg : 0)) / N;
  };
  for (let n = Math.min(MAX_RAMP_PIECES, Math.floor(span / MIN_PIECE)); n >= 1; n--) {
    const cuts = [0, ...Array.from({ length: n - 1 }, (_, i) => at((total * (i + 1)) / n)), 1].map((u, i, a) => (i === 0 ? from : i === a.length - 1 ? to : round3(from + span * u)));
    if (cuts.some((c, i) => i > 0 && c - cuts[i - 1]! < MIN_PIECE - 1e-9)) continue;
    return cuts.slice(1).map((end, i) => {
      const a = cuts[i]!, mid = (a + end) / 2;
      // A single piece gets the average speed (source length over played length), so the clip keeps its length.
      return { from: round3(a), to: round3(end), speed: round2(clampSpeed(n === 1 ? span / total : speedAt(keys, (mid - from) / span))) };
    });
  }
  return [{ from: round3(from), to: round3(to), speed: round2(clampSpeed(span / total)) }];
}

/** How long the pieces last as played (seconds). */
export function piecesDuration(pieces: readonly RampPiece[]): number {
  return pieces.reduce((t, p) => t + (p.to - p.from) / p.speed, 0);
}

/**
 * The part of a keyframe curve (seconds as played) between `a` and `b`, moved to start at 0 and stretched by `scale`
 * (the piece plays at another speed than the clip did). The curve's value at both ends is kept as a key, so the look
 * does not jump at the cut. A curve with no keys stays empty.
 *
 * @param keys - A clean curve.
 * @param a - Start (s as played before the ramp).
 * @param b - End.
 * @param scale - New played length over the old one (1 = the same).
 */
export function sliceKeys(keys: readonly Keyframe[] | undefined, a: number, b: number, scale = 1): Keyframe[] {
  if (!keys?.length) return [];
  // As the page's keyframes.js `slice`: keys closer than 0.04 s to an edge are the edge's; the first edge keeps the ease of a key right there.
  const inside = keys.filter((k) => k.t > a + SAME && k.t < b - SAME).map((k) => ({ ...k, t: round3((k.t - a) * scale) }));
  const at = keys.find((k) => Math.abs(k.t - a) < SAME);
  const first: Keyframe = { t: 0, v: round3(keyValueAt(keys, a, 1)), ...(at?.ease ? { ease: at.ease } : {}) };
  const last: Keyframe = { t: round3((b - a) * scale), v: round3(keyValueAt(keys, b, 1)) };
  return [first, ...inside, last];
}

/** The fields of a stretch that are curves in played seconds. */
const CURVES = ["opacity", "scale", "x", "y", "cb", "cc", "cs", "kz", "kx", "ky"] as const;

/** The part of a stretch that a ramp needs (the export's `Segment` has more fields; they are carried along). */
export interface RampSource {
  from: number;
  to: number;
  speed?: number;
  into?: unknown;
  opacity?: Keyframe[];
  scale?: Keyframe[];
  x?: Keyframe[];
  y?: Keyframe[];
  cb?: Keyframe[];
  cc?: Keyframe[];
  cs?: Keyframe[];
  kz?: Keyframe[];
  kx?: Keyframe[];
  ky?: Keyframe[];
}

/**
 * A stretch ramped by a curve, as the plain stretches the export plays: the same fields (volume, colour, voice, ...)
 * on every piece, the way in (`into`) only on the first, and each keyframe curve cut and stretched to its piece.
 *
 * @param seg - The stretch (its own constant `speed` is replaced by the pieces' speeds).
 * @param ramp - The curve (keys at 0 to 1), or a preset id.
 * @returns The stretches, in order (the stretch itself when the curve is not a ramp).
 */
export function rampSegments<T extends RampSource>(seg: T, ramp: unknown): T[] {
  const keys = typeof ramp === "string" ? cleanRamp(RAMP_PRESETS.find((p) => p.id === ramp)?.keys) : cleanRamp(ramp);
  if (!keys.length) return [seg];
  const base = seg.speed ?? 1;
  const pieces = rampPieces(seg.from, seg.to, keys);
  return pieces.map((p, i) => {
    // The old played time of this piece (at the stretch's own speed) and its new one.
    const oldA = (p.from - seg.from) / base, oldB = (p.to - seg.from) / base, newLen = (p.to - p.from) / p.speed;
    const piece = { ...seg, from: p.from, to: p.to, speed: p.speed } as RampSource & Record<string, unknown>;
    if (p.speed === 1) delete piece.speed;
    if (i > 0) delete piece.into;
    for (const c of CURVES) if (seg[c]?.length) piece[c] = sliceKeys(seg[c], oldA, oldB, newLen / (oldB - oldA));
    return piece as unknown as T;
  });
}

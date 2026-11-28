import { useEffect, useRef, useState } from "react";
import { clockText, type Marks, type PrepInfo } from "./media-surface";
import { soundLength, type Piece } from "./media-sound";
import { fitPps, snap, tickStep, timeToX, xToTime, zoomBy, type View } from "./media-timeline";

/*
 * The sound mode's timeline (design PhoneMediaEditorSound): ONE Canvas 2D with the ruler, a tall waveform of the RESULT
 * (the pieces of `soundLayout` read from the PC's peaks), the selected range with two handles and the fixed centre
 * playhead. Drag scrubs, pinch zooms, double-tap fits, a handle of the selection moves it (snapping to the ends and
 * the playhead, with a haptic tick). The time axis is left to right, in Hebrew too.
 */

const RULER = 22;
const WAVE_Y = 28;
const WAVE_H = 84;
/** The canvas' height in CSS px. */
export const SOUND_TIMELINE_H = WAVE_Y + WAVE_H + 8;
const HANDLE_HIT = 22;
const MIN_SEL = 0.1;

/** What the sound timeline shows and tells its owner. */
export interface SoundTimelineProps {
  pieces: readonly Piece[];
  /** The PC's peaks of the source and how they are laid out. */
  peaks?: Uint8Array | undefined;
  info: PrepInfo;
  /** The playhead, in result seconds. */
  at: number;
  pps: number;
  sel?: Marks | undefined;
  label: string;
  onSeek: (t: number) => void;
  onZoom: (pps: number) => void;
  /** A handle moved the selection. */
  onSel: (m: Marks) => void;
}

type Drag = { kind: "pan"; x: number; t: number; moved: boolean } | { kind: "handle"; side: "start" | "end"; hit?: number | undefined } | { kind: "pinch"; d: number; pps: number };

const tick = (): void => void navigator.vibrate?.(8);

/**
 * Draws the waveform of the result and handles its gestures.
 *
 * @param p - See {@link SoundTimelineProps}.
 */
export function SoundTimeline(p: SoundTimelineProps) {
  const box = useRef<HTMLDivElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const drag = useRef<Drag | undefined>(undefined);
  const lastTap = useRef({ at: 0, x: 0 });
  const latest = useRef(p);
  latest.current = p;
  const total = soundLength(p.pieces);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const c = cv.current;
    if (!c || !width) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    c.width = Math.round(width * dpr);
    c.height = Math.round(SOUND_TIMELINE_H * dpr);
    const g = c.getContext("2d");
    if (!g) return;
    g.scale(dpr, dpr);
    const css = getComputedStyle(c);
    const accent = css.getPropertyValue("--accent").trim() || "#98a3ff";
    const dim = css.getPropertyValue("--muted").trim() || "#94949c";
    const panel = css.getPropertyValue("--panel-2").trim() || "#1f1f22";
    const text = css.getPropertyValue("--text").trim() || "#ededee";
    const v: View = { pps: p.pps, width };
    const x = (t: number): number => timeToX(v, p.at, t);
    g.font = "11px system-ui, sans-serif";
    g.textBaseline = "middle";
    g.fillStyle = dim;
    g.strokeStyle = dim;
    g.lineWidth = 1;
    const step = tickStep(p.pps);
    for (let t = Math.max(0, Math.floor(xToTime(v, p.at, 0) / step) * step); x(t) < width + 40; t += step) {
      const px = Math.round(x(t)) + 0.5;
      g.beginPath();
      g.moveTo(px, RULER - 7);
      g.lineTo(px, RULER);
      g.stroke();
      g.fillText(clockText(t), px + 3, 9);
    }
    // The result's body, then its waveform piece by piece (a silent piece stays flat).
    g.fillStyle = panel;
    g.fillRect(x(0), WAVE_Y, x(total) - x(0), WAVE_H);
    const mid = WAVE_Y + WAVE_H / 2;
    g.fillStyle = accent;
    g.globalAlpha = 0.9;
    const pk = p.info.peaks;
    if (p.peaks && pk) {
      const perSec = pk.rate / pk.perColumn;
      for (const piece of p.pieces) {
        if (piece.silent) continue;
        for (let px = Math.max(0, Math.floor(x(piece.at))); px < Math.min(width, x(piece.at + piece.len)); px += 2) {
          const a = piece.from + ((px - x(piece.at)) / p.pps) * piece.speed;
          const i0 = Math.max(0, Math.floor(a * perSec)), i1 = Math.min(pk.columns, Math.max(i0 + 1, Math.ceil((a + (2 / p.pps) * piece.speed) * perSec)));
          let lo = 255, hi = 0;
          for (let k = i0; k < i1; k++) {
            lo = Math.min(lo, p.peaks[k * 2]!);
            hi = Math.max(hi, p.peaks[k * 2 + 1]!);
          }
          if (hi < lo) continue;
          const top = mid - (Math.max(0, hi - 128) / 128) * (WAVE_H / 2);
          const bot = mid + (Math.max(0, 128 - lo) / 128) * (WAVE_H / 2);
          g.fillRect(px, top, 1.4, Math.max(1.5, bot - top));
        }
      }
    }
    g.globalAlpha = 1;
    // The selection and its handles.
    if (p.sel) {
      const [x0, x1] = [x(p.sel.start), x(p.sel.end)];
      g.fillStyle = accent;
      g.globalAlpha = 0.25;
      g.fillRect(x0, WAVE_Y, x1 - x0, WAVE_H);
      g.globalAlpha = 1;
      for (const hx of [x0, x1 - 8]) {
        g.beginPath();
        g.roundRect(hx, WAVE_Y + 10, 8, WAVE_H - 20, 3);
        g.fill();
      }
    }
    g.fillStyle = text;
    g.fillRect(width / 2 - 1, RULER - 4, 2, SOUND_TIMELINE_H - RULER + 4);
    g.beginPath();
    g.moveTo(width / 2 - 6, RULER - 10);
    g.lineTo(width / 2 + 6, RULER - 10);
    g.lineTo(width / 2, RULER - 2);
    g.fill();
  }, [p.pieces, p.at, p.pps, p.sel, p.peaks, p.info, width, total]);

  const local = (e: React.PointerEvent): { x: number; y: number } => {
    const r = box.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const onDown = (e: React.PointerEvent): void => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = local(e);
    pointers.current.set(e.pointerId, pt);
    const q = latest.current;
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      drag.current = { kind: "pinch", d: Math.hypot(a!.x - b!.x, a!.y - b!.y) || 1, pps: q.pps };
      return;
    }
    const v: View = { pps: q.pps, width };
    if (q.sel) {
      const d0 = Math.abs(pt.x - timeToX(v, q.at, q.sel.start)), d1 = Math.abs(pt.x - timeToX(v, q.at, q.sel.end));
      if (Math.min(d0, d1) <= HANDLE_HIT) {
        drag.current = { kind: "handle", side: d0 <= d1 ? "start" : "end" };
        return;
      }
    }
    drag.current = { kind: "pan", x: pt.x, t: q.at, moved: false };
  };

  const onMove = (e: React.PointerEvent): void => {
    if (!pointers.current.has(e.pointerId)) return;
    const pt = local(e);
    pointers.current.set(e.pointerId, pt);
    const d = drag.current;
    const q = latest.current;
    if (!d) return;
    if (d.kind === "pinch" && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      q.onZoom(zoomBy(d.pps, (Math.hypot(a!.x - b!.x, a!.y - b!.y) || 1) / d.d));
    } else if (d.kind === "pan") {
      if (Math.abs(pt.x - d.x) > 6) d.moved = true;
      if (d.moved) q.onSeek(Math.min(total, Math.max(0, d.t - (pt.x - d.x) / q.pps)));
    } else if (d.kind === "handle" && q.sel) {
      const s = snap(xToTime({ pps: q.pps, width }, q.at, pt.x), [0, total, q.at], q.pps);
      if (s.hit !== undefined && s.hit !== d.hit) tick();
      d.hit = s.hit;
      const t = Math.min(total, Math.max(0, s.t));
      q.onSel(d.side === "start" ? { start: Math.round(Math.min(t, q.sel.end - MIN_SEL) * 100) / 100, end: q.sel.end } : { start: q.sel.start, end: Math.round(Math.max(t, q.sel.start + MIN_SEL) * 100) / 100 });
    }
  };

  const onUp = (e: React.PointerEvent): void => {
    const pt = local(e);
    pointers.current.delete(e.pointerId);
    const d = drag.current;
    const q = latest.current;
    if (!d) return;
    if (d.kind === "pinch") {
      if (pointers.current.size < 2) drag.current = undefined;
      return;
    }
    drag.current = undefined;
    if (d.kind === "pan" && !d.moved) {
      // A tap: twice quickly fits the whole sound; once puts the playhead there.
      const now = Date.now();
      if (now - lastTap.current.at < 320 && Math.abs(pt.x - lastTap.current.x) < 24) {
        lastTap.current = { at: 0, x: 0 };
        q.onZoom(fitPps(total, width));
        q.onSeek(total / 2);
        return;
      }
      lastTap.current = { at: now, x: pt.x };
      q.onSeek(Math.min(total, Math.max(0, xToTime({ pps: q.pps, width }, q.at, pt.x))));
    }
  };

  return (
    <div ref={box} className="me-timeline" dir="ltr" role="group" aria-label={p.label} style={{ height: SOUND_TIMELINE_H }} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
      <canvas ref={cv} style={{ width: "100%", height: SOUND_TIMELINE_H }} />
    </div>
  );
}

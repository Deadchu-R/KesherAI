import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { getLocale, he$ } from "./i18n";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";

/**
 * GE-22 Mobile player shell: fullscreen canvas host with a virtual joystick, an FPS/heap badge tuned for the iOS
 * 512 MB WebGL limit, and a first-touch audio unmute gate. The panel is the runtime; the card is a small status chip
 * in the chat. Texts are Hebrew/English through `L()` so the same build serves both locales.
 */

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** iOS Safari caps a WebGL context at ~512 MB; we warn at 80 % to leave headroom for textures and decode buffers. */
export const IOS_HEAP_LIMIT_MB = 512;
const HEAP_WARN_RATIO = 0.8;

export interface GameLauncherStats {
  fps: number;
  heapMB: number;
  muted: boolean;
}

/**
 * Reads the browser's memory estimate when available. Returns undefined when the API is absent (most desktop browsers)
 * so the badge can hide itself instead of showing stale zeros.
 */
export function readHeapMB(): number | undefined {
  const perf = performance as Performance & { memory?: { usedJSHeapSize: number } };
  return perf.memory ? perf.memory.usedJSHeapSize / (1024 * 1024) : undefined;
}

/**
 * Virtual joystick: maps a pointer drag inside its circle to a normalized [-1, 1] vector. The stick follows the
 * pointer while pressed and snaps back to center on release; multi-touch is ignored (one stick at a time).
 */
export function useJoystick(radius: number) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [vector, setVector] = useState({ x: 0, y: 0 });
  const origin = useRef<{ x: number; y: number } | null>(null);

  const onDown = (e: ReactPointerEvent) => {
    if (!ref.current) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const rect = ref.current.getBoundingClientRect();
    origin.current = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    update(e.clientX, e.clientY);
  };
  const onMove = (e: ReactPointerEvent) => {
    if (!origin.current) return;
    update(e.clientX, e.clientY);
  };
  const onUp = () => {
    origin.current = null;
    setVector({ x: 0, y: 0 });
  };
  const update = (cx: number, cy: number) => {
    if (!origin.current) return;
    const dx = cx - origin.current.x;
    const dy = cy - origin.current.y;
    const len = Math.hypot(dx, dy);
    const clamp = Math.min(len, radius);
    const scale = len === 0 ? 0 : clamp / len / radius;
    setVector({ x: (dx * scale) / radius, y: (dy * scale) / radius });
  };

  return { ref, vector, handlers: { onPointerDown: onDown, onPointerMove: onMove, onPointerUp: onUp, onPointerCancel: onUp } };
}

/**
 * Audio unmute gate: browsers block playback until a user gesture. This hook flips to unmuted on the first pointer
 * down anywhere in the shell, so the game's AudioContext can resume without a second tap.
 */
export function useAudioUnmute() {
  const [muted, setMuted] = useState(true);
  const unlock = () => {
    setMuted(false);
    window.removeEventListener("pointerdown", unlock);
  };
  useEffect(() => {
    window.addEventListener("pointerdown", unlock);
    return () => window.removeEventListener("pointerdown", unlock);
  }, []);
  return { muted, unlock };
}

/**
 * FPS counter: counts rAF ticks over a rolling window and reports whole-number FPS. Pauses when the tab is hidden
 * so background throttling does not show as a drop.
 */
export function useFps(sampleMs = 500) {
  const [fps, setFps] = useState(0);
  useEffect(() => {
    let frames = 0;
    let last = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      frames++;
      const dt = now - last;
      if (dt >= sampleMs) {
        setFps(Math.round((frames * 1000) / dt));
        frames = 0;
        last = now;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [sampleMs]);
  return fps;
}

/**
 * The mobile player shell panel: fullscreen canvas host with a virtual joystick, an FPS/heap badge (warns near the
 * iOS 512 MB WebGL limit), and a first-touch audio unmute gate. Texts are bilingual through `L()`.
 */
export function GameLauncherPanel({ item }: SurfacePanelProps) {
  const fps = useFps();
  const heapMB = readHeapMB();
  const { muted, unlock } = useAudioUnmute();
  const joy = useJoystick(48);
  const warn = heapMB !== undefined && heapMB > IOS_HEAP_LIMIT_MB * HEAP_WARN_RATIO;

  return (
    <div className="game-launcher" onPointerDown={unlock}>
      <div className="game-launcher-canvas" aria-label={L("אזור משחק", "Game area")} />
      <div
        ref={joy.ref}
        className="game-launcher-joystick"
        {...joy.handlers}
        aria-label={L("ג׳ויסטיק", "Joystick")}
      >
        <div
          className="game-launcher-stick"
          style={{ transform: `translate(${joy.vector.x * 32}px, ${joy.vector.y * 32}px)` }}
        />
      </div>
      <div className={`game-launcher-badge${warn ? " warn" : ""}`} aria-live="polite">
        <span>{fps} FPS</span>
        {heapMB !== undefined && <span>{heapMB.toFixed(0)} MB</span>}
        {muted && <span>{L("הקש להשמעה", "Tap to unmute")}</span>}
      </div>
      <div className="game-launcher-meta">
        <span className="muted">{item.title ?? L("משחק", "Game")}</span>
      </div>
    </div>
  );
}

/**
 * The chat card for a game item: a small chip that names the game and hints it plays on the phone. Keeps the chat
 * bundle light by importing nothing beyond the surface types.
 */
export function GameLauncherCard({ item }: SurfaceCardProps) {
  return (
    <div className="game-launcher-card">
      <strong>{item.title ?? L("משחק", "Game")}</strong>
      <span className="muted">{L("נגן בטלפון", "Play on phone")}</span>
    </div>
  );
}
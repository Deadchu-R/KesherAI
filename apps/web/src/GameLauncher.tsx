import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { getLocale, he$ } from "./i18n";
import { createAudioUnmute, createFpsMeter, createJoystick, heapGauge, isMobilePlayer, type JoystickState } from "./game-launcher";
import "./game-launcher.css";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
const BASE_RADIUS = 56;
const IDLE: JoystickState = { active: false, x: 0, y: 0 };

/**
 * The mobile player shell (GE-22): a fullscreen frame for a game with a touch joystick, an FPS and heap badge toward the
 * iOS 512 MB limit, and a first-touch audio unmute. On a desktop it shows only the game and the badge.
 *
 * @param props - `children` is the game's canvas; `onStick` gets the joystick values; `audio` is the game's AudioContext.
 */
export function GameLauncher({ children, onStick, audio, onClose }: {
  children: ReactNode;
  onStick?: (s: JoystickState) => void;
  audio?: { state: string; resume(): Promise<void> };
  onClose?: () => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const baseRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(createJoystick({ cx: 0, cy: 0, radius: BASE_RADIUS }));
  const unmuteRef = useRef(createAudioUnmute(audio));
  const [stick, setStick] = useState<JoystickState>(IDLE);
  const [fps, setFps] = useState(0);
  const [heap, setHeap] = useState(() => heapGauge(undefined));
  const [muted, setMuted] = useState(Boolean(audio && audio.state === "suspended"));
  const [mobile] = useState(() => isMobilePlayer({
    width: window.innerWidth,
    hasTouch: "ontouchstart" in window,
    coarsePointer: window.matchMedia?.("(pointer: coarse)").matches,
  }));

  useEffect(() => { unmuteRef.current = createAudioUnmute(audio, () => setMuted(false)); }, [audio]);
  useEffect(() => { void rootRef.current?.requestFullscreen?.().catch(() => undefined); }, []);
  useEffect(() => {
    const meter = createFpsMeter();
    let raf = 0;
    const loop = () => { setFps((prev) => { const n = meter.frame(performance.now()); return n === prev ? prev : n; }); raf = requestAnimationFrame(loop); };
    raf = requestAnimationFrame(loop);
    const timer = window.setInterval(() => {
      setHeap(heapGauge((performance as unknown as { memory?: { usedJSHeapSize?: number } }).memory?.usedJSHeapSize));
    }, 2000);
    return () => { cancelAnimationFrame(raf); window.clearInterval(timer); };
  }, []);

  const publish = (e: ReactPointerEvent) => {
    const r = baseRef.current?.getBoundingClientRect();
    if (!r) return;
    const j = createJoystick({ cx: r.left + r.width / 2, cy: r.top + r.height / 2, radius: BASE_RADIUS });
    j.down(e.clientX, e.clientY);
    stickRef.current = j;
    setStick(j.state());
    onStick?.(j.state());
  };
  const release = () => { stickRef.current.up(); setStick(IDLE); onStick?.(IDLE); };

  return (
    <div ref={rootRef} className="game-launcher" dir={getLocale() === "he" ? "rtl" : "ltr"} onPointerDown={() => { unmuteRef.current.touch(); }}>
      <div className="game-launcher-stage">{children}</div>
      <div className={`game-launcher-badge game-launcher-badge-${heap.state}`} role="status">
        <span>{fps} FPS</span>
        <span>{L(heap.text.he, heap.text.en)}</span>
      </div>
      {onClose && <button type="button" className="game-launcher-close" onClick={onClose} aria-label={L("סגירה", "Close")}>×</button>}
      {muted && <div className="game-launcher-unmute">{L("גע במסך כדי להפעיל שמע", "Tap the screen to turn sound on")}</div>}
      {mobile && (
        <div
          ref={baseRef}
          className="game-launcher-stick"
          dir="ltr"
          role="application"
          aria-label={L("ג'ויסטיק", "Joystick")}
          onPointerDown={(e) => { e.currentTarget.setPointerCapture?.(e.pointerId); publish(e); }}
          onPointerMove={(e) => { if (stick.active) publish(e); }}
          onPointerUp={release}
          onPointerCancel={release}
        >
          <div className="game-launcher-knob" style={{ transform: `translate(${stick.x * BASE_RADIUS * 0.6}px, ${-stick.y * BASE_RADIUS * 0.6}px)` }} />
        </div>
      )}
    </div>
  );
}

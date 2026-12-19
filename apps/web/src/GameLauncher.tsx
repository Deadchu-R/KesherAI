/**
 * Mobile player shell for a web game build (GE-22): a fullscreen frame around the game's URL, a virtual joystick that
 * holds WASD on the frame's document, an FPS / heap badge against the 512 MB iOS limit, and a first-touch audio unmute.
 * Built for 390 px. The joystick only reaches same-origin builds (the build is served by KesherAI's own server).
 */
import { useEffect, useRef, useState } from "react";
import { getLocale } from "./i18n";
import { clampStick, heapLevel, IOS_HEAP_LIMIT_MB, joystickKeys, type JoystickKey } from "./gameLauncherLogic";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);
const RADIUS = 48;

/** Dispatches a key event into the game frame (same origin only; silently ignored otherwise). */
function sendKey(frame: HTMLIFrameElement | null, type: "keydown" | "keyup", key: JoystickKey) {
  try {
    const doc = frame?.contentDocument;
    const target = doc?.querySelector("canvas") ?? doc?.body;
    target?.dispatchEvent(new KeyboardEvent(type, { key, code: `Key${key.toUpperCase()}`, bubbles: true }));
  } catch { /* cross-origin build: no joystick */ }
}

/** Resumes suspended audio contexts in the frame; called on the first touch. */
function unmute(frame: HTMLIFrameElement | null) {
  try {
    const w = frame?.contentWindow as (Window & { __audioContexts?: AudioContext[] }) | null | undefined;
    w?.__audioContexts?.forEach((c) => void c.resume());
    frame?.contentDocument?.querySelectorAll("audio,video").forEach((m) => { (m as HTMLMediaElement).muted = false; });
  } catch { /* cross-origin */ }
}

/** The shell. `src` is the URL of the web build; `onClose` leaves the player. */
export function GameLauncher({ src, onClose }: { src: string; onClose: () => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const held = useRef<Set<JoystickKey>>(new Set());
  const origin = useRef<{ x: number; y: number } | null>(null);
  const [knob, setKnob] = useState({ x: 0, y: 0 });
  const [fps, setFps] = useState(0);
  const [heap, setHeap] = useState<number | null>(null);
  const [audioOn, setAudioOn] = useState(false);

  useEffect(() => {
    let frames = 0, last = performance.now(), raf = 0;
    const tick = (t: number) => {
      frames++;
      if (t - last >= 1000) {
        setFps(Math.round((frames * 1000) / (t - last)));
        frames = 0; last = t;
        const mem = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
        setHeap(mem ? Math.round(mem.usedJSHeapSize / 1048576) : null);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  const release = () => {
    held.current.forEach((k) => sendKey(frame.current, "keyup", k));
    held.current.clear();
    origin.current = null;
    setKnob({ x: 0, y: 0 });
  };
  useEffect(() => { return release; }, []);

  const move = (e: React.PointerEvent) => {
    if (!origin.current) return;
    const dx = e.clientX - origin.current.x, dy = e.clientY - origin.current.y;
    setKnob(clampStick(dx, dy, RADIUS));
    const next = new Set(joystickKeys(dx, dy, RADIUS));
    held.current.forEach((k) => { if (!next.has(k)) { sendKey(frame.current, "keyup", k); held.current.delete(k); } });
    next.forEach((k) => { if (!held.current.has(k)) { sendKey(frame.current, "keydown", k); held.current.add(k); } });
  };
  const fullscreen = () => {
    const p = document.fullscreenElement ? document.exitFullscreen() : root.current?.requestFullscreen?.();
    void Promise.resolve(p).catch(() => {});
  };
  const level = heapLevel(heap);

  return (
    <div ref={root} className="game-launcher" style={{ position: "fixed", inset: 0, background: "#000", zIndex: 1000 }}
      onPointerDownCapture={() => { if (!audioOn) { unmute(frame.current); setAudioOn(true); } }}>
      <iframe ref={frame} src={src} title={L("משחק", "Game")} allow="fullscreen; autoplay; gamepad" style={{ width: "100%", height: "100%", border: 0 }} />
      <div dir="ltr" style={{ position: "absolute", top: 8, insetInlineStart: 8, display: "flex", gap: 6, alignItems: "center" }}>
        <span className="small" role="status" aria-label={L("ביצועים", "Performance")} data-level={level}
          style={{ background: "rgba(0,0,0,.6)", color: level === "danger" ? "#f66" : level === "warn" ? "#fc6" : "#fff", padding: "4px 8px", borderRadius: 8 }}>
          {fps} FPS · {heap === null ? "—" : `${heap}/${IOS_HEAP_LIMIT_MB} MB`}
        </span>
        <button type="button" className="btn" style={{ minHeight: 44, minWidth: 44 }} onClick={fullscreen} aria-label={L("מסך מלא", "Fullscreen")}>⛶</button>
        <button type="button" className="btn" style={{ minHeight: 44, minWidth: 44 }} onClick={onClose} aria-label={L("סגירה", "Close")}>✕</button>
      </div>
      {!audioOn && (
        <p className="small" dir="auto" style={{ position: "absolute", bottom: 8, width: "100%", textAlign: "center", color: "#fff", margin: 0, pointerEvents: "none" }}>
          {L("נגיעה ראשונה מפעילה את הקול", "First touch turns the sound on")}
        </p>
      )}
      <div role="application" aria-label={L("מוט שליטה", "Joystick")}
        style={{ position: "absolute", bottom: 32, left: 32, width: RADIUS * 2, height: RADIUS * 2, borderRadius: "50%", background: "rgba(255,255,255,.15)", touchAction: "none" }}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); const r = e.currentTarget.getBoundingClientRect(); origin.current = { x: r.left + RADIUS, y: r.top + RADIUS }; move(e); }}
        onPointerMove={move} onPointerUp={release} onPointerCancel={release}>
        <div style={{ position: "absolute", left: RADIUS - 20 + knob.x, top: RADIUS - 20 + knob.y, width: 40, height: 40, borderRadius: "50%", background: "rgba(255,255,255,.6)", pointerEvents: "none" }} />
      </div>
    </div>
  );
}

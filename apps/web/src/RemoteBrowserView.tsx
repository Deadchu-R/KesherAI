import { useEffect, useRef, useState } from "react";
import { api, withToken } from "./api";
import { getLocale, he$ } from "./i18n";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The keys of the row above the phone's keyboard (remote-browser.ts KEYS). */
const KEY_ROW: Array<[string, string, string]> = [
  ["Tab", "⇥", "Tab"],
  ["ArrowLeft", "←", "Left"],
  ["ArrowRight", "→", "Right"],
  ["Backspace", "⌫", "Backspace"],
  ["Enter", "⏎", "Enter"],
];

/** The hidden input keeps one space, so a Backspace on it shows as an empty value (phone keyboards send no key codes). */
const SENTINEL = " ";

/**
 * "Open the PC's browser" (Roee, 29.11): a full-screen live view of KesherAI's browser pane on the PC, driven from the
 * phone, e.g. to sign in to Google there. One WebSocket brings the picture and takes taps, swipes (scroll), text and
 * keys (core remote-browser.ts). Text goes through a hidden input, so the phone's own keyboard and IME (Hebrew) work;
 * what is typed is sent to the page and kept nowhere. While it is open the model cannot use the browser.
 *
 * Design board: tools/design/scenarios/remote-browser.json.
 *
 * @param props.onEnd - Called when the user ends control or the PC ends it.
 */
export function RemoteBrowserView({ onEnd }: { onEnd: () => void }) {
  const ws = useRef<WebSocket | null>(null);
  const keys = useRef<HTMLInputElement>(null);
  const img = useRef<HTMLImageElement>(null);
  const composing = useRef(false);
  /** The page's viewport in CSS pixels (the server's "view" message), to turn a swipe into a scroll. */
  const view = useRef({ width: 0, height: 0 });
  const drag = useRef<{ x: number; y: number; moved: boolean; sent: number; dy: number; dx: number } | null>(null);
  const [src, setSrc] = useState("");
  const [state, setState] = useState<"connecting" | "live" | "ended">("connecting");
  const [error, setError] = useState("");
  const [zoom, setZoom] = useState(1);
  const [keyboard, setKeyboard] = useState(false);
  const [addr, setAddr] = useState("");
  const [editing, setEditing] = useState(false);

  const send = (m: Record<string, unknown>) => ws.current?.readyState === WebSocket.OPEN && ws.current.send(JSON.stringify(m));

  // The live connection: opened once when the view opens (the user's explicit start), closed when it closes.
  useEffect(() => {
    const width = Math.min(1280, Math.round(window.innerWidth * (window.devicePixelRatio || 1)));
    const url = new URL(withToken(`/api/browser/remote?w=${width}`), location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const sock = new WebSocket(url);
    ws.current = sock;
    let last = "";
    sock.onmessage = (e) => {
      if (typeof e.data !== "string") {
        const next = URL.createObjectURL(e.data as Blob);
        setSrc(next);
        if (last) URL.revokeObjectURL(last);
        last = next;
        return;
      }
      const m = JSON.parse(e.data) as { type: string; error?: string; width?: number; height?: number };
      if (m.type === "view") view.current = { width: Number(m.width), height: Number(m.height) };
      else if (m.type === "started") setState("live");
      else if (m.type === "error") setError(m.error ?? "");
      else if (m.type === "ended") setState("ended");
    };
    sock.onclose = () => setState("ended");
    const vis = () => send({ type: "visible", on: !document.hidden });
    document.addEventListener("visibilitychange", vis);
    return () => {
      document.removeEventListener("visibilitychange", vis);
      sock.close();
      if (last) URL.revokeObjectURL(last);
    };
  }, []);

  // The address of the tab, read every 3 seconds (only shown while the user is not typing a new one).
  useEffect(() => {
    if (state !== "live") return;
    const read = () => void api<{ tabs: Array<{ url: string; active: boolean }> }>("/api/browser/pane").then((s) => !editing && setAddr(s.tabs.find((t) => t.active)?.url ?? ""), () => undefined);
    read();
    const id = setInterval(read, 3000);
    return () => clearInterval(id);
  }, [state, editing]);

  /** A point on the picture, measured against its box (so the zoom is already in it). */
  const at = (e: { clientX: number; clientY: number }) => {
    const r = img.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, w: r.width, h: r.height };
  };

  const onDown = (e: React.PointerEvent) => {
    drag.current = { x: e.clientX, y: e.clientY, moved: false, sent: 0, dx: 0, dy: 0 };
  };
  // A swipe scrolls the page (at 1x; zoomed in, the phone pans the picture itself and nothing is sent).
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const mx = e.clientX - d.x;
    const my = e.clientY - d.y;
    if (!d.moved && Math.hypot(mx, my) < 8) return;
    d.moved = true;
    if (zoom !== 1) return;
    const r = img.current!.getBoundingClientRect();
    const scale = (view.current.width || r.width) / r.width;
    d.dx -= mx * scale;
    d.dy -= my * scale;
    d.x = e.clientX;
    d.y = e.clientY;
    if (Date.now() - d.sent > 50) {
      send({ type: "scroll", ...at(e), dx: Math.round(d.dx), dy: Math.round(d.dy) });
      d.sent = Date.now();
      d.dx = 0;
      d.dy = 0;
    }
  };
  const onUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (d && !d.moved) send({ type: "tap", ...at(e) });
  };

  /** The hidden input's text goes to the page; the input is emptied back to its one space. */
  const flush = () => {
    const el = keys.current;
    if (!el || composing.current) return;
    const v = el.value;
    if (v === "") send({ type: "key", key: "Backspace" });
    else {
      const text = v.startsWith(SENTINEL) ? v.slice(SENTINEL.length) : v;
      if (text) send({ type: "text", text });
    }
    el.value = SENTINEL;
  };

  const openKeyboard = () => {
    setKeyboard(true);
    const el = keys.current;
    if (el) {
      el.value = SENTINEL;
      el.focus();
    }
  };

  return (
    <div className="rbrowser" role="dialog" aria-modal="true" aria-label={L("הדפדפן של המחשב", "The PC's browser")}>
      <div className="rbrowser-banner" role="status">
        <span className="grow">🖥 {L("אתה שולט בדפדפן של המחשב", "You are controlling the PC's browser")}</span>
        <button type="button" className="danger" onClick={onEnd}>{L("סיום", "End")}</button>
      </div>
      {/* Browser controls read left to right in every language, as in every browser. */}
      <form
        dir="ltr"
        className="rbrowser-bar"
        onSubmit={(e) => {
          e.preventDefault();
          setEditing(false);
          if (addr.trim()) send({ type: "go", url: addr.trim() });
        }}
      >
        <button type="button" className="icon-btn" aria-label={L("אחורה", "Back")} onClick={() => send({ type: "nav", what: "back" })}>‹</button>
        <button type="button" className="icon-btn" aria-label={L("רענן", "Reload")} onClick={() => send({ type: "nav", what: "reload" })}>↻</button>
        <input dir="ltr" value={addr} inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} onFocus={() => setEditing(true)} onBlur={() => setEditing(false)} onChange={(e) => setAddr(e.target.value)} placeholder={L("כתובת או חיפוש", "Address or search")} aria-label={L("כתובת", "Address")} />
        <button type="button" className={`icon-btn${zoom !== 1 ? " on" : ""}`} aria-pressed={zoom !== 1} aria-label={L("הגדלה", "Zoom")} title={L("הגדלה פי 2 (גוררים כדי לזוז)", "Zoom 2x (drag to move around)")} onClick={() => setZoom(zoom === 1 ? 2 : 1)}>{zoom === 1 ? "🔍" : "1×"}</button>
        <button type="button" className={`icon-btn${keyboard ? " on" : ""}`} aria-pressed={keyboard} aria-label={L("מקלדת", "Keyboard")} title={L("מקלדת: מקלידים לשדה שנלחץ בדף", "Keyboard: types into the field you tapped on the page")} onClick={openKeyboard}>⌨</button>
      </form>
      {error && <p className="error small rbrowser-error" dir="auto">{error}</p>}
      <div className={`rbrowser-view${zoom !== 1 ? " zoomed" : ""}`}>
        {src ? (
          <img ref={img} src={src} alt={L("הדף בדפדפן של המחשב", "The page in the PC's browser")} draggable={false} style={{ width: `${zoom * 100}%` }} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => (drag.current = null)} />
        ) : (
          <p className="muted small rbrowser-wait">{state === "ended" ? L("השליטה הסתיימה.", "Control ended.") : L("מתחבר לדפדפן של המחשב…", "Connecting to the PC's browser…")}</p>
        )}
      </div>
      {keyboard && (
        <div className="rbrowser-keys" dir="ltr">
          {KEY_ROW.map(([key, sign, en]) => (
            <button key={key} type="button" aria-label={en} onPointerDown={(e) => e.preventDefault()} onClick={() => send({ type: "key", key })}>{sign}</button>
          ))}
          <button type="button" className="link" onClick={() => (setKeyboard(false), keys.current?.blur())}>{L("סגור", "Close")}</button>
        </div>
      )}
      {/* The phone's keyboard types here; each change is sent to the page at once and the input is emptied. */}
      <input
        ref={keys}
        className="rbrowser-input"
        aria-label={L("הקלדה לדף במחשב", "Typing to the page on the PC")}
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        defaultValue={SENTINEL}
        onCompositionStart={() => (composing.current = true)}
        onCompositionEnd={() => ((composing.current = false), flush())}
        onInput={flush}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === "Tab") {
            e.preventDefault();
            send({ type: "key", key: e.key });
          }
        }}
        onBlur={() => setKeyboard(false)}
      />
    </div>
  );
}

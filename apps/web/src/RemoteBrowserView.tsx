import { useEffect, useRef, useState } from "react";
import { api, withToken } from "./api";
import { getLocale, he$ } from "./i18n";
import { InstanceChip, InstanceSheet, TabSheet, type InstanceAction, type PaneInstances, type PaneTabInfo } from "./BrowserInstances";
import { Button } from "./ui/Button";
import { Dialog } from "./ui/Dialog";
import "./remote-browser-view.page.css";
import { IconButton } from "./ui/IconButton";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The keys of the row above the phone's keyboard (remote-browser.ts KEYS). */
const KEY_ROW: Array<[string, string, string, string]> = [
  ["Tab", "⇥", "Tab", "Tab"],
  ["ArrowLeft", "←", "שמאלה", "Left"],
  ["ArrowRight", "→", "ימינה", "Right"],
  ["Backspace", "⌫", "מחיקה לאחור", "Backspace"],
  ["Enter", "⏎", "Enter", "Enter"],
];

/** No message from the PC for this long on an open connection: it is treated as dropped and opened again. */
const SILENT_MS = 25_000;
/** Still no picture this long after the view opened or reconnected: "connecting" turns into an error with a retry. */
const CONNECT_TIMEOUT_MS = 15_000;
/** Reconnect waits (ms), growing; the last one repeats. */
const RETRY_MS = [1000, 2000, 4000, 8000];

/** The hidden input keeps one space, so a Backspace on it shows as an empty value (phone keyboards send no key codes). */
const SENTINEL = " ";

/**
 * "Open the PC's browser" (Roee, 29.11): a full-screen live view of KesherAI's browser pane on the PC, driven from the
 * phone, e.g. to sign in to Google there. One WebSocket brings the picture and takes taps, swipes (scroll), text and
 * keys (core remote-browser.ts). Text goes through a hidden input, so the phone's own keyboard and IME (Hebrew) work;
 * what is typed is sent to the page and kept nowhere. The view is pinned to the user's own tab: the model goes on in its
 * own tabs in the background (they show 🤖 in the tab sheet and can be watched, not driven). A tab button and an
 * instance chip switch tabs and browser instances (own sign-ins each).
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
  /**
   * The connection: `connecting` (first time), `live`, `reconnecting` (the link dropped: the phone opens it again by
   * itself), `stuck` (no picture after {@link CONNECT_TIMEOUT_MS}), `ended` (the user, the PC or a newer phone ended it).
   */
  const [state, setState] = useState<"connecting" | "live" | "reconnecting" | "stuck" | "ended">("connecting");
  /** The picture's status from the PC (core remote-browser.ts FrameStatus). */
  const [status, setStatus] = useState<"" | "live" | "blank" | "waiting">("");
  /** Bumped by "Try again" to open a new connection. */
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState("");
  const [zoom, setZoom] = useState(1);
  const [keyboard, setKeyboard] = useState(false);
  const [addr, setAddr] = useState("");
  const [editing, setEditing] = useState(false);
  /** The PC browser's tabs and instances (the server's "tabs" message), the tab shown, and whether it is the model's. */
  const [tabs, setTabs] = useState<{ tabs: PaneTabInfo[]; instances?: PaneInstances; current: number; watchOnly?: boolean }>({ tabs: [], current: 0 });
  const [sheet, setSheet] = useState<"" | "tabs" | "instances">("");

  /** Sends one message to the PC; while the link is down, says so instead of dropping the tap or text silently. */
  const send = (m: Record<string, unknown>) => {
    if (ws.current?.readyState === WebSocket.OPEN) return ws.current.send(JSON.stringify(m));
    setError(L("אין חיבור למחשב כרגע — מתחבר מחדש…", "Not connected to the PC right now — reconnecting…"));
  };

  // The live connection: opened when the view opens (the user's explicit start) and again by itself after a drop
  // (a tunnel or phone network cuts a link now and then); closed when the view closes. Every (re)connect gets a fresh
  // picture from the PC at once, and a picture that never comes turns into an error with "Try again", not a spinner.
  useEffect(() => {
    const width = Math.min(1280, Math.round(window.innerWidth * (window.devicePixelRatio || 1)));
    let sock: WebSocket | null = null;
    let closed = false;
    let retries = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let lastMsg = Date.now();
    let gotFrame = false;
    let openedAt = Date.now();
    let last = "";
    setState("connecting");
    setStatus("");
    const connect = () => {
      const url = new URL(withToken(`/api/browser/remote?w=${width}`), location.href);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      const s = new WebSocket(url);
      sock = s;
      ws.current = s;
      openedAt = Date.now();
      lastMsg = Date.now();
      gotFrame = false;
      s.onopen = () => {
        retries = 0;
        if (document.hidden) s.send(JSON.stringify({ type: "visible", on: false }));
      };
      s.onmessage = (e) => {
        if (s !== sock) return;
        lastMsg = Date.now();
        if (typeof e.data !== "string") {
          gotFrame = true;
          const next = URL.createObjectURL(e.data as Blob);
          setSrc(next);
          if (last) URL.revokeObjectURL(last);
          last = next;
          setState("live");
          return;
        }
        const m = JSON.parse(e.data) as { type: string; error?: string; status?: string; width?: number; height?: number; tabs?: PaneTabInfo[]; instances?: PaneInstances; current?: number; watchOnly?: boolean; reason?: string };
        if (m.type === "tabs") setTabs({ tabs: m.tabs ?? [], instances: m.instances, current: Number(m.current), watchOnly: m.watchOnly });
        else if (m.type === "view") view.current = { width: Number(m.width), height: Number(m.height) };
        else if (m.type === "status" && (m.status === "live" || m.status === "blank" || m.status === "waiting")) setStatus(m.status);
        else if (m.type === "started") {
          setError("");
          setState((st) => (st === "stuck" ? st : "live"));
        } else if (m.type === "error") setError(m.error ?? "");
        else if (m.type === "ended") {
          closed = true;
          setState("ended");
        }
      };
      s.onclose = (e) => {
        if (s !== sock) return;
        // 4403: not allowed; "ended": the PC or a newer phone ended it. Anything else is a drop: reconnect.
        if (closed || e.code === 4403) return setState("ended");
        setState("reconnecting");
        retryTimer = setTimeout(connect, RETRY_MS[Math.min(retries++, RETRY_MS.length - 1)]);
      };
    };
    connect();
    // Liveness: the PC sends at least a picture every few seconds; silence means the link is dead (its close may never
    // arrive on a phone network), so it is closed and opened again. No picture at all for long: an error with a retry.
    const watch = setInterval(() => {
      if (!sock || closed) return;
      if (sock.readyState === WebSocket.OPEN && !document.hidden && Date.now() - lastMsg > SILENT_MS) sock.close();
      if (!gotFrame && Date.now() - openedAt > CONNECT_TIMEOUT_MS) setState((st) => (st === "connecting" || st === "reconnecting" ? "stuck" : st));
    }, 2000);
    const vis = () => {
      if (!sock) return;
      if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ type: "visible", on: !document.hidden }));
      else if (!document.hidden && !closed && sock.readyState === WebSocket.CLOSED) {
        // Back from the background with a dead link: reconnect now instead of waiting for the timer.
        clearTimeout(retryTimer);
        connect();
      }
    };
    document.addEventListener("visibilitychange", vis);
    return () => {
      closed = true;
      clearTimeout(retryTimer);
      clearInterval(watch);
      document.removeEventListener("visibilitychange", vis);
      sock?.close();
      if (last) URL.revokeObjectURL(last);
    };
  }, [attempt]);

  /** Reload the page on the PC and ask for a fresh picture (the blank / waiting overlays). */
  const reloadPage = () => {
    send({ type: "nav", what: "reload" });
    send({ type: "keyframe" });
  };

  // The address of the tab shown (from the "tabs" messages; only while the user is not typing a new one).
  const shown = tabs.tabs.find((t) => t.id === tabs.current);
  useEffect(() => {
    if (!editing) setAddr(shown?.url && shown.url !== "about:blank" ? shown.url : "");
  }, [shown?.url, editing]);

  /** Instance changes: switching and editing go over the live connection; the model / reader / Google settings over HTTP. */
  const instanceAction = (a: InstanceAction) => {
    if (a.op === "for" || a.op === "google") void api("/api/browser/pane", { method: "POST", body: { cmd: "instance", ...a } }).catch((err: Error) => setError(err.message));
    else send({ type: "instance", ...a });
  };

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

  /** What covers the picture instead of a white screen: the connection's state first, then the picture's. */
  const retry = () => (setError(""), setAttempt((n) => n + 1));
  const overlay: { text: string; action?: [string, () => void] } | undefined =
    state === "ended"
      ? { text: L("השליטה הסתיימה.", "Control ended."), action: [L("התחבר שוב", "Connect again"), retry] }
      : state === "stuck"
        ? { text: L("התמונה מהמחשב לא מגיעה. ודאו ש־KesherAI פתוח במחשב.", "The picture from the PC is not arriving. Check that KesherAI is open on the PC."), action: [L("נסה שוב", "Try again"), retry] }
        : state === "reconnecting"
          ? { text: L("מתחבר מחדש…", "Reconnecting…") }
          : !src
            ? { text: status === "waiting" ? L("ממתין לתמונה מהמחשב…", "Waiting for the picture from the PC…") : L("מתחבר לדפדפן של המחשב…", "Connecting to the PC's browser…"), ...(status === "waiting" ? { action: [L("רענן", "Reload"), reloadPage] as [string, () => void] } : {}) }
            : status === "blank"
              ? { text: L("הדף ריק — רענן", "The page is empty — reload"), action: [L("רענן", "Reload"), reloadPage] }
              : status === "waiting"
                ? { text: L("התמונה לא מתעדכנת…", "The picture is not updating…"), action: [L("רענן", "Reload"), reloadPage] }
                : undefined;

  return (
    // Escape belongs to the page on the PC, and only "End" closes this screen.
    <Dialog open bare focusBox title={L("הדפדפן של המחשב", "The PC's browser")} onClose={() => undefined} closeOnBackdrop={false} className="rbrowser" boxProps={{ onKeyDown: (e) => { if (e.key === "Escape") e.preventDefault(); } }}>
      <div className="rbrowser-banner" role="status">
        <span className="grow">🖥 {L("אתה שולט בדפדפן של המחשב", "You are controlling the PC's browser")}</span>
        <Button className="danger" onClick={onEnd}>{L("סיום", "End")}</Button>
      </div>
      {/* Tabs and instances: a compact row at 390 px (the tab button opens the tab sheet, the chip the instance sheet). */}
      <div className="rbrowser-tabs">
        <InstanceChip instances={tabs.instances} onOpen={() => setSheet("instances")} />
        <Button className="rbrowser-tab-btn grow" onClick={() => setSheet("tabs")} aria-haspopup="dialog" title={L("לשוניות", "Tabs")}>
          <span className="rbrowser-tab-count" aria-label={L(`${tabs.tabs.length} לשוניות`, `${tabs.tabs.length} tabs`)}>{tabs.tabs.length || 1}</span>
          <span className="rbrowser-tab-title" dir="auto">{tabs.watchOnly ? "🤖 " : ""}{shown?.title || L("לשונית חדשה", "New tab")}</span>
        </Button>
        <IconButton aria-label={L("לשונית חדשה", "New tab")} title={L("לשונית חדשה", "New tab")} onClick={() => send({ type: "tab", op: "new" })}>＋</IconButton>
      </div>
      {tabs.watchOnly && <p className="rbrowser-watch small" role="status" dir="auto">🤖 {L("זו לשונית של המודל: אפשר לצפות בה. כדי לגלוש, עברו ללשונית שלכם.", "This is the model's tab: you can watch it. To browse, switch to one of your own tabs.")}</p>}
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
        <IconButton aria-label={L("אחורה", "Back")} onClick={() => send({ type: "nav", what: "back" })}>‹</IconButton>
        <IconButton aria-label={L("רענן", "Reload")} onClick={() => send({ type: "nav", what: "reload" })}>↻</IconButton>
        <input dir="ltr" value={addr} inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} onFocus={() => setEditing(true)} onBlur={() => setEditing(false)} onChange={(e) => setAddr(e.target.value)} placeholder={L("כתובת או חיפוש", "Address or search")} aria-label={L("כתובת", "Address")} />
        <IconButton className={`icon-btn${zoom !== 1 ? " on" : ""}`} aria-pressed={zoom !== 1} aria-label={L("הגדלה", "Zoom")} title={L("הגדלה פי 2 (גוררים כדי לזוז)", "Zoom 2x (drag to move around)")} onClick={() => setZoom(zoom === 1 ? 2 : 1)}>{zoom === 1 ? "🔍" : "1×"}</IconButton>
        <IconButton className={`icon-btn${keyboard ? " on" : ""}`} aria-pressed={keyboard} aria-label={L("מקלדת", "Keyboard")} title={L("מקלדת: מקלידים לשדה שנלחץ בדף", "Keyboard: types into the field you tapped on the page")} onClick={openKeyboard}>⌨</IconButton>
      </form>
      {error && <p className="error small rbrowser-error" dir="auto">{error}</p>}
      <div className={`rbrowser-view${zoom !== 1 ? " zoomed" : ""}${src ? "" : " empty"}`}>
        {src && (
          <img ref={img} src={src} alt={L("הדף בדפדפן של המחשב", "The page in the PC's browser")} draggable={false} style={{ width: `${zoom * 100}%` }} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => (drag.current = null)} />
        )}
        {overlay && (
          <div className="rbrowser-overlay" role="status" dir="auto">
            <p>{overlay.text}</p>
            {overlay.action && <Button variant="primary" onClick={overlay.action[1]}>{overlay.action[0]}</Button>}
          </div>
        )}
      </div>
      {keyboard && (
        <div className="rbrowser-keys" dir="ltr">
          {KEY_ROW.map(([key, sign, he, en]) => (
            <IconButton key={key} aria-label={L(he, en)} onPointerDown={(e) => e.preventDefault()} onClick={() => send({ type: "key", key })}>{sign}</IconButton>
          ))}
          <Button variant="link" className="link" onClick={() => (setKeyboard(false), keys.current?.blur())}>{L("סגור", "Close")}</Button>
        </div>
      )}
      {sheet === "tabs" && (
        <TabSheet tabs={tabs.tabs} current={tabs.current} instances={tabs.instances} onSelect={(id) => send({ type: "tab", op: "select", id })} onClose={(id) => send({ type: "tab", op: "close", id })} onNew={() => send({ type: "tab", op: "new" })} onDone={() => setSheet("")} />
      )}
      {sheet === "instances" && tabs.instances && <InstanceSheet instances={tabs.instances} onAction={instanceAction} onClose={() => setSheet("")} />}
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
    </Dialog>
  );
}

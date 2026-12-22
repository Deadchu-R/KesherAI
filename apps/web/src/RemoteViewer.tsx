import { useEffect, useRef, useState } from "react";
import { api, withToken } from "./api";
import { getLocale, he$ } from "./i18n";
import { toast } from "./library";
import { DrawChange } from "./DrawChange";
import { edgePush, neighbour, clampView, fitSize, fitView, followCursor, followMonitor, pullMessage, isTap, retryIn, wakeStep, WAKE_ON_MS, WAKE_WAIT_MS, type WakeEvent, type WakeState, moveCursor, onPicture, pair, panBy, toPicture, wheelSteps, zoomAround, type Edge, type FollowState, type Pt, type Size, type View } from "./remote-view";
import { startPolling } from "./poll";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** Which monitor a point is on, and the picture's size there (several monitors). */
type On = { d?: string; pw?: number; ph?: number };
/** One input for the PC, in the picture's pixels (the server's RemoteInput). */
type Input =
  | ({ kind: "click" | "double" | "right" | "move"; x: number; y: number } & On)
  | ({ kind: "down" | "up"; x: number; y: number } & On)
  | ({ kind: "scroll"; x: number; y: number; amount: number } & On)
  | { kind: "type"; text: string }
  | { kind: "key"; combo: string };

/** One of the computer's monitors, as the phone's picker shows it. */
interface Monitor { id: string; index: number; label: string; x: number; y: number; width: number; height: number; scaleFactor: number; primary: boolean }

const FOLLOW_KEY = "kesher.remoteFollow";
/** Whether "follow the cursor" was left on on this phone (off until the user turns it on). */
function savedFollow(): boolean {
  try {
    return localStorage.getItem(FOLLOW_KEY) === "1";
  } catch {
    return false;
  }
}

/** The monitor chosen on this phone ("all" = the whole desktop), kept for this tab. */
function savedMonitor(): string {
  try {
    return sessionStorage.getItem("kesher.remoteMonitor") ?? "";
  } catch {
    return "";
  }
}

/**
 * The monitor picker (several monitors): a numbered button per monitor and "All"; ▦ opens small live pictures of
 * each one (every 3 seconds, only while open). Switching changes the picture at once.
 */
function MonitorPicker({ token, monitors, current, onPick, defaultId, onDefault }: { token: string; monitors: Monitor[]; current: string; onPick: (id: string) => void; defaultId: string; onDefault: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!open) return;
    let live = true;
    const load = () => void api<{ thumbs: Array<{ id: string; src: string }> }>(`/api/remote-desktop/thumbs?s=${token}`).then((r) => { if (live) setThumbs(Object.fromEntries(r.thumbs.map((t) => [t.id, t.src]))); }, () => undefined);
    load();
    const stopPoll = startPolling(load, 3000, { whenHidden: "pause", skipFirst: true });
    return () => {
      live = false;
      stopPoll();
    };
  }, [open, token]);
  const pick = (id: string) => {
    onPick(id);
    setOpen(false);
  };
  // "Follow the cursor" (off by default, remembered on this device): the picture goes to the monitor the mouse is on.
  const [follow, setFollowState] = useState(savedFollow);
  const setFollow = (on: boolean) => {
    setFollowState(on);
    try {
      localStorage.setItem(FOLLOW_KEY, on ? "1" : "0");
    } catch {
      // only this phone
    }
  };
  const now = useRef({ current, onPick, ids: monitors.map((m) => m.id) });
  now.current = { current, onPick, ids: monitors.map((m) => m.id) };
  useEffect(() => {
    if (!follow) return;
    let st: FollowState = {};
    let live = true;
    const look = () => {
      if (document.hidden) return;
      void api<{ display: string | null }>(`/api/remote-desktop/cursor?s=${token}`).then((r) => {
        if (!live) return;
        const step = followMonitor(st, r.display ?? undefined, now.current.current, now.current.ids);
        st = step.st;
        if (step.pick) now.current.onPick(step.pick);
      }, () => undefined);
    };
    look();
    const timer = setInterval(look, 1000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [follow, token]);
  const [pulling, setPulling] = useState(false);
  /** Brings the window in front on the computer to the monitor shown here. */
  const pull = () => {
    if (current === "all" || pulling) return;
    setPulling(true);
    void api<{ result: string }>("/api/remote-desktop/pull-window", { method: "POST", body: { s: token, d: current } }).then(
      (r) => toast(pullMessage(r.result, getLocale() === "he")),
      (e: Error) => toast(e.message),
    ).finally(() => setPulling(false));
  };
  const name = (m: Monitor) => `${m.index}${m.primary ? " ★" : ""}`;
  return (
    <div className="remote-mons">
      <div className="row" role="tablist" aria-label={L("מסכים", "Monitors")}>
        {monitors.map((m) => (
          <button key={m.id} type="button" role="tab" aria-selected={current === m.id} className={current === m.id ? "primary" : ""} title={m.label} aria-label={L(`מסך ${m.index}`, `Monitor ${m.index}`)} onClick={() => pick(m.id)}>{name(m)}</button>
        ))}
        <button type="button" role="tab" aria-selected={current === "all"} className={current === "all" ? "primary" : ""} onClick={() => pick("all")}>{L("הכל", "All")}</button>
        <button type="button" className="ghost" aria-expanded={open} aria-label={L("תמונות של המסכים", "Pictures of the monitors")} onClick={() => setOpen(!open)}>▦</button>
      </div>
      <div className="remote-mon-tools">
        <button type="button" className="ghost" disabled={current === "all" || pulling} title={L("מביא את החלון שבפוקוס במחשב למסך שמוצג כאן", "Brings the focused window on the computer to the monitor shown here")} onClick={pull}>⇥ {L("משוך חלון לכאן", "Pull window here")}</button>
        <button type="button" className="ghost" disabled={current === defaultId} title={L("המסך הזה ייפתח ראשון בטלפון, גם בפעם הבאה", "This monitor opens first on the phone, next time too")} onClick={() => onDefault(current)}>{current === defaultId ? "★ " : "☆ "}{L("מסך ברירת מחדל", "Default monitor")}</button>
        <button type="button" className={follow ? "ghost on" : "ghost"} aria-pressed={follow} title={L("התמונה עוברת למסך שבו עכבר המחשב נמצא", "The picture goes to the monitor the computer's mouse is on")} onClick={() => setFollow(!follow)}>{follow ? "✓ " : ""}{L("עקוב אחרי הסמן", "Follow cursor")}</button>
      </div>
      {open && (
        <div className="remote-mon-grid">
          {monitors.map((m) => (
            <button key={m.id} type="button" className={current === m.id ? "on" : ""} onClick={() => pick(m.id)}>
              {thumbs[m.id] ? <img src={thumbs[m.id]} alt="" /> : <span className="remote-mon-empty" style={{ aspectRatio: `${m.width} / ${m.height}` }} />}
              <span className="small">{L(`מסך ${name(m)}`, `Monitor ${name(m)}`)} · <bdi>{m.label}</bdi></span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}


/** "touch": a tap clicks where it lands. "trackpad": a finger moves a cursor drawn on the picture, a tap clicks at it. */
type Mode = "touch" | "trackpad";
const MODE_KEY = "kesher.remoteMode";
/** The hidden input keeps one space, so a Backspace on it shows as an empty value (phone keyboards send no key codes). */
const SENTINEL = " ";
/** Long press: right click in touch mode, start of a drag in trackpad mode (ms). */
const LONG_MS = 500;
/** The cursor's move is sent to the PC at most this often (ms); clicks carry their own place. */
const MOVE_MS = 33;
/** Sticky modifiers of the extra keys row. */
const MODS = ["ctrl", "alt"] as const;
/** The extra keys row (like Chrome Remote Desktop): [label, key, English name]. */
const EXTRA: Array<[string, string, string]> = [["Esc", "escape", "Escape"], ["Tab", "tab", "Tab"], ["←", "left", "Left"], ["↑", "up", "Up"], ["↓", "down", "Down"], ["→", "right", "Right"]];

function savedMode(): Mode {
  try {
    return localStorage.getItem(MODE_KEY) === "trackpad" ? "trackpad" : "touch";
  } catch {
    return "touch";
  }
}

/** The element in full screen now (also WebKit's name). */
function fullscreenElement(): Element | null {
  return document.fullscreenElement ?? (document as unknown as { webkitFullscreenElement?: Element }).webkitFullscreenElement ?? null;
}

/** Why there is no usable picture: black (asleep/off/locked), no monitor at all, or the capture refused. */
type ScreenNote = "dark" | "no-display" | "failed";

const SCREEN_NOTES: Record<ScreenNote, () => string> = {
  dark: () => L("המסך שחור: כנראה שהמסך במחשב כבוי או ישן, או שהמחשב נעול (את מסך הנעילה אי אפשר לצלם).", "The screen is black: the PC's monitor is probably off or asleep, or the PC is locked (the lock screen cannot be captured)."),
  "no-display": () => L("אין מה לצלם: אין במחשב מסך דולק או מחובר. הדליקו מסך, או חברו תקע HDMI דמה או מסך וירטואלי (הסבר בעמוד ״שליטה מרחוק״ במחשב).", "Nothing to capture: no monitor is on or connected to the PC. Turn one on, or add an HDMI dummy plug or a virtual display (see the Remote control page on the PC)."),
  failed: () => L("המחשב לא מצליח לצלם את המסך כרגע. מנסה שוב כל כמה שניות.", "The PC cannot capture the screen right now. Trying again every few seconds."),
};

/**
 * The phone's live view of the computer's screen, Chrome Remote Desktop style: one WebSocket brings the picture of the
 * chosen monitor (faster while touched, slower when idle) and takes the input without a request per event. The picture
 * is a canvas moved by one CSS transform (pinch-zoom, two-finger pan; maths in remote-view.ts); input is mapped back
 * through that transform. Two modes: touch and trackpad (cursor drawn at once on the phone, moves sent at most every
 * 33 ms). Full screen (the Fullscreen API, or the whole page where the phone has none), an on-screen keyboard and an
 * extra keys row. Nothing about the safety changed: the session token, the PIN or approval, the 15-minute idle end and
 * the bar on the PC are the server's.
 *
 * Design board: tools/design/scenarios/remote-viewer-controls.json.
 *
 * @param props.token - The session's token.
 * @param props.onEnd - Called when the session ended (with the reason when there is one).
 */
export function RemoteViewer({ token, onEnd }: { token: string; onEnd: (msg?: string) => void }) {
  const desk = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const curEl = useRef<HTMLDivElement>(null);
  const keys = useRef<HTMLInputElement>(null);
  const ws = useRef<WebSocket | null>(null);
  const endRef = useRef(onEnd);
  endRef.current = onEnd;
  // The picture's own size, its fitted size in the viewer, the viewer, the zoom/pan and the cursor (all outside React
  // state: they change on every touch event and are applied straight to the elements).
  const nat = useRef<Size>({ w: 0, h: 0 });
  const fit = useRef<Size>({ w: 0, h: 0 });
  const vp = useRef<Size>({ w: 0, h: 0 });
  const view = useRef<View>({ s: 1, tx: 0, ty: 0 });
  const cursor = useRef<Pt>({ x: 0, y: 0 });
  const shown = useRef({ display: "all", key: "" });
  const [monitors, setMonitors] = useState<Monitor[]>([]);
  const monitorsRef = useRef<Monitor[]>([]);
  monitorsRef.current = monitors;
  const [mon, setMon] = useState(savedMonitor);
  /** The monitor the computer keeps as the phone's first one (`remoteDesktop.defaultMonitor`, as the server resolved it). */
  const [defaultMon, setDefaultMon] = useState("");
  const activeRef = useRef(false);
  /** H.264 through WebCodecs: whether this phone can decode it, whether it was given up on, and the smoothed round trip (ms). */
  const videoOk = useRef(false);
  const videoOff = useRef(false);
  const rtt = useRef(0);
  /** Where the cursor goes on the next monitor's first picture (edge follow), as shares of its size. */
  const pendingCursor = useRef<{ u: number; v: number } | null>(null);
  const monRef = useRef(mon);
  monRef.current = mon;
  const [mode, setModeState] = useState<Mode>(savedMode);
  const modeRef = useRef(mode);
  const [live, setLive] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const [full, setFull] = useState(false);
  const [hud, setHud] = useState(false);
  const [kbd, setKbd] = useState(false);
  const [mods, setMods] = useState<string[]>([]);
  const modsRef = useRef<string[]>([]);
  const [text, setText] = useState("");
  const [frozen, setFrozen] = useState<string | null>(null);
  /** Why the picture is missing or black (monitors asleep/off, none attached); null while the picture is fine. */
  const [screenNote, setScreenNoteState] = useState<ScreenNote | null>(null);
  /** The one-tap privacy switch: on, the computer takes and sends no picture (the session and input stay). */
  const [privacy, setPrivacy] = useState(false);
  const noteRef = useRef<ScreenNote | null>(null);
  const setScreenNote = (n: ScreenNote | null) => {
    if (noteRef.current === n) return;
    noteRef.current = n;
    setScreenNoteState(n);
    if (n) setNoteAt(Date.now());
  };
  // "Wake the screen": waking → "Screen is on" when a lit picture comes, or "failed" (wakeStep in remote-view.ts).
  const [wake, setWake] = useState<WakeState>("idle");
  const wakeRef = useRef<WakeState>("idle");
  const wakeOn = (e: WakeEvent) => {
    const n = wakeStep(wakeRef.current, e);
    if (n === wakeRef.current) return;
    wakeRef.current = n;
    setWake(n);
  };
  useEffect(() => {
    if (wake !== "waking" && wake !== "on") return;
    const t = setTimeout(() => wakeOn("timeout"), wake === "waking" ? WAKE_WAIT_MS : WAKE_ON_MS);
    return () => clearTimeout(t);
  }, [wake]);
  // "No screen found. Trying again in N s": when the note came and the PC's pause between tries.
  const [noteAt, setNoteAt] = useState(0);
  const retryMs = useRef(3000);
  const [, tick] = useState(0);
  useEffect(() => {
    if (screenNote !== "no-display" && screenNote !== "failed") return;
    const t = setInterval(() => tick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, [screenNote]);
  const composing = useRef(false);

  const setMode = (m: Mode) => {
    modeRef.current = m;
    setModeState(m);
    try {
      localStorage.setItem(MODE_KEY, m);
    } catch {
      // only this phone
    }
    apply();
  };

  // ---- the picture on screen ----
  /** Moves and scales the canvas and the cursor to the current view. */
  const apply = () => {
    const c = canvas.current;
    if (!c) return;
    const v = view.current;
    const f = fit.current;
    c.style.width = `${f.w}px`;
    c.style.height = `${f.h}px`;
    c.style.transform = `translate(${v.tx}px, ${v.ty}px) scale(${v.s})`;
    const k = curEl.current;
    if (k) {
      const show = modeRef.current === "trackpad" && nat.current.w > 0;
      k.style.display = show ? "block" : "none";
      if (show) k.style.transform = `translate(${v.tx + (cursor.current.x / nat.current.w) * f.w * v.s}px, ${v.ty + (cursor.current.y / nat.current.h) * f.h * v.s}px)`;
    }
    const z = v.s > 1.01;
    setZoomed((p) => (p === z ? p : z));
  };
  /** Fits the picture to the viewer (after a new size, a resize or a rotation); `reset` also returns to zoom 1. */
  const layout = (reset = false) => {
    const b = box.current;
    if (!b) return;
    vp.current = { w: b.clientWidth, h: b.clientHeight };
    fit.current = fitSize(nat.current, vp.current);
    view.current = reset ? fitView(fit.current, vp.current) : clampView(view.current, fit.current, vp.current);
    apply();
  };
  const fitToScreen = () => {
    view.current = fitView(fit.current, vp.current);
    apply();
    sendView();
  };
  useEffect(() => {
    const b = box.current;
    if (!b) return;
    const ro = new ResizeObserver(() => layout());
    ro.observe(b);
    return () => ro.disconnect();
  }, []);

  // ---- the live connection ----
  /** What the picture asked of the PC: width (sharper when zoomed in), the monitor, and whether the user is touching. */
  const sendView = (active?: boolean) => {
    if (active !== undefined) activeRef.current = active;
    const base = (box.current?.clientWidth ?? 390) * (window.devicePixelRatio || 1);
    const w = Math.round(Math.min(1920, Math.max(640, base * view.current.s)));
    const s = ws.current;
    if (s?.readyState === WebSocket.OPEN) s.send(JSON.stringify({ t: "view", w, ...(monRef.current ? { d: monRef.current } : {}), active: activeRef.current, video: videoOk.current && !videoOff.current, rtt: Math.round(rtt.current) }));
  };
  const loadMonitors = () =>
    void api<{ key: string; default?: string; displays: Monitor[] }>(`/api/remote-desktop/displays?s=${token}`).then((r) => {
      shown.current.key = r.key;
      setMonitors(r.displays);
      // The server's default monitor, unless this tab already chose one.
      setDefaultMon(r.default ?? "");
      if (r.default && !savedMonitor()) setMon((m) => m || r.default!);
    }, () => undefined);
  useEffect(loadMonitors, [token]);
  useEffect(() => {
    sendView();
  }, [mon]);
  const pickMonitor = (id: string) => {
    setMon(id);
    try {
      sessionStorage.setItem("kesher.remoteMonitor", id);
    } catch {
      // only this page
    }
  };
  /** Makes the monitor shown now the one the phone opens on next time (kept on the computer). */
  const makeDefault = (id: string) => api("/api/remote-desktop/default-monitor", { method: "PUT", body: { s: token, id } }).then(() => setDefaultMon(id), () => undefined);

  useEffect(() => {
    let closed = false;
    let retries = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let lastMsg = Date.now();
    let meta: { display: string; key: string; video?: boolean; codec?: string; keyframe?: boolean; width?: number; height?: number } | null = null;
    let seq = 0;
    /** Puts a decoded picture on the canvas and fits the viewer to a new size or monitor. */
    const paint = (src: CanvasImageSource, w: number, h: number, m: { display: string; key: string }) => {
      const c = canvas.current;
      if (!c) return;
      const changed = c.width !== w || c.height !== h;
      if (changed) {
        c.width = w;
        c.height = h;
      }
      c.getContext("2d")?.drawImage(src, 0, 0);
      const first = nat.current.w === 0;
      const other = shown.current.display !== m.display;
      shown.current = { display: m.display, key: m.key };
      if (changed || other) {
        // The same screen at another size keeps the cursor on the same spot; another monitor starts over (or at the
        // place edge follow chose).
        const pend = pendingCursor.current;
        pendingCursor.current = null;
        const k = first || other ? 0 : w / nat.current.w;
        cursor.current = pend && other ? { x: pend.u * w, y: pend.v * h } : k ? { x: cursor.current.x * k, y: cursor.current.y * k } : { x: w / 2, y: h / 2 };
        nat.current = { w, h };
        layout(first || other);
      }
      setLive(true);
    };
    /** Paints one JPEG/PNG picture; a picture that is already out of date is dropped. */
    const draw = async (blob: Blob, m: { display: string; key: string }) => {
      const mine = ++seq;
      const bmp = await createImageBitmap(blob).catch(() => null);
      if (!bmp || mine !== seq) return void bmp?.close();
      paint(bmp, bmp.width, bmp.height, m);
      bmp.close();
    };
    // H.264 (WebCodecs): one decoder, started at a keyframe; pictures come out in order with the meta they were sent with.
    let decoder: VideoDecoder | null = null;
    let decoderKey = "";
    let needKey = true;
    let lastAsk = 0;
    let ts = 0;
    let chain: Promise<void> = Promise.resolve();
    const metas: Array<{ display: string; key: string }> = [];
    const askKey = () => {
      if (Date.now() - lastAsk > 1000 && ws.current?.readyState === WebSocket.OPEN) {
        lastAsk = Date.now();
        ws.current.send(JSON.stringify({ t: "keyframe" }));
      }
    };
    const giveUpVideo = () => {
      videoOff.current = true;
      try {
        decoder?.close();
      } catch {
        // already closed
      }
      decoder = null;
      metas.length = 0;
      sendView();
    };
    const decode = (blob: Blob, m: { display: string; key: string; codec?: string; keyframe?: boolean; width?: number; height?: number }) => {
      chain = chain.then(async () => {
        if (videoOff.current) return;
        const data = new Uint8Array(await blob.arrayBuffer());
        if (m.codec && m.keyframe) {
          const key = `${m.codec}:${m.width}x${m.height}`;
          if (!decoder || decoder.state === "closed" || decoderKey !== key) {
            try {
              decoder?.close();
            } catch {
              // already closed
            }
            decoder = new VideoDecoder({
              output: (f) => {
                const meta = metas.shift();
                if (meta) paint(f, f.displayWidth, f.displayHeight, meta);
                f.close();
              },
              error: giveUpVideo,
            });
            decoder.configure({ codec: m.codec, optimizeForLatency: true });
            decoderKey = key;
            metas.length = 0;
            needKey = true;
          }
        }
        if (!decoder || decoder.state !== "configured") return askKey();
        if (needKey && !m.keyframe) return askKey();
        needKey = false;
        // A backlog (the phone cannot keep up) is not decoded: wait for the next keyframe instead of falling further behind.
        if (decoder.decodeQueueSize > 6) {
          needKey = true;
          return askKey();
        }
        metas.push({ display: m.display, key: m.key });
        decoder.decode(new EncodedVideoChunk({ type: m.keyframe ? "key" : "delta", timestamp: (ts += 33_333), data }));
      });
    };
    // The round trip, measured every 2 s on the same link; the PC lowers the bitrate when it is slow.
    const pinger = setInterval(() => {
      if (ws.current?.readyState === WebSocket.OPEN) ws.current.send(JSON.stringify({ t: "ping", n: performance.now() }));
    }, 2000);
    void (typeof VideoDecoder !== "undefined" && typeof EncodedVideoChunk !== "undefined"
      ? VideoDecoder.isConfigSupported({ codec: "avc1.42E01E", optimizeForLatency: true }).then((r) => {
          videoOk.current = !!r.supported;
          sendView();
        }, () => undefined)
      : undefined);
    const connect = () => {
      const url = new URL(withToken(`/api/remote-desktop/live?s=${encodeURIComponent(token)}`), location.href);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      const s = new WebSocket(url);
      ws.current = s;
      lastMsg = Date.now();
      s.onopen = () => {
        retries = 0;
        sendView();
      };
      s.onmessage = (e) => {
        lastMsg = Date.now();
        if (typeof e.data === "string") {
          const m = JSON.parse(e.data) as { t: string; on?: boolean; error?: string; reason?: string; retryMs?: number; dark?: boolean; display?: string; key?: string; video?: boolean; codec?: string; keyframe?: boolean; width?: number; height?: number; n?: number };
          if (m.t === "frame") {
            setScreenNote(m.dark ? "dark" : null);
            wakeOn(m.dark ? "dark" : "picture");
          }
          if (m.t === "no-capture") {
            if (typeof m.retryMs === "number" && m.retryMs > 0) retryMs.current = m.retryMs;
            setScreenNote(m.reason === "no-display" ? "no-display" : "failed");
          }
          else if (m.t === "frame") meta = { display: m.display ?? "all", key: m.key ?? "", ...(m.video ? { video: true, codec: m.codec, keyframe: m.keyframe, width: m.width, height: m.height } : {}) };
          else if (m.t === "pong" && typeof m.n === "number") {
            const r = performance.now() - m.n;
            rtt.current = rtt.current ? rtt.current * 0.7 + r * 0.3 : r;
            sendView();
          } else if (m.t === "video-off") giveUpVideo();
          else if (m.t === "privacy") setPrivacy(m.on === true);
          else if (m.t === "end") {
            closed = true;
            endRef.current(m.error ?? L("הסשן נגמר.", "The session ended."));
          } else if (m.t === "input-failed") {
            toast(L("המסך הזה כבר לא מחובר.", "That monitor is not connected any more."));
            loadMonitors();
          }
        } else if (meta) {
          const m = meta;
          meta = null;
          if (m.key && m.key !== shown.current.key) loadMonitors();
          if (m.video) decode(e.data as Blob, m);
          else void draw(e.data as Blob, m);
        }
      };
      s.onclose = (e) => {
        if (s !== ws.current || closed) return;
        setLive(false);
        if (e.code === 4403 || retries > 30) return void endRef.current(L("הסשן נגמר.", "The session ended."));
        retry = setTimeout(connect, Math.min(4000, 500 * 2 ** retries++));
      };
    };
    connect();
    // A link that went silent (pictures come at least twice a second) is closed and opened again.
    const watch = setInterval(() => {
      if (ws.current?.readyState === WebSocket.OPEN && Date.now() - lastMsg > 15_000) ws.current.close();
    }, 4000);
    return () => {
      closed = true;
      clearTimeout(retry);
      clearInterval(watch);
      clearInterval(pinger);
      try {
        decoder?.close();
      } catch {
        // already closed
      }
      ws.current?.close();
    };
  }, [token]);

  /** Sends one input: on the live link, or (while it is down) as one request. */
  const send = (input: Input) => {
    const s = ws.current;
    if (s?.readyState === WebSocket.OPEN) return s.send(JSON.stringify({ t: "input", input }));
    void api<{ ok: boolean }>("/api/remote-desktop/input", { method: "POST", body: { s: token, input } }).then(undefined, (e: Error) => endRef.current(e.message));
  };
  /** The monitor of the picture on screen and its size, for a point on it. */
  const on = (): On => {
    const d = shown.current.display;
    return d === "all" ? {} : { d, pw: nat.current.w, ph: nat.current.h };
  };
  const key = (name: string) => {
    const combo = [...modsRef.current, name].join("+");
    setModsBoth([]);
    send({ kind: "key", combo });
  };
  const setModsBoth = (m: string[]) => {
    modsRef.current = m;
    setMods(m);
  };

  // ---- touch ----
  const pointers = useRef(new Map<number, Pt>());
  const g = useRef({
    kind: "idle" as "idle" | "one" | "two" | "done",
    t0: 0,
    moved: 0,
    last: { x: 0, y: 0 },
    lastT: 0,
    long: undefined as ReturnType<typeof setTimeout> | undefined,
    longFired: false,
    dragFrom: null as Pt | null,
    dist0: 0,
    dist: 0,
    mid: { x: 0, y: 0 },
    zooming: false,
    acc: 0,
    lastTap: { t: 0, x: 0, y: 0 },
    sentMove: 0,
    moveTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    idle: undefined as ReturnType<typeof setTimeout> | undefined,
    lastView: 0,
    edge: { edge: null as Edge | null, px: 0 },
  });
  /** Tells the PC the user is touching (more pictures per second); it drops back by itself a few seconds after. */
  const touching = () => {
    const t = g.current;
    if (Date.now() - t.lastView > 1000) {
      t.lastView = Date.now();
      sendView(true);
    }
    clearTimeout(t.idle);
    t.idle = setTimeout(() => (t.lastView = 0, sendView(false)), 2500);
  };
  /** The cursor's move to the PC: the latest place, at most every {@link MOVE_MS}. */
  const queueMove = () => {
    const t = g.current;
    if (t.moveTimer) return;
    t.moveTimer = setTimeout(() => {
      t.moveTimer = undefined;
      send({ kind: "move", x: Math.round(cursor.current.x), y: Math.round(cursor.current.y), ...on() });
    }, Math.max(0, MOVE_MS - (Date.now() - t.sentMove)));
    t.sentMove = Date.now();
  };
  const rel = (e: React.PointerEvent): Pt => {
    const r = box.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const pic = (p: Pt) => toPicture(p, view.current, fit.current, nat.current);
  /** Where a click goes: at the cursor in trackpad mode, at the finger in touch mode. */
  const target = (p: Pt) => (modeRef.current === "trackpad" ? { x: Math.round(cursor.current.x), y: Math.round(cursor.current.y) } : pic(p));

  const down = (e: React.PointerEvent) => {
    if (!nat.current.w) return;
    box.current!.setPointerCapture(e.pointerId);
    const p = rel(e);
    pointers.current.set(e.pointerId, p);
    const t = g.current;
    touching();
    clearTimeout(t.long);
    if (pointers.current.size === 1) {
      Object.assign(t, { kind: "one", t0: Date.now(), moved: 0, last: p, lastT: Date.now(), longFired: false, dragFrom: null });
      t.long = setTimeout(() => {
        if (t.moved > 10) return;
        t.longFired = true;
        navigator.vibrate?.(15);
        if (modeRef.current === "trackpad") {
          // Long press then move: the PC's left button goes down at the cursor and stays down until the finger lets go.
          t.dragFrom = { ...cursor.current };
          send({ kind: "down", x: Math.round(cursor.current.x), y: Math.round(cursor.current.y), ...on() });
        } else if (onPicture(p, view.current, fit.current)) send({ kind: "right", ...pic(p), ...on() });
      }, LONG_MS);
    } else if (pointers.current.size === 2 && t.kind !== "done") {
      const [a, b] = [...pointers.current.values()];
      const { dist, mid } = pair(a!, b!);
      Object.assign(t, { kind: "two", t0: Date.now(), moved: 0, dist0: dist, dist, mid, zooming: false, acc: 0, dragFrom: null });
    }
  };

  const move = (e: React.PointerEvent) => {
    const t = g.current;
    if (!pointers.current.has(e.pointerId)) return;
    const p = rel(e);
    pointers.current.set(e.pointerId, p);
    touching();
    if (t.kind === "one") {
      const d = { x: p.x - t.last.x, y: p.y - t.last.y };
      const now = Date.now();
      t.moved += Math.hypot(d.x, d.y);
      const dt = now - t.lastT;
      t.last = p;
      t.lastT = now;
      if (t.moved <= 10 && !t.dragFrom) return;
      if (modeRef.current === "trackpad") {
        cursor.current = moveCursor(cursor.current, d, dt, view.current, fit.current, nat.current);
        // Pushing the cursor against an edge that has a monitor beyond it: the viewer follows to that monitor.
        const push = edgePush(cursor.current, d, nat.current, t.edge);
        t.edge = push.acc;
        if (push.fire && !t.dragFrom && monitorsRef.current.length > 1 && shown.current.display !== "all") {
          const n = neighbour(monitorsRef.current.map((m2) => ({ id: m2.id, x: m2.x, y: m2.y, width: m2.width, height: m2.height })), shown.current.display, push.fire, { u: cursor.current.x / nat.current.w, v: cursor.current.y / nat.current.h });
          if (n) {
            pendingCursor.current = { u: n.u, v: n.v };
            navigator.vibrate?.(10);
            pickMonitor(n.id);
          }
        }
        view.current = followCursor(view.current, cursor.current, fit.current, nat.current, vp.current);
        apply();
        queueMove();
      } else if (view.current.s > 1) {
        view.current = panBy(view.current, d, fit.current, vp.current);
        apply();
      }
    } else if (t.kind === "two" && pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const { dist, mid } = pair(a!, b!);
      const dm = { x: mid.x - t.mid.x, y: mid.y - t.mid.y };
      t.moved += Math.hypot(dm.x, dm.y) + Math.abs(dist - t.dist);
      // Fingers moving apart or together: zoom (and pan with them). Fingers moving together: scroll (trackpad, or touch
      // at zoom 1) or pan (zoomed in).
      if (t.zooming || Math.abs(dist - t.dist0) > 14) {
        t.zooming = true;
        if (t.dist > 0) view.current = zoomAround(view.current, dist / t.dist, mid, dm, fit.current, vp.current);
        apply();
      } else if (modeRef.current === "trackpad" || view.current.s <= 1) {
        const w = wheelSteps(t.acc, dm.y);
        t.acc = w.rest;
        if (w.steps) send({ kind: "scroll", ...(modeRef.current === "trackpad" ? { x: Math.round(cursor.current.x), y: Math.round(cursor.current.y) } : pic(mid)), amount: Math.max(-20, Math.min(20, w.steps)), ...on() });
      } else {
        view.current = panBy(view.current, dm, fit.current, vp.current);
        apply();
      }
      t.dist = dist;
      t.mid = mid;
    }
  };

  const up = (e: React.PointerEvent) => {
    const t = g.current;
    const p = rel(e);
    pointers.current.delete(e.pointerId);
    clearTimeout(t.long);
    touching();
    const left = pointers.current.size;
    if (t.kind === "one" && left === 0) {
      if (t.dragFrom) {
        // The trackpad's drag ends: the button goes up where the cursor is (a move still waiting is dropped).
        clearTimeout(t.moveTimer);
        t.moveTimer = undefined;
        send({ kind: "up", x: Math.round(cursor.current.x), y: Math.round(cursor.current.y), ...on() });
      } else if (!t.longFired && isTap(t.moved, Date.now() - t.t0)) tap(p);
      t.kind = "idle";
    } else if (t.kind === "two") {
      // Two fingers down and up quickly without moving: a right click.
      if (left === 1 && !t.zooming && isTap(t.moved, Date.now() - t.t0, 14, 350)) send({ kind: "right", ...target(t.mid), ...on() });
      if (view.current.s < 1.03) fitToScreen();
      else sendView(true);
      t.kind = left === 0 ? "idle" : "done";
    } else if (left === 0) t.kind = "idle";
  };

  /** A tap: a click (a second one within 300 ms is a double click). A double tap in the black margin fits the picture. */
  const tap = (p: Pt) => {
    const t = g.current;
    const now = Date.now();
    const second = now - t.lastTap.t < 300 && Math.hypot(p.x - t.lastTap.x, p.y - t.lastTap.y) < 40;
    t.lastTap = second ? { t: 0, x: 0, y: 0 } : { t: now, x: p.x, y: p.y };
    if (!onPicture(p, view.current, fit.current) && modeRef.current === "touch") {
      if (second) fitToScreen();
      return;
    }
    send({ kind: second ? "double" : "click", ...target(p), ...on() });
  };

  // ---- full screen ----
  const toggleFull = () => {
    const el = desk.current;
    if (!el) return;
    if (full) {
      if (fullscreenElement()) void (document.exitFullscreen?.() ?? (document as unknown as { webkitExitFullscreen?: () => void }).webkitExitFullscreen?.());
      return setFull(false);
    }
    // The page covers everything either way (a phone with no Fullscreen API gets only this); the API hides the browser's bars too.
    setFull(true);
    setHud(false);
    const req = el.requestFullscreen ?? (el as unknown as { webkitRequestFullscreen?: () => Promise<void> }).webkitRequestFullscreen;
    try {
      void Promise.resolve(req?.call(el)).catch(() => undefined);
    } catch {
      // the page cover stays
    }
  };
  useEffect(() => {
    const sync = () => {
      if (!fullscreenElement()) setFull(false);
    };
    document.addEventListener("fullscreenchange", sync);
    document.addEventListener("webkitfullscreenchange", sync);
    return () => {
      document.removeEventListener("fullscreenchange", sync);
      document.removeEventListener("webkitfullscreenchange", sync);
    };
  }, []);
  useEffect(() => {
    if (!full) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
      if (fullscreenElement()) void document.exitFullscreen?.();
    };
  }, [full]);
  useEffect(() => {
    layout();
  }, [full, kbd, hud]);

  // ---- keyboard ----
  /** What the phone's keyboard typed into the hidden input, sent to the PC (a Backspace shows as an empty value). */
  const flush = () => {
    const el = keys.current;
    if (!el || composing.current) return;
    const v = el.value;
    if (v === "") key("backspace");
    else {
      const typed = v.startsWith(SENTINEL) ? v.slice(SENTINEL.length) : v;
      if (typed) {
        if (modsRef.current.length && typed.length === 1) key(typed.toLowerCase());
        else send({ kind: "type", text: typed });
      }
    }
    el.value = SENTINEL;
  };
  const openKeyboard = () => {
    const open = !kbd;
    setKbd(open);
    const el = keys.current;
    if (open && el) {
      el.value = SENTINEL;
      el.focus();
    } else el?.blur();
  };
  const toggleMod = (m: string) => setModsBoth(modsRef.current.includes(m) ? modsRef.current.filter((x) => x !== m) : [...modsRef.current, m]);

  // "Draw a change": the picture on screen now, copied and marked up.
  const drawChange = () =>
    canvas.current?.toBlob((b) => (b ? setFrozen(URL.createObjectURL(b)) : toast(L("לא הצלחתי לקחת את התמונה.", "Could not take the picture."))), "image/png");
  const endDraw = () => {
    if (frozen) URL.revokeObjectURL(frozen);
    setFrozen(null);
  };
  const mid = () => ({ x: Math.round(nat.current.w / 2), y: Math.round(nat.current.h / 2) });

  const picker = monitors.length > 1 && <MonitorPicker token={token} monitors={monitors} current={mon && (mon === "all" || monitors.some((m) => m.id === mon)) ? mon : shown.current.display} onPick={pickMonitor} defaultId={defaultMon} onDefault={(id) => void makeDefault(id)} />;
  /** Wakes the PC's monitors (a mouse nudge in place, no click); the next lit picture shows "Screen is on". */
  const wakeScreen = () => {
    wakeOn("tap");
    void api<{ ok: boolean }>("/api/remote-desktop/wake", { method: "POST", body: { s: token } }).then((r) => !r.ok && wakeOn("refused"), () => wakeOn("refused"));
  };
  /** "Retry now": the PC tries the capture at once instead of after its pause. */
  const retryCapture = () => {
    const s = ws.current;
    if (s?.readyState === WebSocket.OPEN) s.send(JSON.stringify({ t: "retry" }));
    setNoteAt(Date.now());
  };
  const stopWatching = () => void api("/api/remote-desktop/end", { method: "POST" }).finally(() => endRef.current());
  /** One tap: the computer stops taking and sending pictures at once (or starts again); mouse and keyboard keep working. */
  const togglePrivacy = () => {
    const next = !privacy;
    setPrivacy(next);
    const s = ws.current;
    if (s?.readyState === WebSocket.OPEN) return s.send(JSON.stringify({ t: "privacy", on: next }));
    void api<{ privacy?: boolean }>("/api/remote-desktop/privacy", { method: "POST", body: { s: token, on: next } }).then((r) => setPrivacy(r.privacy === true), (e: Error) => endRef.current(e.message));
  };
  const privacyNote = privacy && (
    <div className="remote-note row wrap" role="status">
      <span className="remote-note-icon" aria-hidden="true">⏸</span>
      <div className="grow remote-note-text">
        <b>{L("השיתוף מושהה", "Sharing is paused")}</b>
        <p className="small">{L("המחשב לא מצלם ולא שולח את המסך. העכבר והמקלדת עדיין עובדים.", "The computer is not capturing or sending its screen. Mouse and keyboard still work.")}</p>
      </div>
      <button type="button" className="primary" onClick={togglePrivacy}>▶ {L("המשך שיתוף", "Resume")}</button>
    </div>
  );

  // The note above the picture (brief 09): never colour alone (icon + words), buttons 44 px, text wraps at 390 px.
  const note = screenNote === "dark" ? (
    <div className="remote-note remote-wake row wrap" role="status">
      <span className="remote-note-icon" aria-hidden="true">☾</span>
      <div className="grow remote-note-text">
        <b>{wake === "failed" ? L("לא הצלחתי להעיר את המסך", "Could not wake the screen") : L("מסכי המחשב כבויים", "The computer's screens are off")}</b>
        <p className="small">{wake === "failed" ? L("אפשר לנסות שוב, לגעת במסך או להקליד משהו. אם המחשב נעול, את מסך הנעילה אי אפשר לצלם.", "Try again, tap the picture or type something. If the PC is locked, the lock screen cannot be captured.") : L("המחשב נשאר ער בזמן הצפייה.", "Keeping it awake while you watch.")}</p>
      </div>
      <button type="button" className="primary" disabled={wake === "waking"} onClick={wakeScreen}>{wake === "waking" ? L("מעיר…", "Waking…") : wake === "failed" ? L("נסה שוב", "Try again") : `☀ ${L("העיר את המסך", "Wake the screen")}`}</button>
      <button type="button" onClick={stopWatching}>{L("עצור", "Stop")}</button>
    </div>
  ) : screenNote ? (
    <div className="remote-note row wrap" role="status">
      <span className="remote-note-icon" aria-hidden="true">{screenNote === "no-display" ? "▭" : "⟳"}</span>
      <div className="grow remote-note-text">
        <b>{screenNote === "no-display" ? L(`לא נמצא מסך. מנסה שוב בעוד ${retryIn(noteAt, Date.now(), retryMs.current)} ש׳…`, `No screen found. Trying again in ${retryIn(noteAt, Date.now(), retryMs.current)} s…`) : L(`מנסה שוב בעוד ${retryIn(noteAt, Date.now(), retryMs.current)} ש׳…`, `Trying again in ${retryIn(noteAt, Date.now(), retryMs.current)} s…`)}</b>
        <p className="small">{SCREEN_NOTES[screenNote]()}</p>
      </div>
      <button type="button" onClick={retryCapture}>{L("נסה עכשיו", "Retry now")}</button>
    </div>
  ) : wake === "on" ? (
    <div className="remote-note row wrap" role="status"><span className="remote-note-icon" aria-hidden="true">✓</span><b className="grow">{L("המסך פעיל", "Screen is on")}</b></div>
  ) : null;

  const bar = (
    <div className="remote-keys row wrap">
      <div className="row remote-modes" role="tablist" aria-label={L("מצב קלט", "Input mode")}>
        <button type="button" role="tab" aria-selected={mode === "touch"} className={mode === "touch" ? "primary" : ""} onClick={() => setMode("touch")}>{L("מגע", "Touch")}</button>
        <button type="button" role="tab" aria-selected={mode === "trackpad"} className={mode === "trackpad" ? "primary" : ""} onClick={() => setMode("trackpad")}>{L("משטח עקיבה", "Trackpad")}</button>
      </div>
      <button type="button" aria-pressed={kbd} aria-label={L("מקלדת", "Keyboard")} className={kbd ? "primary" : ""} onClick={openKeyboard}>⌨</button>
      {zoomed && <button type="button" onClick={fitToScreen}>{L("התאם למסך", "Fit")}</button>}
      <button type="button" aria-label={full ? L("יציאה ממסך מלא", "Exit full screen") : L("מסך מלא", "Full screen")} onClick={toggleFull}>{full ? "⤡" : "⤢"}</button>
      {kbd && (
        <div className="remote-extra row wrap" dir="ltr">
          {EXTRA.map(([label, k, en]) => (
            <button key={k} type="button" aria-label={en} onPointerDown={(e) => e.preventDefault()} onClick={() => key(k)}>{label}</button>
          ))}
          {MODS.map((m) => (
            <button key={m} type="button" aria-pressed={mods.includes(m)} className={mods.includes(m) ? "primary" : ""} onPointerDown={(e) => e.preventDefault()} onClick={() => toggleMod(m)}>{m === "ctrl" ? "Ctrl" : "Alt"}</button>
          ))}
          <button type="button" onPointerDown={(e) => e.preventDefault()} onClick={() => key("enter")}>Enter</button>
          <button type="button" aria-label="Backspace" onPointerDown={(e) => e.preventDefault()} onClick={() => key("backspace")}>⌫</button>
        </div>
      )}
      <form className="row grow" onSubmit={(e) => { e.preventDefault(); if (text) send({ kind: "type", text }); setText(""); }}>
        <input className="grow" dir="auto" value={text} onChange={(e) => setText(e.target.value)} placeholder={L("להקליד במחשב…", "Type on the computer…")} aria-label={L("טקסט להקלדה", "Text to type")} />
        <button type="submit">↵</button>
      </form>
      {[["Ctrl+C", "ctrl+c"], ["Ctrl+V", "ctrl+v"], ["Ctrl+Z", "ctrl+z"]].map(([label, combo]) => (
        <button key={combo} type="button" onClick={() => send({ kind: "key", combo: combo! })}>{label}</button>
      ))}
      <button type="button" aria-label={L("גלול למעלה", "Scroll up")} onClick={() => send({ kind: "scroll", ...mid(), amount: -5, ...on() })}>▲</button>
      <button type="button" aria-label={L("גלול למטה", "Scroll down")} onClick={() => send({ kind: "scroll", ...mid(), amount: 5, ...on() })}>▼</button>
      <button type="button" disabled={!live} onClick={drawChange}>✎ {L("לצייר שינוי", "Draw a change")}</button>
      <button type="button" aria-pressed={privacy} onClick={togglePrivacy}>{privacy ? `▶ ${L("המשך שיתוף", "Resume")}` : `⏸ ${L("עצור שיתוף", "Pause sharing")}`}</button>
      <button type="button" className="danger" onClick={() => void api("/api/remote-desktop/end", { method: "POST" }).finally(() => endRef.current())}>{L("נתק", "Disconnect")}</button>
    </div>
  );

  return (
    <div ref={desk} className={`remote-desk${full ? " full" : ""}`}>
      {(!full || hud) && picker}
      {privacyNote}
      {!privacy && note}
      <div
        ref={box}
        className="remote-screen"
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onContextMenu={(e) => e.preventDefault()}
      >
        <canvas ref={canvas} role="img" aria-label={L("המסך של המחשב", "The computer's screen")} />
        <div ref={curEl} className="remote-cursor" aria-hidden="true" />
        {!live && <p className="muted remote-wait">{L("מתחבר…", "Connecting…")}</p>}
        {full && (
          <div className="remote-hud row">
            <button type="button" aria-label={L("יציאה ממסך מלא", "Exit full screen")} onClick={toggleFull}>⤡</button>
            <button type="button" aria-label={L("פקדים", "Controls")} aria-expanded={hud} onClick={() => setHud(!hud)}>☰</button>
          </div>
        )}
      </div>
      {(!full || hud) && bar}
      {/* The phone's keyboard types here; each change goes to the PC at once and the input is emptied. */}
      <input
        ref={keys}
        className="rbrowser-input"
        aria-label={L("הקלדה במחשב", "Typing on the computer")}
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
            key(e.key === "Enter" ? "enter" : "tab");
          }
        }}
        onBlur={() => setKbd(false)}
      />
      {frozen && <DrawChange src={frozen} onClose={endDraw} />}
    </div>
  );
}

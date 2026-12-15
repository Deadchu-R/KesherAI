import { useCallback, useEffect, useRef, useState, type PointerEvent, type WheelEvent } from "react";
import { api, apiResponse, withToken } from "./api";
import { closePanel } from "./ArtifactPanel";
import { getLocale, he$ } from "./i18n";
import type { SurfacePanelProps } from "./surfaces";

const ROOT = "/api/phones/control";
const L = (he: string, en: string) => getLocale() === "he" ? he$(he) : en;
const KEYS = { Escape: "BACK", Home: "HOME", Enter: "ENTER", Backspace: "DEL", ArrowUp: "DPAD_UP", ArrowDown: "DPAD_DOWN", ArrowLeft: "DPAD_LEFT", ArrowRight: "DPAD_RIGHT" } as const;
type Recording = { state: "idle" | "recording" | "ready" | "failed"; error?: string };
type Point = { x: number; y: number };

function point(image: HTMLImageElement, clientX: number, clientY: number): Point {
  const box = image.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(image.naturalWidth - 1, Math.floor((clientX - box.left) * image.naturalWidth / box.width))),
    y: Math.max(0, Math.min(image.naturalHeight - 1, Math.floor((clientY - box.top) * image.naturalHeight / box.height))),
  };
}

/** Renders the device picker and the controls shared by Settings and chat. */
export function AndroidControl() {
  const [devices, setDevices] = useState<string[]>([]);
  const [serial, setSerial] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError("");
    try {
      const result = await api<{ devices: string[] }>(ROOT + "/devices", { signal, cache: "no-store" });
      if (signal?.aborted) return;
      setDevices(result.devices);
      setSerial((current) => result.devices.includes(current) ? current : result.devices.length === 1 ? result.devices[0]! : "");
    } catch (e) {
      if (!signal?.aborted) setError(String((e as Error).message));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);
  useEffect(() => {
    const abort = new AbortController();
    void refresh(abort.signal);
    return () => abort.abort();
  }, [refresh]);
  return <section className="card stack" onDragOver={(e) => e.preventDefault()} onDrop={(e) => e.preventDefault()}>
    <div className="row">
      <label className="stack" style={{ minWidth: 0, maxWidth: "100%" }}>{L("מכשיר Android", "Android device")} <select value={serial} onChange={(e) => setSerial(e.target.value)}>
        <option value="">{L("בחרו מכשיר", "Select device")}</option>
        {devices.map((id) => <option key={id} value={id}>{id}</option>)}
      </select></label>
      <button type="button" disabled={loading} onClick={() => void refresh()}>{L("רענון מכשירים", "Refresh devices")}</button>
    </div>
    {error && <p role="alert" dir="auto">{error}</p>}
    {!loading && !error && devices.length === 0 && <p>{L("חברו מכשיר ב-USB ואשרו ניפוי באגים בחלון שמופיע במכשיר.", "Connect a phone by USB and authorize debugging on the phone.")}</p>}
    {serial && <AndroidDeviceControls key={serial} path={ROOT + "/" + encodeURIComponent(serial)} />}
  </section>;
}

function AndroidDeviceControls({ path }: { path: string }) {
  const [frame, setFrame] = useState("");
  const [screenError, setScreenError] = useState("");
  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [recording, setRecording] = useState<Recording>({ state: "idle" });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const pending = useRef(false);
  const gesture = useRef<{ id: number; start: Point; time: number; width: number; height: number } | undefined>(undefined);
  const imageWheel = useCallback((image: HTMLImageElement | null) => {
    if (!image) return;
    const preventPageScroll = (event: globalThis.WheelEvent) => {
      if (!event.ctrlKey) event.preventDefault();
    };
    image.addEventListener("wheel", preventPageScroll, { passive: false });
    return () => image.removeEventListener("wheel", preventPageScroll);
  }, []);

  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (!document.hidden && !gesture.current) {
        try {
          const response = await apiResponse(path + "/screen", { signal: AbortSignal.any([abort.signal, AbortSignal.timeout(20_000)]) });
          const blob = await response.blob();
          if (abort.signal.aborted) return;
          if (!gesture.current) setFrame(URL.createObjectURL(blob));
          setScreenError("");
        } catch (e) {
          if (!abort.signal.aborted) setScreenError((e as Error).message);
        }
      }
      if (!abort.signal.aborted) timer = setTimeout(() => void poll(), 500);
    };
    void poll();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [path]);
  useEffect(() => () => { if (frame) URL.revokeObjectURL(frame); }, [frame]);

  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await api<Recording>(path + "/recording", { signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10_000)]) });
        if (!abort.signal.aborted) setRecording(next);
      } catch {
        // A failed status read is retried on the next poll.
      }
      if (!abort.signal.aborted) timer = setTimeout(() => void poll(), 1500);
    };
    void poll();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [path]);

  const run = async (operation: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try { await operation(); } catch (e) { setError((e as Error).message); }
    finally { pending.current = false; setBusy(false); }
  };
  const input = (body: Record<string, unknown>) => api<{ mode?: string }>(path + "/input", { method: "POST", body });
  const send = (body: Record<string, unknown>) => void run(async () => { await input(body); });
  const key = (value: string) => send({ kind: "key", key: value });

  const down = (e: PointerEvent<HTMLImageElement>) => {
    const image = e.currentTarget;
    if (!e.isPrimary || e.button !== 0 || pending.current || screenError || !image.naturalWidth || !image.complete) return;
    image.focus();
    image.setPointerCapture(e.pointerId);
    gesture.current = { id: e.pointerId, start: point(image, e.clientX, e.clientY), time: performance.now(), width: image.naturalWidth, height: image.naturalHeight };
  };
  const up = (e: PointerEvent<HTMLImageElement>) => {
    const drag = gesture.current;
    if (drag?.id !== e.pointerId) return;
    gesture.current = undefined;
    if (drag.width !== e.currentTarget.naturalWidth || drag.height !== e.currentTarget.naturalHeight) return;
    const end = point(e.currentTarget, e.clientX, e.clientY);
    const ms = Math.round(Math.min(2000, Math.max(50, performance.now() - drag.time)));
    const tap = Math.hypot(end.x - drag.start.x, end.y - drag.start.y) < 10 && ms < 450;
    send(tap ? { kind: "tap", ...drag.start } : { kind: "swipe", ...drag.start, toX: end.x, toY: end.y, ms });
  };
  const wheel = (e: WheelEvent<HTMLImageElement>) => {
    const { naturalWidth: width, naturalHeight: height } = e.currentTarget;
    if (!width || !height || (!e.deltaX && !e.deltaY) || e.ctrlKey || gesture.current || screenError) return;
    const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY);
    const direction = Math.sign(horizontal ? e.deltaX : e.deltaY);
    const [x, y] = [Math.floor(width / 2), Math.floor(height / 2)];
    const dx = horizontal ? Math.round(width * 0.18) * direction : 0;
    const dy = horizontal ? 0 : Math.round(height * 0.18) * direction;
    send({ kind: "swipe", x: x + dx, y: y + dy, toX: x - dx, toY: y - dy, ms: 180 });
  };
  const transfer = () => void run(async () => {
    for (const file of files) {
      await apiResponse(path + "/transfer?name=" + encodeURIComponent(file.name), {
        method: "POST", headers: { "Content-Type": "application/x-kesher-android-file" }, body: file,
      });
      setFiles((remaining) => remaining.filter((item) => item !== file));
    }
    setMessage(L("הקבצים הועברו למכשיר.", "Files transferred to the device."));
  });
  const record = (stop: boolean) => void run(async () => {
    setRecording(await api<Recording>(path + "/recording" + (stop ? "/stop" : ""), { method: "POST" }));
  });
  const sendText = (mode: "auto" | "share") => void run(async () => {
    const result = await input({ kind: "text", text, mode });
    setText("");
    setMessage(result.mode === "share"
      ? L("בחרו יעד לשיתוף במכשיר.", "Choose where to share the text on Android.")
      : L("הטקסט נשלח למכשיר.", "Text sent to Android."));
  });

  return <>
    {screenError && <p role="alert" dir="auto">{screenError}</p>}
    {frame && <img ref={imageWheel} src={frame} alt={L("מסך המכשיר. אפשר לגעת, לגרור ולגלול.", "Android screen. Tap, drag or scroll.")}
      style={{ display: "block", maxWidth: "100%", maxHeight: "52dvh", width: "auto", height: "auto", alignSelf: "center", touchAction: "none", userSelect: "none" }}
      tabIndex={0} draggable={false} onPointerDown={down} onPointerUp={up} onLostPointerCapture={() => { gesture.current = undefined; }}
      onPointerCancel={() => { gesture.current = undefined; }} onWheel={wheel}
      onKeyDown={(e) => {
        const value = KEYS[e.key as keyof typeof KEYS];
        if (typeof value !== "string" || e.ctrlKey || e.metaKey || e.altKey) return;
        e.preventDefault();
        e.stopPropagation();
        key(value);
      }} />}
    <div className="row">
      <button type="button" disabled={busy} onClick={() => key("BACK")}>{L("חזרה", "Back")}</button>
      <button type="button" disabled={busy} onClick={() => key("HOME")}>{L("בית", "Home")}</button>
      <button type="button" disabled={busy} onClick={() => key("APP_SWITCH")}>{L("אפליקציות אחרונות", "Recents")}</button>
      <button type="button" disabled={busy} onClick={() => key("PASTE")}>{L("הדבקה במכשיר", "Paste on Android")}</button>
    </div>
    <label className="stack">{L("טקסט למכשיר", "Text to send")}
      <textarea style={{ width: "100%" }} dir="auto" rows={2} maxLength={4000} value={text} disabled={busy} onChange={(e) => setText(e.target.value)} />
    </label>
    <div className="row">
      <button type="button" disabled={busy || !text} onClick={() => sendText("auto")}>{L("שליחת טקסט", "Send text")}</button>
      <button type="button" disabled={busy || !text} onClick={() => sendText("share")}>{L("שיתוף טקסט ב-Android", "Share text on Android")}</button>
    </div>
    <div className="card stack" onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = busy ? "none" : "copy"; }}
      onDrop={(e) => { e.preventDefault(); if (!busy) setFiles(Array.from(e.dataTransfer.files)); }}>
      <label className="stack">{L("גררו APK להתקנה או קבצים לתיקיית ההורדות במכשיר", "Drop APKs to install or files to send to Android Downloads")}
        <input type="file" multiple disabled={busy} onChange={(e) => { setFiles(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
      </label>
      {files.length > 0 && <><ul style={{ overflowWrap: "anywhere" }}>{files.map((file, index) => <li key={index} dir="auto">{file.name}</li>)}</ul>
        <button type="button" disabled={busy} onClick={transfer}>{L("העברה והתקנת APK", "Transfer files and install APKs")}</button></>}
    </div>
    <div className="row">
      <button type="button" disabled={busy} onClick={() => record(recording.state === "recording")}>
        {recording.state === "recording" ? L("עצירת הקלטה", "Stop recording") : L("הקלטת MP4 (עד 3 דקות)", "Record MP4 (up to 3 minutes)")}
      </button>
      {recording.state === "ready" && <a href={withToken(path + "/recording/download")} download="android-recording.mp4">{L("הורדת MP4", "Download MP4")}</a>}
    </div>
    {(error || recording.error) && <p role="alert" dir="auto">{error || recording.error}</p>}
    {message && <p role="status">{message}</p>}
  </>;
}

/** Opens the same Android controls in the chat's side panel or full screen. */
export function AndroidControlPanel({ item, full, onFull }: SurfacePanelProps) {
  return <>
    <div className="artifact-bar">
      <button type="button" onClick={closePanel}>{item.convId ? L("חזרה לצ׳אט", "Back to chat") : L("סגירה", "Close")}</button>
      <strong className="grow">{L("שליטה ב-Android", "Android control")}</strong>
      <button type="button" className="artifact-wide-only" aria-pressed={full} onClick={onFull}>
        {full ? L("תצוגת צד", "Side panel") : L("מסך מלא", "Full screen")}
      </button>
    </div>
    <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: 12 }}><AndroidControl /></div>
  </>;
}

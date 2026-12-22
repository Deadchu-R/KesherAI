import { useEffect, useRef, useState } from "react";
import type { SceneEngine } from "@kesher/shared";
import { api, isRemote, withToken } from "./api";
import { getLocale, he$ } from "./i18n";
import { onFrameSend, setPendingFrame, setFramePair } from "./scene-frame";
import { frameFit, imageCostText, imageTokens, isLocalLocation, liveViewDefault, modelSeesDefault, PROVIDER_LONG_EDGE, stepBudget, tokenProvider, type FrameSize } from "./scene-live";
import { useModels } from "./useModels";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
/** Pause between one frame arriving and the next being asked for: about 3 frames a second at most. */
const POLL_MS = 300;
/** Pause after a failure (no editor yet): the placeholder stays and the editor is tried again now and then. */
const RETRY_MS = 4000;
const KEY_VIEW = "kesher.sceneLive.view";
const KEY_SEES = "kesher.sceneLive.sees";
const KEY_PAIR = "kesher.sceneLive.pair";
/** The width `?w=` asks the server for (S5): the remote phone gets a downscaled frame from the server. */
const REMOTE_W = 960;

/** A switch the user chose before ("1" / "0"), or undefined for "follow the default". */
const stored = (key: string): boolean | undefined => {
  try { const v = localStorage.getItem(key); return v === null ? undefined : v === "1"; } catch { return undefined; }
};
const remember = (key: string, on: boolean) => { try { localStorage.setItem(key, on ? "1" : "0"); } catch { /* private mode: the choice lasts for this visit only */ } };

/** The phone: a narrow screen or a remote browser (frames travel over the network). */
const onPhone = (): boolean => isRemote() || matchMedia("(max-width: 700px)").matches;

/**
 * Downscales a PNG frame to the provider's picture ceiling and encodes it as JPEG (what the model and the pane get):
 * a frame that already fits the ceiling (e.g. a 1280x720 capture on every provider here) is kept as it is, so the
 * downscale never loses pixels the model would have seen.
 *
 * @param png - The captured frame.
 * @param provider - The chat model's provider (the ceiling, from {@link tokenProvider}).
 * @returns The JPEG and the size the model sees, or undefined for an empty frame.
 */
async function toJpeg(png: Blob, provider: Parameters<typeof frameFit>[0]): Promise<{ jpeg: Blob; size: FrameSize } | undefined> {
  const bmp = await createImageBitmap(png);
  const size = frameFit(provider, bmp.width, bmp.height);
  if (!size.w) { bmp.close(); return undefined; }
  const canvas = document.createElement("canvas");
  canvas.width = size.w;
  canvas.height = size.h;
  canvas.getContext("2d")?.drawImage(bmp, 0, 0, size.w, size.h);
  bmp.close();
  const jpeg = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/jpeg", 0.8));
  return jpeg ? { jpeg, size } : undefined;
}

/** What the live frames loop reports: the newest frame, its size, the frames a second, or that no editor answers. */
interface Feed { url?: string; size?: FrameSize; fps: number; down: boolean }

/**
 * Polls the engine's newest frame a few times a second while `active`; stops at once when `active` turns false (the
 * pane hidden, the switch off, the panel closed). Frames arrive one at a time (the next is asked for after the last).
 *
 * @param engine - The engine to ask.
 * @param active - Poll only while true.
 * @param provider - The chat model's provider; frames are downscaled to its ceiling.
 * @param onFrame - Gets every downscaled JPEG frame (to keep it for the model).
 * @returns The newest frame and its fps.
 */
function useFrames(engine: SceneEngine, active: boolean, provider: Parameters<typeof frameFit>[0], onFrame: (jpeg: Blob) => void): Feed {
  const [feed, setFeed] = useState<Feed>({ fps: 0, down: false });
  const cb = useRef(onFrame);
  cb.current = onFrame;
  useEffect(() => {
    if (!active) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let url: string | undefined;
    const stamps: number[] = [];
    const tick = async () => {
      let wait = POLL_MS;
      try {
        const list = await api<{ projects: { engine: string; path: string }[] }>("/api/games");
        const project = list.projects.find((p) => p.engine === engine);
        if (!project) throw new Error("no project");
        const res = await fetch(withToken(`/api/games/screenshot${isRemote() ? `?w=${REMOTE_W}` : ""}`), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ engine, project: project.path, view: "scene", engineOnly: true }) });
        if (!res.ok) throw new Error(String(res.status));
        const frame = await toJpeg(await res.blob(), provider);
        if (!alive) return;
        if (!frame) throw new Error("empty frame");
        const now = Date.now();
        stamps.push(now);
        while (stamps.length && now - stamps[0]! > 3000) stamps.shift();
        const prev = url;
        url = URL.createObjectURL(frame.jpeg);
        if (prev) URL.revokeObjectURL(prev);
        cb.current(frame.jpeg);
        setFeed({ url, size: frame.size, fps: Math.round((stamps.length / 3) * 10) / 10, down: false });
      } catch {
        wait = RETRY_MS;
        if (alive) setFeed((f) => (f.down ? f : { ...f, fps: 0, down: true }));
      }
      if (alive) timer = setTimeout(() => void tick(), wait);
    };
    void tick();
    return () => { alive = false; clearTimeout(timer); if (url) URL.revokeObjectURL(url); };
  }, [engine, active, provider]);
  return feed;
}

/** Whether an element is on screen (and the tab is shown): the live view polls only then. */
function useVisible(el: React.RefObject<HTMLElement | null>): boolean {
  const [seen, setSeen] = useState(true);
  const [tab, setTab] = useState(() => document.visibilityState === "visible");
  useEffect(() => {
    const node = el.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((e) => setSeen(e.some((x) => x.isIntersecting)));
    io.observe(node);
    const vis = () => setTab(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", vis);
    return () => { io.disconnect(); document.removeEventListener("visibilitychange", vis); };
  }, [el]);
  return seen && tab;
}

/** One labelled switch (a checkbox styled as the app's switches). */
function Toggle({ on, onChange, label, note }: { on: boolean; onChange: (v: boolean) => void; label: string; note?: string }) {
  return (
    <label className="scenes-live-sw" dir="auto">
      <input type="checkbox" role="switch" checked={on} onChange={(e) => onChange(e.target.checked)} />
      <span><b>{label}</b>{note ? <span className="muted small">{note}</span> : null}</span>
    </label>
  );
}

/**
 * The live view at the top of the scenes panel (research r-20261128-05, S1-S3): the engine's newest frame with a
 * "live · N fps" badge, a "live view" switch (on for the desktop, off on the phone) and a "model sees the view"
 * switch (on for a local model, off for a cloud one) with the frame's token cost. With the second switch on, each
 * frame is kept (scene-frame.ts) and goes with the user's next message.
 *
 * @param props - `conv`: the chat; `engine`: which editor to show.
 */
export function SceneLive({ conv, engine }: { conv: string; engine: SceneEngine }) {
  const phone = onPhone();
  const [viewPref, setViewPref] = useState(() => stored(KEY_VIEW));
  const [seesPref, setSeesPref] = useState(() => stored(KEY_SEES));
  const [pairPref, setPairPref] = useState(() => stored(KEY_PAIR));
  const [sent, setSent] = useState(0);
  const [modelId, setModelId] = useState("");
  const { models } = useModels("chat");
  const box = useRef<HTMLDivElement>(null);
  const visible = useVisible(box);
  const [open, setOpen] = useState(!phone);
  useEffect(() => { void api<{ modelId?: string }>(`/api/conversations/${encodeURIComponent(conv)}`).then((c) => setModelId(c.modelId ?? ""), () => undefined); }, [conv]);

  const location = models.find((m) => m.id === modelId)?.location ?? "cloud";
  const viewOn = viewPref ?? liveViewDefault(phone ? "phone" : "desktop");
  const seesOn = seesPref ?? modelSeesDefault(location);
  const active = viewOn && visible && open;
  const provider = tokenProvider(modelId);
  const feed = useFrames(engine, active, provider, (jpeg) => { if (seesOn) setPendingFrame(conv, jpeg); });
  // S4: the per-step image budget and the log of what the last step sent.
  const pairOn = pairPref ?? false;
  useEffect(() => { setFramePair(conv, pairOn && seesOn); }, [conv, pairOn, seesOn]);
  useEffect(() => { return onFrameSend((s) => { if (s.conv === conv) setSent(s.images); }); }, [conv]);
  // Nothing goes to the model when the switch is off, the pane is hidden or the panel closes.
  useEffect(() => { if (!seesOn || !active) setPendingFrame(conv); }, [conv, seesOn, active]);
  useEffect(() => () => setPendingFrame(conv), [conv]);

  const engineName = engine === "unity" ? "Unity" : engine === "unreal" ? "Unreal" : "Godot";
  const local = isLocalLocation(location);
  const cost = feed.size ? imageCostText(tokenProvider(modelId), imageTokens(tokenProvider(modelId), feed.size)) : { he: "", en: "" };

  return (
    <section className="scenes-live" ref={box} aria-label={L("תצוגה חיה", "Live view")}>
      <div className="scenes-live-head">
        <button type="button" className="scenes-live-fold" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "▾" : "▸"} <b>{L("תצוגה חיה", "Live view")}</b></button>
        <bdi className="muted small">{engineName}</bdi>
        {viewOn && active && !feed.down ? <span className="scenes-live-badge" role="status"><bdi>{L(`חי · ${feed.fps} תמונות/שנ׳`, `Live · ${feed.fps} fps`)}</bdi></span> : null}
      </div>
      {open ? (
        <>
          <div className="scenes-live-vp">
            {feed.url && !feed.down ? <img src={feed.url} alt={L(`תצוגת ${engineName}`, `${engineName} view`)} width={feed.size?.w} height={feed.size?.h} />
              : viewOn && feed.down ? (
                <div className="scenes-live-empty" dir="auto">
                  <b>{L("אין עורך מחובר", "No editor connected")}</b>
                  <span className="muted small">{L(`פתחו את Unity / Unreal / Godot עם התוסף של קשר. התמונה תופיע כאן ברגע שהעורך מתחבר. אפשר להמשיך לשוחח בלי תמונה.`, `Open Unity / Unreal / Godot with the Kesher plugin. The view shows up here once the editor connects. You can keep chatting without it.`)}</span>
                </div>
              ) : <div className="scenes-live-empty muted small" dir="auto">{viewOn ? "…" : L("התצוגה החיה כבויה", "Live view is off")}</div>}
          </div>
          <Toggle on={viewOn} label={L("תצוגה חיה", "Live view")} onChange={(v) => { setViewPref(v); remember(KEY_VIEW, v); }}
            note={phone && !viewOn ? L("כבויה בטלפון כברירת מחדל: כל תמונה עוברת ברשת וגומרת סוללה ונתונים", "Off on the phone by default: every frame travels over the network and costs battery and data") : undefined} />
          <Toggle on={seesOn} label={L("המודל רואה את התצוגה", "Model sees the view")} onChange={(v) => { setSeesPref(v); remember(KEY_SEES, v); }}
            note={seesOn && viewOn ? L(`התמונה האחרונה (עד ${PROVIDER_LONG_EDGE[provider]} px, התקרה של המודל) נשלחת עם ההודעה הבאה`, `The newest frame (up to ${PROVIDER_LONG_EDGE[provider]} px, the model's ceiling) goes with your next message`) : undefined} />
          {seesOn ? (
            <Toggle on={pairOn} label={L("לפני ואחרי בכל שלב", "Before and after each step")} onChange={(v) => { setPairPref(v); remember(KEY_PAIR, v); }}
              note={sent ? L(`ההודעה האחרונה שלחה ${sent} תמונות (תקציב לשלב: ${stepBudget(pairOn, true)})`, `The last message sent ${sent} image(s) (budget per step: ${stepBudget(pairOn, true)})`) : L(`תקציב לשלב: ${stepBudget(pairOn, true)} ${pairOn ? "תמונות (לפני ואחרי)" : "תמונה (אחרי השלב)"}`, `Budget per step: ${stepBudget(pairOn, true)} ${pairOn ? "images (before and after)" : "image (after the step)"}`)} />
          ) : null}
          {!isRemote() ? <BenchButton engine={engine} /> : null}
          <p className="scenes-live-cost small" dir="auto">
            {local ? <b>{L("חינם (מקומי)", "Free (local)")}</b> : cost.en ? <b><bdi>{L(cost.he, cost.en)}</bdi></b> : <span className="muted">{L("עלות התמונה תוצג כשתהיה תמונה", "The frame's cost shows once there is a frame")}</span>}
          </p>
        </>
      ) : null}
    </section>
  );
}

/**
 * "Measure capture" (S6): asks the PC to take the engine's picture 20 times in a row at 720p and shows the one-line
 * result (fps, latency, size, CPU, GPU; `POST /api/games/screenshot-bench`, packages/core/src/capture-bench.ts). Only on
 * the computer itself (the route refuses a remote request); read-only.
 */
function BenchButton({ engine }: { engine: SceneEngine }) {
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState("");
  const run = async () => {
    setBusy(true);
    setLine("");
    try {
      const list = await api<{ projects: { engine: string; path: string }[] }>("/api/games");
      const project = list.projects.find((p) => p.engine === engine);
      if (!project) throw new Error(L("לא נמצא פרויקט", "No project found"));
      const r = await api<{ line: string }>("/api/games/screenshot-bench", { method: "POST", body: { engine, project: project.path, view: "scene", frames: 20, w: 1280 } });
      setLine(r.line);
    } catch (e) {
      setLine((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="small">
      <button type="button" disabled={busy} onClick={() => void run()}>{busy ? L("מודד…", "Measuring…") : L("מדוד לכידה", "Measure capture")}</button>
      {line ? <p className="muted small" dir="auto" role="status"><bdi>{line}</bdi></p> : null}
    </div>
  );
}

import { useEffect, useMemo, useRef, useState } from "react";
import { withToken } from "./api";
import { openSurface } from "./ArtifactPanel";
import { getLocale, he$ } from "./i18n";
import { SCENE_BUNDLE_FILES } from "./surface-files";
import { WEATHERS, WEATHER_NAMES, chooseRenderer, lightAt, parseBundle, siblingPath, type Renderer, type Weather } from "./live-scene";
import type { SceneState, SceneViewer, ScenePictures } from "./live-scene-gl";
import type { SurfaceCardProps, SurfacePanelProps, SurfaceItem } from "./surfaces";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
const downloadOf = (conv: string, path: string) => withToken(`/api/conversations/${encodeURIComponent(conv)}/files/download?path=${encodeURIComponent(path)}`);
const base = (p: string) => p.split("/").pop() ?? p;
const hhmm = (h: number) => `${String(Math.floor(h)).padStart(2, "0")}:${String(Math.round((h % 1) * 60)).padStart(2, "0")}`;

/** The viewer module is loaded on first use only (shaders and drawing; nothing at app start). */
const glModule = () => import("./live-scene-gl");

/** The pictures of an item: its bundle in the chat's folder, or the built-in sample when it is not a bundle file. */
async function loadScene(item: SurfaceItem): Promise<{ pics: ScenePictures; hour: number; name: string }> {
  const gl = await glModule();
  const path = item.path ?? item.id;
  if (!SCENE_BUNDLE_FILES.test(path)) return { pics: await gl.sampleScene(), hour: 12, name: item.title ?? L("סצנת דוגמה", "Sample scene") };
  const conv = item.convId ?? "";
  const bundle = parseBundle(await (await fetch(downloadOf(conv, path))).json());
  if (!bundle) throw new Error("bad bundle");
  const pic = async (file: string | undefined, flat: [number, number, number]) => {
    if (!file) return gl.flatPicture(...flat);
    const r = await fetch(downloadOf(conv, siblingPath(path, file)));
    if (!r.ok) throw new Error(file);
    return createImageBitmap(await r.blob());
  };
  const [albedo, normal, depth] = await Promise.all([pic(bundle.albedo, [0, 0, 0]), pic(bundle.normal, [128, 128, 255]), pic(bundle.depth, [128, 128, 128])]);
  return { pics: { albedo, normal, depth }, hour: bundle.hour, name: bundle.name };
}

interface ViewProps {
  item: SurfaceItem;
  /** Controls under the picture (the panel), or just the picture (the card). */
  controls: boolean;
}

/**
 * The live picture: WebGPU when the browser has it, WebGL2 when not, a still picture when neither. It starts drawing
 * only while it is on screen, so many cards in a long chat hold at most the visible GPU contexts.
 */
function LiveSceneView({ item, controls }: ViewProps) {
  const host = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [hour, setHour] = useState(12);
  const [weather, setWeather] = useState<Weather>("clear");
  const [intensity, setIntensity] = useState(0.7);
  const [shadows, setShadows] = useState(true);
  const [info, setInfo] = useState<{ renderer: Renderer; fps: number } | null>(null);
  const [error, setError] = useState(false);
  const [forced, setForced] = useState<Renderer | undefined>();
  const state = useRef<SceneState>({ light: lightAt(12, "clear"), weather: "clear", intensity: 0.7, shadows: true });
  const hourSet = useRef(false);

  useEffect(() => {
    state.current = { light: lightAt(hour, weather), weather, intensity, shadows };
  }, [hour, weather, intensity, shadows]);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const io = new IntersectionObserver((es) => setVisible(es.some((e) => e.isIntersecting)));
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    const el = host.current;
    if (!visible || !el) return;
    let alive = true;
    let viewer: SceneViewer | undefined;
    let timer = 0;
    void (async () => {
      try {
        const [{ pics, hour: h0 }, gl] = await Promise.all([loadScene(item), glModule()]);
        if (!alive) return;
        if (!hourSet.current) { hourSet.current = true; setHour(h0); state.current = { ...state.current, light: lightAt(h0, state.current.weather) }; }
        const hasGpu = typeof navigator !== "undefined" && "gpu" in navigator;
        const hasGl2 = (() => { try { return !!document.createElement("canvas").getContext("webgl2"); } catch { return false; } })();
        const first = chooseRenderer(hasGpu, hasGl2, forced);
        const order: Renderer[] = first === "webgpu" ? (hasGl2 ? ["webgpu", "webgl2"] : ["webgpu"]) : first === "webgl2" ? ["webgl2"] : [];
        // A canvas that took one kind of context cannot take another: each try gets its own canvas.
        for (const r of order) {
          const canvas = document.createElement("canvas");
          canvas.className = "live-scene-canvas";
          canvas.setAttribute("role", "img");
          canvas.setAttribute("aria-label", L("סצנה חיה", "Live scene"));
          try { viewer = await gl.startViewer(canvas, pics, r, state); } catch { viewer = undefined; }
          if (!alive) { viewer?.destroy(); return; }
          if (viewer) { el.replaceChildren(canvas); break; }
        }
        if (!viewer) {
          const canvas = document.createElement("canvas");
          canvas.className = "live-scene-canvas";
          canvas.width = pics.albedo.width; canvas.height = pics.albedo.height;
          canvas.getContext("2d")?.drawImage(pics.albedo, 0, 0);
          el.replaceChildren(canvas);
          setInfo({ renderer: "none", fps: 0 });
          return;
        }
        const v = viewer;
        setInfo({ renderer: v.renderer, fps: 0 });
        timer = window.setInterval(() => setInfo({ renderer: v.renderer, fps: v.fps() }), 500);
      } catch {
        if (alive) setError(true);
      }
    })();
    return () => { alive = false; window.clearInterval(timer); viewer?.destroy(); el.replaceChildren(); };
  }, [visible, item, forced]);

  const names = useMemo(() => WEATHERS.map((w) => ({ w, name: getLocale() === "he" ? he$(WEATHER_NAMES[w].he) : WEATHER_NAMES[w].en })), []);
  return (
    <div className="live-scene">
      <div className="live-scene-stage" ref={host}>{error && <p className="muted small">{L("אי אפשר להציג את הסצנה.", "This scene cannot be shown.")}</p>}</div>
      {controls && (
        <div className="live-scene-controls">
          <label>
            <span>{L("שעה ביום", "Time of day")} <b dir="ltr">{hhmm(hour)}</b></span>
            <input type="range" min={0} max={24} step={0.25} value={hour} onChange={(e) => setHour(Number(e.target.value))} aria-label={L("שעה ביום", "Time of day")} />
          </label>
          <div className="live-scene-weather" role="group" aria-label={L("מזג אוויר", "Weather")}>
            {names.map(({ w, name }) => <button key={w} type="button" className={w === weather ? "active" : "ghost"} aria-pressed={w === weather} onClick={() => setWeather(w)}>{name}</button>)}
          </div>
          <label>
            <span>{L("עוצמת מזג האוויר", "Weather strength")}</span>
            <input type="range" min={0} max={1} step={0.05} value={intensity} onChange={(e) => setIntensity(Number(e.target.value))} aria-label={L("עוצמת מזג האוויר", "Weather strength")} />
          </label>
          <label className="live-scene-check"><input type="checkbox" checked={shadows} onChange={(e) => setShadows(e.target.checked)} /> {L("צללים", "Shadows")}</label>
          <p className="muted small" dir="ltr">
            {info ? `${info.renderer === "webgpu" ? "WebGPU" : info.renderer === "webgl2" ? "WebGL2" : L("תמונה", "Still")}${info.renderer !== "none" ? ` · ${info.fps} fps` : ""}` : "…"}
            {info && info.renderer === "webgpu" && <>{" · "}<button type="button" className="link" onClick={() => setForced("webgl2")}>WebGL2</button></>}
          </p>
        </div>
      )}
    </div>
  );
}

/**
 * The card in the message: the scene playing right there (only while on screen) and Open.
 *
 * @param props - `item`: the bundle file (or the sample).
 */
export function LiveSceneCard({ item }: SurfaceCardProps) {
  const name = item.title ?? base(item.path ?? item.id);
  return (
    <div className="item-card live-scene-card">
      <LiveSceneView item={item} controls={false} />
      <button type="button" className="item-card-text live-scene-open" onClick={() => openSurface(item)} aria-label={`${L("פתיחה", "Open")}: ${name}`}>
        <strong dir="ltr">{name}</strong>
        <small className="muted">{L("סצנה חיה · אור, שעה ומזג אוויר", "Live scene · light, time and weather")}</small>
      </button>
    </div>
  );
}

/**
 * The panel: the scene with the time-of-day slider, the weather buttons and the shadows switch. The controls act by
 * themselves, with no chat message and no model.
 *
 * @param props - `item`: the bundle file (or the sample).
 */
export function LiveScenePanel({ item }: SurfacePanelProps) {
  return (
    <div className="live-scene-panel-body">
      <LiveSceneView item={item} controls />
    </div>
  );
}

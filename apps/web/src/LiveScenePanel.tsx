import { useEffect, useRef, useState } from "react";
import { withToken } from "./api";
import { openSurface } from "./ArtifactPanel";
import { getLocale, he$ } from "./i18n";
import { WEATHERS, hourLabel, parseBundle, resolveAsset, type SceneBundle, type WeatherId } from "./live-scene";
import type { SceneRenderer } from "./live-scene-gl";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
const base = (p: string) => p.split("/").pop() ?? p;
const downloadOf = (conv: string, path: string) => withToken(`/api/conversations/${encodeURIComponent(conv)}/files/download?path=${encodeURIComponent(path)}`);
/** The longest side of the drawn canvas in pixels (a phone and a PC both hold 60 fps at this size). */
const MAX_SIDE = 1280;

/**
 * The card of a scene bundle in the message: its name, what it is, and Open. Nothing heavy loads here; the viewer
 * loads when the panel opens.
 *
 * @param props - `item`: the bundle's manifest file.
 */
export function LiveSceneCard({ item }: SurfaceCardProps) {
  const path = item.path ?? item.id;
  return (
    <button type="button" className="item-card live-scene-card" onClick={() => openSurface(item)} aria-label={`${L("פתיחה", "Open")}: ${base(path)}`}>
      <span className="live-scene-card-icon" aria-hidden="true">☀</span>
      <span className="item-card-text">
        <strong dir="ltr">{base(path)}</strong>
        <small className="muted">{L("סצנה חיה: אור ומזג אוויר", "Live scene: light and weather")}</small>
      </span>
      <span className="item-card-open">{L("פתיחה", "Open")} ›</span>
    </button>
  );
}

/**
 * The live scene surface: the bundle's picture and depth lit by a sun you move through the day, with weather, drawn on
 * WebGPU (WebGL2 when that is missing). No key and no network beyond the chat's own files. Where nothing can draw, the
 * photo shows still.
 *
 * @param props - `item`: the bundle's manifest (`*.scene.json`) in the chat's folder.
 */
export function LiveScenePanel({ item }: SurfacePanelProps) {
  const conv = item.convId ?? "";
  const path = item.path ?? item.id;
  const host = useRef<HTMLDivElement>(null);
  const run = useRef<SceneRenderer | null>(null);
  const [bundle, setBundle] = useState<SceneBundle | undefined>();
  const [hour, setHour] = useState(14);
  const [weather, setWeather] = useState<WeatherId>("clear");
  const [play, setPlay] = useState(false);
  const [state, setState] = useState<"loading" | "live" | "still" | "bad">("loading");
  const [backend, setBackend] = useState("");
  const [fps, setFps] = useState(0);
  const [still, setStill] = useState("");
  const [ratio, setRatio] = useState(16 / 9);

  useEffect(() => {
    let alive = true;
    let url = "";
    void (async () => {
      try {
        const b = parseBundle(await (await fetch(downloadOf(conv, path))).json(), base(path).replace(/\.scene\.json$/i, ""));
        const img = b && resolveAsset(path, b.image);
        if (!alive || !b || !img) { if (alive) setState("bad"); return; }
        const get = async (rel: string | undefined) => {
          const p = rel && resolveAsset(path, rel);
          if (!p) return undefined;
          const r = await fetch(downloadOf(conv, p));
          return r.ok ? r.blob() : undefined;
        };
        const [albedo, depth] = [await get(b.image), await get(b.depth)];
        if (!alive || !albedo) { if (alive) setState("bad"); return; }
        setBundle(b);
        setHour(b.timeOfDay);
        setWeather(b.weather);
        url = URL.createObjectURL(albedo);
        setStill(url);
        const bmp = await createImageBitmap(albedo);
        const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
        const size = { w: Math.round(bmp.width * k), h: Math.round(bmp.height * k) };
        bmp.close();
        setRatio(size.w / size.h);
        if (!host.current) return;
        const { startScene } = await import("./live-scene-gl");
        const r = await startScene(host.current, size, albedo, depth, { hour: b.timeOfDay, weather: b.weather });
        if (!alive) { r?.destroy(); return; }
        run.current = r ?? null;
        setBackend(r?.backend ?? "");
        setState(r ? "live" : "still");
      } catch { if (alive) setState("bad"); }
    })();
    return () => { alive = false; run.current?.destroy(); run.current = null; if (url) URL.revokeObjectURL(url); };
  }, [conv, path]);

  useEffect(() => { run.current?.set({ hour, weather }); }, [hour, weather, state]);
  // "Play the day": a full day in 24 seconds.
  useEffect(() => {
    if (!play) return;
    const id = setInterval(() => setHour((h) => (h + 0.1) % 24), 100);
    return () => clearInterval(id);
  }, [play]);
  useEffect(() => {
    if (state !== "live") return;
    const id = setInterval(() => setFps(run.current?.fps() ?? 0), 1000);
    return () => clearInterval(id);
  }, [state]);

  if (state === "bad") return <p className="muted live-scene-note" role="alert">{L("לא ניתן לקרוא את חבילת הסצנה (חסרה תמונה או שהקובץ פגום).", "Cannot read this scene bundle (no picture, or the file is damaged).")}</p>;
  return (
    <div className="live-scene">
      <div ref={host} className="live-scene-stage" style={{ aspectRatio: String(ratio) }} aria-busy={state === "loading"}>
        {state === "still" && <img className="live-scene-canvas" src={still} alt={bundle?.name ?? ""} />}
        {state === "loading" && <span className="muted live-scene-note">{L("טוען סצנה…", "Loading the scene…")}</span>}
      </div>
      {state === "still" && <p className="muted live-scene-note">{L("אין WebGPU או WebGL2 במכשיר הזה: מוצגת תמונה סטטית.", "This device has no WebGPU or WebGL2: showing the still picture.")}</p>}
      <div className="live-scene-controls">
        <label className="live-scene-time">
          <span>{L("שעה", "Time of day")} <b dir="ltr">{hourLabel(hour)}</b></span>
          <input type="range" min={0} max={24} step={0.25} value={hour} onChange={(e) => { setPlay(false); setHour(Number(e.target.value)); }} aria-label={L("שעה ביום", "Time of day")} />
        </label>
        <button type="button" className="chip" aria-pressed={play} onClick={() => setPlay((p) => !p)}>{play ? L("עצירה", "Pause") : L("הפעלת יום", "Play the day")}</button>
        <div className="live-scene-weather" role="group" aria-label={L("מזג אוויר", "Weather")}>
          {WEATHERS.map((w) => (
            <button key={w.id} type="button" className="chip" aria-pressed={weather === w.id} onClick={() => setWeather(w.id)}>{L(w.he, w.en)}</button>
          ))}
        </div>
        {state === "live" && <small className="muted live-scene-fps" dir="ltr">{backend === "webgpu" ? "WebGPU" : "WebGL2"} · {fps} fps</small>}
      </div>
    </div>
  );
}

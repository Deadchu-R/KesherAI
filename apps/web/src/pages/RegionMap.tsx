import { useEffect, useRef, useState } from "react";
import { colors, drawTile, type Region } from "../regionalTiles";
import type { Place } from "../places";
import { getLocale } from "../i18n";

const L = (he: string, en: string) => getLocale() === "he" ? he : en;
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(v, max));
const mx = (lon: number) => (lon + 180) / 360;
const my = (lat: number) => (1 - Math.asinh(Math.tan(clamp(lat, -85.051128, 85.051128) * Math.PI / 180)) / Math.PI) / 2;

interface Libre {
  addProtocol(name: string, load: (req: { url: string }) => Promise<{ data: ArrayBufferLike }>): void;
  removeProtocol(name: string): void;
  Map: new (options: object) => { remove(): void; on(event: "error", handler: () => void): void };
}
let sequence = 0;
let bundle: Promise<Libre | undefined> | undefined;
function localLibre() {
  const runtime = () => (window as Window & { maplibregl?: Libre }).maplibregl;
  return bundle ??= new Promise<Libre | undefined>(resolve => {
    if (runtime()) return resolve(runtime());
    const script = document.createElement("script");
    script.src = "/maps/maplibre-gl.js";
    script.onload = () => resolve(runtime());
    script.onerror = () => resolve(undefined);
    document.head.append(script);
  });
}

/** Show local tiles and accessible pin buttons in the same Web Mercator viewport. */
export function RegionMap({ region, pins, focus, select }: {
  region: Region | undefined; pins: Place[]; focus: Place | undefined; select: (p: Place) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [size, resize] = useState<[number, number]>([320, 300]);
  const [w, h] = size;
  const [zoom, setZoom] = useState(focus ? 13 : region?.zoom ?? 0);
  const [pan, move] = useState([0, 0]);
  const [error, fail] = useState(false);
  const z = clamp(zoom, region?.min ?? 0, region?.max ?? 19);
  const n = 2 ** z, scale = 512 * n;
  const x = mx(focus?.lon ?? region?.lon ?? 0) + pan[0]!;
  const y = clamp(my(focus?.lat ?? region?.lat ?? 0) + pan[1]!, 0, 1);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      if (entry) resize([Math.round(entry.contentRect.width), Math.round(entry.contentRect.height)]);
    });
    observer.observe(host.current!);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const el = host.current!;
    fail(false);
    if (!region || !w || !h) return;
    let stopped = false;
    let dispose: (() => void) | undefined;
    const canvas = document.createElement("canvas");
    const fallback = async () => {
      canvas.width = w;
      canvas.height = h;
      el.replaceChildren(canvas);
      const ctx = canvas.getContext("2d")!;
      const left = x * n - w / 1024, top = y * n - h / 1024;
      for (let i = Math.floor(left); i < left + w / 512; i++) {
        for (let j = Math.max(0, Math.floor(top)); j < Math.min(n, top + h / 512); j++) {
          if (stopped) return;
          const bytes = await region.tile(z, ((i % n) + n) % n, j);
          ctx.save();
          ctx.setTransform(512, 0, 0, 512, (i - left) * 512, (j - top) * 512);
          ctx.beginPath();
          ctx.rect(0, 0, 1, 1);
          ctx.clip();
          drawTile(ctx, bytes);
          ctx.restore();
        }
      }
    };
    const render = async () => {
      const lib = await localLibre();
      if (stopped) return;
      if (!lib) return fallback();
      const scheme = "personal" + (++sequence);
      lib.addProtocol(scheme, async ({ url }) => {
        const [level, col, row] = url.split("/").slice(-3).map(Number);
        return { data: (await region.tile(level!, col!, row!)).buffer };
      });
      try {
        const map = new lib.Map({
          container: el, interactive: false, attributionControl: false,
          center: [x * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180 / Math.PI],
          zoom: z, minZoom: -1, maxZoom: 26, style: { version: 8,
            sources: { local: { type: "vector", tiles: [scheme + "://region/{z}/{x}/{y}"], minzoom: region.min, maxzoom: region.max } },
            layers: [{ id: "land", type: "background", paint: { "background-color": "#eeeade" } },
              ...Object.entries(colors).map(([id, color]) => {
                const type = ["roads", "transportation", "waterway", "boundary"].includes(id) ? "line" : "fill";
                return { id, type, source: "local", "source-layer": id, paint: { [type + "-color"]: color } };
              })],
          },
        });
        dispose = () => { map.remove(); lib.removeProtocol(scheme); };
        map.on("error", () => { if (!stopped) fail(true); });
      } catch {
        lib.removeProtocol(scheme);
        return fallback();
      }
    };
    void render().catch(() => { if (!stopped) fail(true); });
    return () => { stopped = true; dispose?.(); el.replaceChildren(); };
  }, [region, x, y, w, h, n, z]);
  return <>
    {!region && <small>{L("סיכות בלבד · בחרו קובץ להצגת המפה", "Pins only · choose a file to show the basemap")}</small>}
    <div className="places-map" dir="ltr">
      <div ref={host} style={{ position: "absolute", inset: 0 }} />
      {pins.map((p, i) => {
        const dx = mx(p.lon) - x;
        const left = w / 2 + (dx - Math.round(dx)) * scale;
        const top = h / 2 + (my(p.lat) - y) * scale;
        return <button key={i} type="button" className="places-dot" title={p.name} aria-label={p.name}
          style={{ left, top, background: p.tried ? "#087968" : "#a44124" }} onClick={() => select(p)}>{i + 1}</button>;
      })}
    </div>
    <div dir="ltr" className="places-row">
      <button disabled={z <= (region?.min ?? 0)} onClick={() => setZoom(z - 1)}>−</button>
      <button disabled={z >= (region?.max ?? 19)} onClick={() => setZoom(z + 1)}>+</button>
      {["←", "↑", "↓", "→"].map((label, i) => <button key={label} onClick={() => move([
        pan[0]! + [-1, 0, 0, 1][i]! * w / scale / 3, pan[1]! + [0, -1, 1, 0][i]! * h / scale / 3,
      ])}>{label}</button>)}
      <button onClick={() => move([0, 0])}>◎</button>
    </div>
    {error && <p role="alert">{L("שגיאה בקריאת המפה", "Could not render this region")}</p>}
  </>;
}

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { getLocale, he$ } from "../i18n";
import { Segmented } from "../ui/Segmented";
import { closePanel } from "../ArtifactPanel";
import type { SurfacePanelProps } from "../surfaces";
import {
  BRUSHES,
  cellAt,
  coverage,
  defaultScale,
  emptyLayout,
  engineFields,
  paint,
  parseLayout,
  UNITY_RESOLUTIONS,
  UNREAL_RESOLUTIONS,
  type EngineScale,
  type TerrainLayout,
} from "../terrain-layout";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
const STORE = "kesher.terrainLayout";

/** Draw the layout on a canvas, one square per cell. */
function draw(canvas: HTMLCanvasElement | null, l: TerrainLayout) {
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx) return;
  const cell = canvas.width / l.size;
  l.cells.forEach((c, i) => {
    ctx.fillStyle = BRUSHES[c]?.color ?? "#000";
    ctx.fillRect((i % l.size) * cell, Math.floor(i / l.size) * cell, Math.ceil(cell), Math.ceil(cell));
  });
}

/** A read-only canvas of the layout, filling its box (the 390 / 1280 previews). */
function LayoutView({ layout, px }: { layout: TerrainLayout; px: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    draw(ref.current, layout);
  }, [layout, px]);
  return <canvas ref={ref} width={px} height={px} style={{ width: "100%", aspectRatio: "1", display: "block", imageRendering: "pixelated" }} />;
}

/**
 * Painted terrain layout: paint biomes and features on a grid, choose Unreal Landscape or Unity Terrain scale
 * parameters, and preview the map at phone (390 px) and computer (1280 px) widths. Works without the chat; the layout
 * is kept in this browser.
 */
export function TerrainLayoutEditor() {
  const [layout, setLayout] = useState<TerrainLayout>(() => parseLayout(localStorage.getItem(STORE)) ?? emptyLayout());
  const [undo, setUndo] = useState<TerrainLayout[]>([]);
  const [brush, setBrush] = useState(0);
  const [radius, setRadius] = useState(2);
  const [scale, setScale] = useState<EngineScale>(() => defaultScale("unreal"));
  const [preview, setPreview] = useState<"390" | "1280">("390");
  const canvas = useRef<HTMLCanvasElement>(null);
  const painting = useRef(false);

  useEffect(() => {
    draw(canvas.current, layout);
    localStorage.setItem(STORE, JSON.stringify(layout));
  }, [layout]);

  const at = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const c = cellAt(layout, e.clientX - r.left, e.clientY - r.top, r.width);
    if (c) setLayout((l) => paint(l, c.x, c.y, brush, radius));
  };
  const down = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    painting.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    setUndo((u) => [...u.slice(-19), layout]);
    at(e);
  };
  const resolutions: readonly number[] = scale.engine === "unreal" ? UNREAL_RESOLUTIONS : UNITY_RESOLUTIONS;
  const num = (v: string, min: number) => Math.max(min, Number(v) || min);

  return (
    <div className="stack" style={{ display: "grid", gap: 12, maxWidth: 1280 }}>
      <div role="radiogroup" aria-label={L("מכחול", "Brush")} style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        {BRUSHES.map((b, i) => (
          <button key={b.id} type="button" role="radio" aria-checked={brush === i} className={brush === i ? "primary" : "ghost"} onClick={() => setBrush(i)}
            title={b.kind === "biome" ? L("אזור", "Biome") : L("תוואי", "Feature")}>
            <span aria-hidden style={{ display: "inline-block", width: 12, height: 12, borderRadius: 3, background: b.color, marginInlineEnd: 6, border: "1px solid #0003" }} />
            {L(b.he, b.en)}
          </button>
        ))}
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <label>
          {L("גודל מכחול", "Brush size")}{" "}
          <input type="range" min={1} max={6} value={radius} onChange={(e) => setRadius(Number(e.target.value))} aria-label={L("גודל מכחול", "Brush size")} /> {radius}
        </label>
        <button type="button" className="ghost" disabled={!undo.length} onClick={() => { setLayout(undo[undo.length - 1] ?? layout); setUndo((u) => u.slice(0, -1)); }}>↶ {L("בטל", "Undo")}</button>
        <button type="button" className="ghost" onClick={() => { setUndo((u) => [...u.slice(-19), layout]); setLayout(emptyLayout(layout.size)); }}>{L("נקה", "Clear")}</button>
      </div>
      <canvas ref={canvas} width={512} height={512} onPointerDown={down} onPointerMove={(e) => painting.current && at(e)}
        onPointerUp={() => (painting.current = false)} onPointerCancel={() => (painting.current = false)}
        aria-label={L("מפת הציור", "Layout canvas")}
        style={{ width: "100%", maxWidth: 512, aspectRatio: "1", touchAction: "none", cursor: "crosshair", imageRendering: "pixelated", border: "1px solid var(--border, #8884)", borderRadius: 6 }} />
      <ul className="muted" style={{ display: "flex", flexWrap: "wrap", gap: 10, listStyle: "none", padding: 0, margin: 0 }}>
        {coverage(layout).map((r) => <li key={r.brush.id}>{L(r.brush.he, r.brush.en)} {r.percent}%</li>)}
      </ul>

      <h3 style={{ margin: 0 }}>{L("קנה מידה למנוע", "Engine scale")}</h3>
      <Segmented aria-label={L("מנוע", "Engine")} value={scale.engine} onChange={(e) => setScale(defaultScale(e))}
        options={[{ id: "unreal", label: "Unreal Landscape" }, { id: "unity", label: "Unity Terrain" }]} />
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        <label>
          {L("רזולוציה", "Resolution")}{" "}
          <select value={scale.resolution} onChange={(e) => setScale({ ...scale, resolution: Number(e.target.value) })}>
            {resolutions.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        </label>
        <label>
          {L("מטרים לנקודה", "Metres per vertex")}{" "}
          <input type="number" min={0.1} step={0.1} style={{ width: 80 }} value={Math.round(scale.metersPerVertex * 100) / 100}
            onChange={(e) => setScale({ ...scale, metersPerVertex: num(e.target.value, 0.1) })} />
        </label>
        <label>
          {L("טווח גובה (מ')", "Height range (m)")}{" "}
          <input type="number" min={1} style={{ width: 80 }} value={scale.heightRange} onChange={(e) => setScale({ ...scale, heightRange: num(e.target.value, 1) })} />
        </label>
      </div>
      <table className="muted" dir="ltr">
        <tbody>{engineFields(scale).map(([k, v]) => <tr key={k}><td>{k}</td><td><strong>{v}</strong></td></tr>)}</tbody>
      </table>

      <h3 style={{ margin: 0 }}>{L("תצוגה מקדימה", "Preview")}</h3>
      <Segmented aria-label={L("רוחב תצוגה", "Preview width")} value={preview} onChange={setPreview}
        options={[{ id: "390", label: L("טלפון 390px", "Phone 390px") }, { id: "1280", label: L("מחשב 1280px", "Computer 1280px") }]} />
      <div style={{ overflowX: "auto", maxWidth: "100%" }}>
        <div data-preview-width={preview} style={{ width: Number(preview), border: "1px dashed #8886", padding: 8, boxSizing: "border-box" }}>
          <LayoutView layout={layout} px={Number(preview)} />
        </div>
      </div>
    </div>
  );
}

/** The page (#/terrain). */
export function TerrainLayoutPage() {
  return (
    <div className="page">
      <h2>🗺️ {L("פריסת שטח מצוירת", "Painted terrain layout")}</h2>
      <TerrainLayoutEditor />
    </div>
  );
}

/** The chat's side panel / full screen. */
export function TerrainLayoutPanel({ full, onFull }: SurfacePanelProps) {
  return (
    <div className="fl-sf">
      <div className="artifact-bar">
        <button type="button" className="ghost artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</button>
        <strong className="grow" dir="auto">🗺️ {L("פריסת שטח מצוירת", "Painted terrain layout")}</strong>
        <button type="button" className="ghost artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</button>
        <button type="button" className="ghost artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</button>
      </div>
      <div className="fl-body"><TerrainLayoutEditor /></div>
    </div>
  );
}

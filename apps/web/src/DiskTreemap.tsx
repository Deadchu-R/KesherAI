import { useEffect, useMemo, useRef, useState } from "react";
import { GB, L, size } from "./disk-ui";
import { growthFor, squarify, type Rect } from "./treemap";

/** What the treemap needs of one folder entry (the Browse entries of DiskManager fit). */
export interface TreemapEntry {
  name: string;
  path: string;
  bytes: number;
  kind: "dir" | "file" | "other";
  open: boolean;
  risk?: { risk: "safe" | "check" | "never" | "none" };
}

/** Tile colours by risk (same hues as the risk chips; the label and badge carry the meaning too, never colour alone). */
const FILL = { safe: "#3fa56b", check: "#e0a43a", never: "#e5534b", none: "#5b7bd5" } as const;
const MIN_LABEL = 44;

/** A tile's text, cut so that it never leaves the tile: drawn inside a clip of the tile's own rectangle. */
function label(ctx: CanvasRenderingContext2D, r: Rect, lines: string[], color: string) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(r.x + 1, r.y + 1, r.w - 2, r.h - 2);
  ctx.clip();
  ctx.fillStyle = color;
  lines.forEach((t, i) => ctx.fillText(t, r.x + 6, r.y + 6 + i * 15, Math.max(1, r.w - 12)));
  ctx.restore();
}

/**
 * The folder being browsed as a squarified treemap on a canvas: a tile per entry, area by size, colour by risk, a
 * "+18 GB" growth badge where the saved scans say it grew. Synced with the list under it: hover or tap on a tile
 * lights the entry (and the other way round); a tap on a folder tile opens it. Sized to its box, so it fits a 390 px
 * phone and a wide window; all text is clipped to its own tile. The list below it is the accessible version.
 */
export function DiskTreemap({ entries, growth, hover, onHover, onOpen }: { entries: TreemapEntry[]; growth: Array<{ path: string; grew: number }>; hover?: string | undefined; onHover: (path?: string) => void; onOpen: (path: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e?.contentRect.width ?? 0)));
    ro.observe(el);
    setWidth(Math.floor(el.clientWidth));
    return () => ro.disconnect();
  }, []);
  const height = Math.round(Math.min(360, Math.max(180, width * 0.62)));
  const tiles = useMemo(() => squarify(entries.map((e) => ({ key: e.path || e.name, value: e.bytes })), { x: 0, y: 0, w: width, h: height }), [entries, width, height]);
  const byKey = useMemo(() => new Map(entries.map((e) => [e.path || e.name, e])), [entries]);

  useEffect(() => {
    const c = cv.current;
    const ctx = c?.getContext("2d");
    if (!c || !ctx || width <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(width * dpr);
    c.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.font = "12px system-ui, sans-serif";
    ctx.textBaseline = "top";
    const text = getComputedStyle(c).color || "#fff";
    for (const t of tiles) {
      const e = byKey.get(t.key);
      if (!e) continue;
      const r = t.rect;
      const inner = { x: r.x + 1, y: r.y + 1, w: r.w - 2, h: r.h - 2 };
      ctx.globalAlpha = hover === t.key ? 0.95 : 0.62;
      ctx.fillStyle = FILL[e.risk?.risk ?? "none"];
      ctx.fillRect(inner.x, inner.y, inner.w, inner.h);
      ctx.globalAlpha = 1;
      if (hover === t.key) {
        ctx.lineWidth = 2;
        ctx.strokeStyle = text;
        ctx.strokeRect(inner.x + 1, inner.y + 1, inner.w - 2, inner.h - 2);
      }
      if (r.w >= MIN_LABEL && r.h >= 30) {
        const grew = e.kind === "dir" ? growthFor(e.path, growth) : 0;
        const name = e.kind === "other" ? L("פריטים קטנים", "Small items") : e.name;
        label(ctx, r, [name, size(e.bytes), ...(grew > 0 && r.h >= 48 ? [`+${size(grew)}`] : [])], text);
      }
    }
  }, [tiles, byKey, hover, growth, width, height]);

  const at = (ev: { clientX: number; clientY: number }) => {
    const b = cv.current?.getBoundingClientRect();
    if (!b) return undefined;
    const x = ev.clientX - b.left;
    const y = ev.clientY - b.top;
    return tiles.find((t) => x >= t.rect.x && x < t.rect.x + t.rect.w && y >= t.rect.y && y < t.rect.y + t.rect.h)?.key;
  };
  const total = entries.reduce((t, e) => t + e.bytes, 0);
  return (
    <div ref={box} className="disk-treemap">
      <canvas
        ref={cv}
        role="img"
        aria-label={L(`מפת שטח של התיקייה: ${entries.length} פריטים, ${size(total)}. הרשימה למטה היא הגרסה הנגישה`, `Treemap of the folder: ${entries.length} items, ${size(total)}. The list below is the accessible version`)}
        style={{ width, height }}
        onPointerMove={(ev) => onHover(at(ev))}
        onPointerLeave={() => onHover(undefined)}
        onClick={(ev) => {
          const k = at(ev);
          const e = k ? byKey.get(k) : undefined;
          if (!e) return;
          if (e.kind === "dir" && e.open) onOpen(e.path);
          else onHover(k);
        }}
      />
      {total >= GB && <span className="muted small disk-treemap-note" dir="auto">{L("גודל הריבוע = גודל התיקייה. ירוק בטוח, כתום לבדיקה, אדום לא נוגעים", "Tile size = folder size. Green safe, amber check, red never")}</span>}
    </div>
  );
}

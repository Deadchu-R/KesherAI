import { useEffect, useRef, useState } from "react";
import { getLocale, he$ } from "./i18n";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
const GB = 1024 ** 3;
const size = (b: number) => (b >= 10 * GB ? `${Math.round(b / GB)} GB` : b >= GB ? `${(b / GB).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1048576))} MB`);

export interface TreemapNode {
  name: string;
  path: string;
  bytes: number;
  children?: TreemapNode[];
  grewBytes?: number;
  grewHours?: number;
}

interface Rect { x: number; y: number; w: number; h: number; node: TreemapNode; color: string }

/** Squarified treemap layout: keeps rectangles as close to square as possible for readability at 60 FPS on Canvas. */
function squarify(nodes: TreemapNode[], x: number, y: number, w: number, h: number): Rect[] {
  const total = nodes.reduce((s, n) => s + n.bytes, 0);
  if (total <= 0 || w <= 0 || h <= 0) return [];
  const sorted = [...nodes].sort((a, b) => b.bytes - a.bytes);
  const rects: Rect[] = [];
  const palette = ["#2d6a4f", "#40916c", "#52b788", "#74c69d", "#95d5b2", "#b7e4c7", "#d8f3dc", "#1b4332"];
  let cx = x, cy = y, cw = w, ch = h;
  let i = 0;
  while (i < sorted.length) {
    const vertical = cw >= ch;
    const side = vertical ? ch : cw;
    const row: TreemapNode[] = [sorted[i]!];
    let rowSum = sorted[i]!.bytes;
    let bestRatio = Infinity;
    let j = i + 1;
    while (j < sorted.length) {
      const next = sorted[j]!;
      const testSum = rowSum + next.bytes;
      const testSide = (testSum / total) * (vertical ? cw : ch);
      const worst = Math.max(...row.concat(next).map((n) => {
        const area = (n.bytes / testSum) * testSide * side;
        const rw = vertical ? testSide : area / testSide;
        const rh = vertical ? area / testSide : testSide;
        return Math.max(rw / rh, rh / rw);
      }));
      if (worst <= bestRatio) {
        bestRatio = worst;
        row.push(next);
        rowSum = testSum;
        j++;
      } else break;
    }
    const rowLen = (rowSum / total) * (vertical ? cw : ch);
    let offset = 0;
    for (const node of row) {
      const frac = node.bytes / rowSum;
      const len = frac * side;
      const rx = vertical ? cx : cx + offset;
      const ry = vertical ? cy + offset : cy;
      const rw = vertical ? rowLen : len;
      const rh = vertical ? len : rowLen;
      rects.push({ x: rx, y: ry, w: rw, h: rh, node, color: palette[rects.length % palette.length] });
      offset += len;
    }
    if (vertical) { cx += rowLen; cw -= rowLen; } else { cy += rowLen; ch -= rowLen; }
    total > 0 && (sorted.splice(i, row.length), i = 0);
    if (cw <= 0 || ch <= 0) break;
  }
  return rects;
}

/**
 * Canvas-based squarified treemap of disk usage, rendered at 60 FPS. Shows folder growth badges and supports
 * click-to-reclaim. Pure Canvas (no DOM per rect), so it stays smooth even with hundreds of folders.
 */
export function DiskTreemap({ roots, onReclaim }: { roots: TreemapNode[]; onReclaim: (path: string) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState<{ x: number; y: number; node: TreemapNode } | null>(null);
  const rectsRef = useRef<Rect[]>([]);

  useEffect(() => {
    const cvs = ref.current;
    if (!cvs) return;
    const ctx = cvs.getContext("2d");
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const draw = () => {
      const w = cvs.clientWidth;
      const h = cvs.clientHeight;
      if (cvs.width !== w * dpr || cvs.height !== h * dpr) {
        cvs.width = w * dpr;
        cvs.height = h * dpr;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      ctx.clearRect(0, 0, w, h);
      const rects = squarify(roots, 0, 0, w, h);
      rectsRef.current = rects;
      for (const r of rects) {
        ctx.fillStyle = r.color;
        ctx.fillRect(r.x, r.y, r.w, r.h);
        ctx.strokeStyle = "#0b1f14";
        ctx.lineWidth = 1;
        ctx.strokeRect(r.x, r.y, r.w, r.h);
        // Label only when the rect is big enough
        if (r.w > 40 && r.h > 20) {
          ctx.fillStyle = "#0b1f14";
          ctx.font = "12px system-ui, sans-serif";
          ctx.textBaseline = "top";
          const label = r.node.name.length > 18 ? r.node.name.slice(0, 16) + "…" : r.node.name;
          ctx.fillText(label, r.x + 4, r.y + 4, r.w - 8);
          if (r.h > 36) {
            ctx.font = "11px system-ui, sans-serif";
            ctx.fillStyle = "#1b4332";
            ctx.fillText(size(r.node.bytes), r.x + 4, r.y + 20, r.w - 8);
          }
        }
        // Growth badge: red corner triangle when the folder grew noticeably
        if ((r.node.grewBytes ?? 0) > 100 * 1024 * 1024 && r.w > 24 && r.h > 24) {
          ctx.fillStyle = "#c1121f";
          ctx.beginPath();
          ctx.moveTo(r.x + r.w - 18, r.y);
          ctx.lineTo(r.x + r.w, r.y);
          ctx.lineTo(r.x + r.w, r.y + 18);
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = "#fff";
          ctx.font = "bold 10px system-ui, sans-serif";
          ctx.textBaseline = "top";
          ctx.fillText("↑", r.x + r.w - 14, r.y + 2);
        }
      }
    };
    let raf = 0;
    const loop = () => { draw(); raf = requestAnimationFrame(loop); };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [roots]);

  const hit = (ex: number, ey: number) => {
    const cvs = ref.current;
    if (!cvs) return undefined;
    const rect = cvs.getBoundingClientRect();
    const x = ex - rect.left;
    const y = ey - rect.top;
    return rectsRef.current.find((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h);
  };

  return (
    <div className="disk-treemap-wrap">
      <canvas
        ref={ref}
        className="disk-treemap"
        role="img"
        aria-label={L("מפת שימוש בדיסק", "Disk usage treemap")}
        onMouseMove={(e) => {
          const r = hit(e.clientX, e.clientY);
          setHover(r ? { x: e.clientX, y: e.clientY, node: r.node } : null);
        }}
        onMouseLeave={() => setHover(null)}
        onClick={(e) => {
          const r = hit(e.clientX, e.clientY);
          if (r) onReclaim(r.node.path);
        }}
      />
      {hover && (
        <div className="disk-treemap-tip" style={{ left: hover.x + 12, top: hover.y + 12 }}>
          <bdi dir="ltr">{hover.node.path}</bdi>
          <span>{size(hover.node.bytes)}</span>
          {(hover.node.grewBytes ?? 0) > 0 && (
            <span className="disk-treemap-grew">
              {L(`גדל ב-${size(hover.node.grewBytes!)} ב-${hover.node.grewHours ?? 0} שעות`, `Grew ${size(hover.node.grewBytes!)} in ${hover.node.grewHours ?? 0} h`)}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
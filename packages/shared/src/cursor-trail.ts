/**
 * The model cursor's path as it is drawn on the screen (CD-2/CD-3), as one pure module: the paths computer control
 * walked in, the window's place and its page out. The server keeps the recent paths (packages/core/src/cursor-trail.ts),
 * the desktop app's click-through window draws them (apps/desktop/src/cursor-trail.ts). No I/O, no timers.
 */

/** A point in pixels (x right, y down). */
export interface TrailPoint {
  x: number;
  y: number;
}

/** One path the model cursor took: a `move` with no button held, or a `drag`. */
export interface CursorPath {
  /** Counts up with each path, so a reader asks only for newer ones. */
  seq: number;
  kind: "move" | "drag";
  /** Where it started, the waypoints, and where it ended. */
  points: TrailPoint[];
}

/** What the server answers: the newest sequence number and the recent paths after the one asked for. */
export interface CursorTrailFrame {
  seq: number;
  paths: CursorPath[];
}

/** How long a drawn path stays before the window goes (ms). */
export const TRAIL_SHOW_MS = 900;

/** Room around the path for the line and the ring at its end. */
const PAD = 24;

/** Where the window goes and what it shows. */
export interface CursorTrailView {
  bounds: { x: number; y: number; width: number; height: number };
  html: string;
}

/**
 * The window for some paths: the smallest box around them, with a fixed page (no scripts) that draws each path as a
 * line (a drag is solid, a move dashed), a ring where it ends and a dot that runs along it.
 *
 * @param paths - The paths, oldest first.
 * @param toScreen - Maps a path point to the window system's coordinates (Windows: physical pixels to DIP).
 * @returns The view; undefined when there is nothing to draw.
 */
export function cursorTrailView(paths: CursorPath[], toScreen: (p: TrailPoint) => TrailPoint = (p) => p): CursorTrailView | undefined {
  const lines = paths
    .map((p) => ({ kind: p.kind, points: p.points.map(toScreen).filter((q) => Number.isFinite(q.x) && Number.isFinite(q.y)) }))
    .filter((l) => l.points.length > 1);
  if (!lines.length) return undefined;
  const all = lines.flatMap((l) => l.points);
  const x = Math.floor(Math.min(...all.map((p) => p.x))) - PAD;
  const y = Math.floor(Math.min(...all.map((p) => p.y))) - PAD;
  const width = Math.ceil(Math.max(...all.map((p) => p.x))) + PAD - x;
  const height = Math.ceil(Math.max(...all.map((p) => p.y))) + PAD - y;
  const shapes = lines
    .map((l) => {
      const d = "M" + l.points.map((p) => `${Math.round(p.x - x)} ${Math.round(p.y - y)}`).join(" L");
      const end = l.points[l.points.length - 1]!;
      const dash = l.kind === "drag" ? "" : ' stroke-dasharray="8 6"';
      return (
        `<path d="${d}" fill="none" stroke="#ff7a1a" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"${dash}/>` +
        `<circle cx="${Math.round(end.x - x)}" cy="${Math.round(end.y - y)}" r="12" fill="none" stroke="#ff7a1a" stroke-width="3"/>` +
        `<circle r="7" fill="#ff7a1a" stroke="#fff" stroke-width="2"><animateMotion dur="0.3s" fill="freeze" calcMode="spline" keyTimes="0;1" keySplines="0.45 0 0.55 1" path="${d}"/></circle>`
      );
    })
    .join("");
  const html =
    `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">` +
    `<style>html,body{margin:0;overflow:hidden;background:transparent}svg{display:block;animation:f ${TRAIL_SHOW_MS}ms forwards}@keyframes f{0%,70%{opacity:1}100%{opacity:0}}</style></head>` +
    `<body><svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${shapes}</svg></body></html>`;
  return { bounds: { x, y, width, height }, html };
}

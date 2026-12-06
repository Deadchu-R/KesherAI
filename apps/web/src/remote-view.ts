/**
 * The maths of the phone's remote-control viewer (RemotePage): where the picture sits after pinch-zoom and pan, which
 * point of the PC's picture a finger is on, and how a trackpad finger moves the cursor. Pure functions, so the
 * zoom-to-PC mapping and the trackpad rules are tested without a browser (remote-view.test.ts).
 *
 * The picture's box (`fit`) is the picture scaled to fit the viewer; it is drawn at the viewer's top-left and moved
 * and scaled by one CSS transform (`translate(tx, ty) scale(s)`, origin top-left). All screen points are relative to
 * the viewer's top-left corner.
 */

/** A size in CSS pixels. */
export interface Size { w: number; h: number }
/** The picture's transform: scale and where its top-left lands in the viewer. */
export interface View { s: number; tx: number; ty: number }
/** A point. */
export interface Pt { x: number; y: number }

/** The most the picture can be enlarged. */
export const MAX_ZOOM = 5;

/**
 * The picture's size when it just fits in the viewer (like `object-fit: contain`).
 *
 * @param nat - The picture's own size in pixels.
 * @param vp - The viewer's size.
 */
export function fitSize(nat: Size, vp: Size): Size {
  if (!nat.w || !nat.h || !vp.w || !vp.h) return { w: 0, h: 0 };
  const k = Math.min(vp.w / nat.w, vp.h / nat.h);
  return { w: nat.w * k, h: nat.h * k };
}

/**
 * Keeps the picture inside the viewer: scale between 1 and {@link MAX_ZOOM}; a picture smaller than the viewer is
 * centred, a bigger one never shows a gap at its edges.
 *
 * @param v - The wanted transform.
 * @param fit - The picture's fitted size.
 * @param vp - The viewer's size.
 */
export function clampView(v: View, fit: Size, vp: Size): View {
  const s = Math.min(MAX_ZOOM, Math.max(1, v.s));
  const axis = (t: number, box: number, view: number) => {
    const size = box * s;
    return size <= view ? (view - size) / 2 : Math.min(0, Math.max(view - size, t));
  };
  return { s, tx: axis(v.tx, fit.w, vp.w), ty: axis(v.ty, fit.h, vp.h) };
}

/** The picture fitted and centred (zoom 1): what "double-tap to fit" returns to. */
export function fitView(fit: Size, vp: Size): View {
  return clampView({ s: 1, tx: 0, ty: 0 }, fit, vp);
}

/**
 * Zooms by `factor` around a point (the pinch's centre), so the spot under the fingers stays under them; `pan` then
 * moves the picture with the fingers (the centre's own movement). The result is clamped.
 *
 * @param v - The current transform.
 * @param factor - Scale change (new distance / old distance).
 * @param c - The pinch centre now.
 * @param pan - How far the centre moved since the last step.
 */
export function zoomAround(v: View, factor: number, c: Pt, pan: Pt, fit: Size, vp: Size): View {
  const s = Math.min(MAX_ZOOM, Math.max(1, v.s * factor));
  const k = s / v.s;
  return clampView({ s, tx: c.x - (c.x - v.tx) * k + pan.x, ty: c.y - (c.y - v.ty) * k + pan.y }, fit, vp);
}

/** Moves the picture by a drag (one finger when zoomed in, or two fingers), clamped. */
export function panBy(v: View, d: Pt, fit: Size, vp: Size): View {
  return clampView({ s: v.s, tx: v.tx + d.x, ty: v.ty + d.y }, fit, vp);
}

/**
 * The point of the PC's picture (in the picture's own pixels) that a point of the viewer is on, through the zoom and
 * pan. Clamped to the picture, so a tap in the black margin lands on the nearest edge instead of outside.
 *
 * @param p - The point in the viewer.
 * @param v - The picture's transform.
 * @param fit - The picture's fitted size.
 * @param nat - The picture's own size in pixels.
 */
export function toPicture(p: Pt, v: View, fit: Size, nat: Size): Pt {
  if (!fit.w || !fit.h) return { x: 0, y: 0 };
  const u = (p.x - v.tx) / (fit.w * v.s);
  const w = (p.y - v.ty) / (fit.h * v.s);
  return { x: Math.round(Math.min(nat.w - 1, Math.max(0, u * nat.w))), y: Math.round(Math.min(nat.h - 1, Math.max(0, w * nat.h))) };
}

/** Whether a point of the viewer is on the picture (not in the black margin). */
export function onPicture(p: Pt, v: View, fit: Size): boolean {
  return p.x >= v.tx && p.y >= v.ty && p.x <= v.tx + fit.w * v.s && p.y <= v.ty + fit.h * v.s;
}

/**
 * How much faster than the finger the trackpad cursor moves: 1 for slow, careful movements (precise), up to 3 for fast
 * swipes (crossing a big monitor with a short swipe).
 *
 * @param dist - The finger's movement in screen pixels since the last event.
 * @param dt - The time since the last event in ms.
 */
export function trackpadGain(dist: number, dt: number): number {
  const speed = dist / Math.max(4, dt); // px per ms
  return Math.min(3, Math.max(1, 1 + (speed - 0.3) * 1.5));
}

/**
 * Moves the cursor by a finger movement. The finger's pixels become picture pixels through the picture's size on
 * screen (so one swipe crosses the same share of the screen at any zoom) and the speed gain; the cursor stays inside the
 * picture.
 *
 * @param cur - The cursor in picture pixels.
 * @param d - The finger's movement in screen pixels.
 * @param dt - The time since the last event in ms.
 * @param v - The picture's transform.
 * @param fit - The picture's fitted size.
 * @param nat - The picture's own size in pixels.
 */
export function moveCursor(cur: Pt, d: Pt, dt: number, v: View, fit: Size, nat: Size): Pt {
  if (!fit.w) return cur;
  const k = (nat.w / (fit.w * v.s)) * trackpadGain(Math.hypot(d.x, d.y), dt);
  return { x: Math.min(nat.w - 1, Math.max(0, cur.x + d.x * k)), y: Math.min(nat.h - 1, Math.max(0, cur.y + d.y * k)) };
}

/**
 * Keeps the cursor inside the part of the picture that is on screen, moving the picture when the cursor reaches the
 * viewer's edge (so a zoomed-in trackpad never loses its cursor).
 *
 * @returns The adjusted transform (the same one when the cursor is in view).
 */
export function followCursor(v: View, cur: Pt, fit: Size, nat: Size, vp: Size, margin = 24): View {
  if (v.s <= 1 || !nat.w) return v;
  const sx = v.tx + (cur.x / nat.w) * fit.w * v.s;
  const sy = v.ty + (cur.y / nat.h) * fit.h * v.s;
  const dx = sx < margin ? margin - sx : sx > vp.w - margin ? vp.w - margin - sx : 0;
  const dy = sy < margin ? margin - sy : sy > vp.h - margin ? vp.h - margin - sy : 0;
  return dx || dy ? panBy(v, { x: dx, y: dy }, fit, vp) : v;
}

/**
 * Turns a two-finger drag into mouse-wheel notches. Fingers going up scroll the page down (like a phone). The leftover
 * movement is carried to the next call so a slow drag still scrolls.
 *
 * @param acc - Carried movement in screen pixels.
 * @param dy - The fingers' vertical movement now (positive = down).
 * @param px - Screen pixels per notch.
 * @returns `steps` (positive scrolls down) and the movement left over.
 */
export function wheelSteps(acc: number, dy: number, px = 36): { steps: number; rest: number } {
  const total = acc - dy;
  const steps = Math.trunc(total / px);
  return { steps, rest: total - steps * px };
}

/** Whether a touch counts as a tap: short and hardly moved (screen pixels, ms). */
export function isTap(moved: number, ms: number, maxMove = 10, maxMs = 300): boolean {
  return moved <= maxMove && ms <= maxMs;
}

/** The distance between two points, and their middle. */
export function pair(a: Pt, b: Pt): { dist: number; mid: Pt } {
  return { dist: Math.hypot(a.x - b.x, a.y - b.y), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
}

/** A monitor's place on the desktop (the server's displays list: the system's logical units). */
export interface Mon { id: string; x: number; y: number; width: number; height: number }
/** A side of the picture. */
export type Edge = "left" | "right" | "up" | "down";

/** How far (screen pixels) a finger must keep pushing the cursor against an edge before the viewer follows it. */
export const EDGE_PX = 60;

/**
 * Counts a finger pushing the trackpad cursor against the picture's edge. The count restarts when the push changes
 * edge or stops.
 *
 * @param cur - The cursor in picture pixels (after this move).
 * @param d - The finger's movement in screen pixels.
 * @param nat - The picture's own size.
 * @param acc - The count so far.
 * @returns The new count and, once it passes {@link EDGE_PX}, the edge to follow.
 */
export function edgePush(cur: Pt, d: Pt, nat: Size, acc: { edge: Edge | null; px: number }): { acc: { edge: Edge | null; px: number }; fire: Edge | null } {
  const edge: Edge | null =
    cur.x <= 0 && d.x < 0 && Math.abs(d.x) >= Math.abs(d.y) ? "left" : cur.x >= nat.w - 1 && d.x > 0 && Math.abs(d.x) >= Math.abs(d.y) ? "right" : cur.y <= 0 && d.y < 0 ? "up" : cur.y >= nat.h - 1 && d.y > 0 ? "down" : null;
  if (!edge) return { acc: { edge: null, px: 0 }, fire: null };
  const px = (acc.edge === edge ? acc.px : 0) + Math.hypot(d.x, d.y);
  return px >= EDGE_PX ? { acc: { edge: null, px: 0 }, fire: edge } : { acc: { edge, px }, fire: null };
}

/**
 * The monitor next to the current one on a side, and where the cursor comes in on it (as shares of its width and
 * height, from the monitors' real places on the desktop, so two monitors of different sizes or heights line up).
 *
 * @param mons - The monitors.
 * @param curId - The monitor shown now.
 * @param edge - The side the cursor left by.
 * @param at - The cursor on the current picture as shares (0..1) of its width and height.
 * @returns The neighbour and the cursor's shares on it, or undefined when there is none on that side.
 */
export function neighbour(mons: readonly Mon[], curId: string, edge: Edge, at: { u: number; v: number }): { id: string; u: number; v: number } | undefined {
  const cur = mons.find((m) => m.id === curId);
  if (!cur) return undefined;
  const horiz = edge === "left" || edge === "right";
  const px = cur.x + at.u * cur.width;
  const py = cur.y + at.v * cur.height;
  const line = edge === "right" ? cur.x + cur.width : edge === "left" ? cur.x : edge === "down" ? cur.y + cur.height : cur.y;
  const gapOf = (m: Mon) => (edge === "right" ? m.x - line : edge === "left" ? line - (m.x + m.width) : edge === "down" ? m.y - line : line - (m.y + m.height));
  // Beside the edge (a small gap or overlap allowed), nearest first; the one that spans the cursor's place wins ties.
  const spans = (m: Mon) => (horiz ? py >= m.y && py <= m.y + m.height : px >= m.x && px <= m.x + m.width);
  const beside = mons.filter((m) => m.id !== cur.id && gapOf(m) >= -4 && gapOf(m) <= 40).sort((a, b) => Number(spans(b)) - Number(spans(a)) || gapOf(a) - gapOf(b));
  const n = beside[0];
  if (!n) return undefined;
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  const u = horiz ? (edge === "right" ? 0.01 : 0.99) : clamp((px - n.x) / n.width);
  const v = horiz ? clamp((py - n.y) / n.height) : edge === "down" ? 0.01 : 0.99;
  return { id: n.id, u, v };
}

/** Where "follow the cursor" stands: the monitor the cursor was on at the last check. */
export interface FollowState { last?: string }

/**
 * One step of "follow the cursor": the phone shows the monitor the mouse cursor is on. It switches only when the cursor
 * moved to another monitor since the last check, so a monitor picked by hand stays until the cursor changes monitor
 * again. Nothing changes while the whole desktop ("all") is shown, or when the cursor is on no known monitor.
 *
 * @param st - The state from the last check.
 * @param cursorOn - The monitor the cursor is on now (undefined: unknown).
 * @param shown - The monitor shown now ("all" = the whole desktop).
 * @param known - The monitors' ids.
 * @returns The new state and the monitor to switch to, when there is one.
 */
export function followMonitor(st: FollowState, cursorOn: string | undefined, shown: string, known: readonly string[]): { st: FollowState; pick?: string } {
  if (!cursorOn || !known.includes(cursorOn) || cursorOn === st.last) return { st };
  return { st: { last: cursorOn }, ...(shown !== "all" && shown !== cursorOn ? { pick: cursorOn } : {}) };
}

/** What the phone says after "Pull the focused window here" (the server's answer), in Hebrew and English. */
export function pullMessage(result: string, he: boolean): string {
  const m: Record<string, [string, string]> = {
    moved: ["החלון הובא למסך הזה.", "The window is here now."],
    here: ["החלון כבר במסך הזה.", "The window is already on this monitor."],
    "no-window": ["אין חלון פעיל להביא.", "There is no window in front to bring."],
    "no-monitor": ["המסך הזה כבר לא מחובר.", "That monitor is not connected any more."],
    unsupported: ["המחשב הזה עוד לא יודע להזיז חלונות.", "This computer cannot move windows yet."],
  };
  const t = m[result] ?? ["לא הצלחתי להזיז את החלון.", "Could not move the window."];
  return he ? t[0] : t[1];
}

/** "Wake the screen" (brief 09, board RemoteWakeNote): nothing asked, waking, the picture came back, or it failed. */
export type WakeState = "idle" | "waking" | "on" | "failed";

/** What moves the wake state: the tap, the PC refusing, a picture (dark or not), or the waiting time running out. */
export type WakeEvent = "tap" | "refused" | "dark" | "picture" | "timeout";

/** How long "Waking…" waits for a lit picture before it says the wake failed, and how long "Screen is on" stays. */
export const WAKE_WAIT_MS = 8000;
export const WAKE_ON_MS = 3000;

/**
 * The next state of the "Wake the screen" note.
 *
 * @param s - The state now.
 * @param e - What happened.
 * @returns The next state ("on" only after a waking that got a lit picture; a timeout ends "waking" as failed and "on" as idle).
 */
export function wakeStep(s: WakeState, e: WakeEvent): WakeState {
  if (e === "tap") return "waking";
  if (e === "refused") return s === "waking" ? "failed" : s;
  if (e === "picture") return s === "waking" || s === "failed" ? "on" : s;
  if (e === "timeout") return s === "waking" ? "failed" : s === "on" ? "idle" : s;
  return s;
}

/**
 * Whole seconds until the PC's next capture try, for "No screen found. Trying again in 2 s".
 *
 * @param since - When the note appeared (ms).
 * @param now - The time now (ms).
 * @param every - The PC's pause between tries (ms, from its no-capture message).
 * @returns 1 to every/1000.
 */
export function retryIn(since: number, now: number, every = 3000): number {
  const step = Math.max(1000, every);
  return Math.max(1, Math.ceil((step - (Math.max(0, now - since) % step)) / 1000));
}

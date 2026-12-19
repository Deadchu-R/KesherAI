/**
 * Point-to-confirm (CD-5, c-15 §3): turn an engine bridge's answer for one object into an OS pixel, so the
 * overlay can draw its "is this the one?" bubble on it.
 *
 * The bridge commands this expects (not built yet; they live in `integrations/`):
 * - Unity `screen_point` → `{ x, y, z, viewport: { x, y, width, height }, pixelsPerPoint }`: `x, y, z` from
 *   `Camera.WorldToScreenPoint` of the Scene/Game view camera (pixels, origin bottom-left, `z` = depth, below 0 is
 *   behind the camera); `viewport` is the view's rect on the screen in GUI points (top-left origin, from
 *   `GUIUtility.GUIToScreenPoint`); `pixelsPerPoint` is `EditorGUIUtility.pixelsPerPoint`.
 * - Unreal `world_to_pixel` → `{ x, y, viewport: { x, y, width, height }, dpiScale }`: `x, y` from
 *   `FSceneView::WorldToPixel` (viewport pixels, top-left origin; the call fails behind the camera, then the bridge
 *   sends `behind: true`); `viewport` is the viewport widget's absolute desktop position and size in pixels
 *   (`GetCachedGeometry().LocalToAbsolute`), already physical, so `dpiScale` is only kept for the bubble's size.
 */

/** A rect in OS pixels (or GUI points for Unity's viewport before scaling). */
export interface EngineRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What the Unity bridge's `screen_point` answers. */
export interface UnityScreenPoint {
  x: number;
  y: number;
  z: number;
  viewport: EngineRect;
  pixelsPerPoint?: number;
}

/** What the Unreal bridge's `world_to_pixel` answers. */
export interface UnrealWorldPixel {
  x: number;
  y: number;
  behind?: boolean;
  viewport: EngineRect;
  dpiScale?: number;
}

/** Where to draw the bubble, or why not. */
export type EnginePointResult =
  | { ok: true; x: number; y: number; viewport: EngineRect; scale: number }
  | { ok: false; reason: "bad-answer" | "behind-camera" | "off-screen" };

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

function goodRect(r: unknown): r is EngineRect {
  const v = r as EngineRect | undefined;
  return !!v && finite(v.x) && finite(v.y) && finite(v.width) && finite(v.height) && v.width > 0 && v.height > 0;
}

function place(x: number, y: number, viewport: EngineRect, scale: number): EnginePointResult {
  // Half a pixel of slack: an object exactly on the edge still counts as on screen.
  if (x < viewport.x - 0.5 || y < viewport.y - 0.5 || x > viewport.x + viewport.width + 0.5 || y > viewport.y + viewport.height + 0.5) {
    return { ok: false, reason: "off-screen" };
  }
  return { ok: true, x: Math.round(x), y: Math.round(y), viewport, scale };
}

/** Unity: flip `y` (bottom-left → top-left), add the view's screen origin, all in physical pixels. */
export function unityPointToOs(answer: unknown): EnginePointResult {
  const a = answer as UnityScreenPoint | undefined;
  if (!a || !finite(a.x) || !finite(a.y) || !finite(a.z) || !goodRect(a.viewport)) return { ok: false, reason: "bad-answer" };
  if (a.z < 0) return { ok: false, reason: "behind-camera" };
  const scale = finite(a.pixelsPerPoint) && a.pixelsPerPoint > 0 ? a.pixelsPerPoint : 1;
  const viewport: EngineRect = {
    x: Math.round(a.viewport.x * scale),
    y: Math.round(a.viewport.y * scale),
    width: Math.round(a.viewport.width * scale),
    height: Math.round(a.viewport.height * scale),
  };
  return place(viewport.x + a.x, viewport.y + (viewport.height - a.y), viewport, scale);
}

/** Unreal: the pixel is already top-left and physical; add the viewport's desktop origin. */
export function unrealPointToOs(answer: unknown): EnginePointResult {
  const a = answer as UnrealWorldPixel | undefined;
  if (a && a.behind === true) return { ok: false, reason: "behind-camera" };
  if (!a || !finite(a.x) || !finite(a.y) || !goodRect(a.viewport)) return { ok: false, reason: "bad-answer" };
  const scale = finite(a.dpiScale) && a.dpiScale > 0 ? a.dpiScale : 1;
  return place(a.viewport.x + a.x, a.viewport.y + a.y, a.viewport, scale);
}

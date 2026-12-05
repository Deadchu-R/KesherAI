/**
 * The computer's monitors for remote control from the phone (several monitors): the list from Electron's `screen`
 * and one picture per monitor from `desktopCapturer` (no PowerShell per picture, and only the chosen monitor is
 * encoded and sent). The core maps taps (packages/core/src/displays.ts).
 *
 * Research: docs/research/gemini/gemini-2026-11-30-remote-control-of-a-pc-with-se.md. Language and weight: this is
 * TypeScript on Electron's own capture, the light first step; the research's native Rust capture with hardware H.264
 * (DXGI / ScreenCaptureKit / PipeWire) is a later, larger task. Pictures stay in memory and are never written or
 * logged.
 */
import type { DisplayInfo, DisplayShot, DisplaySource, Rect } from "@kesher/core";
import { isDarkBitmap } from "./frame-blank.js";

/** The part of an Electron display used here. */
export interface ElectronDisplay {
  id: number;
  label?: string;
  bounds: Rect;
  size: { width: number; height: number };
  scaleFactor: number;
}

/** The part of Electron's `screen` used here. */
export interface ScreenApi {
  getAllDisplays(): ElectronDisplay[];
  getPrimaryDisplay(): ElectronDisplay;
  /** Windows only: DIP to physical screen pixels (knows mixed DPI). */
  dipToScreenRect?(window: null, rect: Rect): Rect;
}

/** The part of a `desktopCapturer` source used here. */
export interface CaptureSource {
  display_id: string;
  thumbnail: CaptureImage;
}

/** The part of Electron's `NativeImage` used here (`resize` is absent in some tests). */
export interface CaptureImage {
  isEmpty(): boolean;
  getSize(): { width: number; height: number };
  toJPEG(quality: number): Buffer;
  resize?(options: { width: number; quality?: "good" | "better" | "best" }): { toBitmap(): Buffer; getSize(): { width: number; height: number } };
}

/**
 * Whether a captured picture is all black (monitor asleep or off, computer locked), from a 32 px wide copy (well
 * under a millisecond; the full picture is never read pixel by pixel).
 */
export function looksDark(img: CaptureImage): boolean {
  if (!img.resize) return false;
  try {
    const small = img.resize({ width: 32, quality: "good" });
    const { width, height } = small.getSize();
    return isDarkBitmap(small.toBitmap(), width, height);
  } catch {
    return false;
  }
}

/** The part of Electron's `desktopCapturer` used here. */
export type Capturer = (options: { types: Array<"screen">; thumbnailSize: { width: number; height: number } }) => Promise<CaptureSource[]>;

/**
 * Where a monitor is in the input code's units (packages/core/src/computer.ts): physical pixels on Windows (that code
 * is per-monitor DPI aware), points on macOS (System Events), pixels on Linux (X11: DIP × scale).
 *
 * @param platform - `process.platform`.
 * @param toScreen - Windows' exact DIP → physical converter, when there is one.
 */
export function inputRect(platform: string, bounds: Rect, scaleFactor: number, toScreen?: (r: Rect) => Rect): Rect {
  if (platform === "darwin") return { ...bounds };
  if (platform === "win32" && toScreen) {
    try {
      return toScreen(bounds);
    } catch {
      // fall through to the plain scale
    }
  }
  const s = scaleFactor > 0 ? scaleFactor : 1;
  return { x: Math.round(bounds.x * s), y: Math.round(bounds.y * s), width: Math.round(bounds.width * s), height: Math.round(bounds.height * s) };
}

/**
 * The monitors, numbered 1, 2, 3… left to right, then top to bottom.
 *
 * @param platform - `process.platform`.
 */
export function listDisplays(screen: ScreenApi, platform: string): DisplayInfo[] {
  const primary = screen.getPrimaryDisplay().id;
  const toScreen = screen.dipToScreenRect ? (r: Rect) => screen.dipToScreenRect!(null, r) : undefined;
  return screen
    .getAllDisplays()
    .map((d) => {
      const px = { width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) };
      const name = (d.label ?? "").replace(/[^\p{L}\p{N} ._()-]/gu, "").trim().slice(0, 40);
      return { id: String(d.id), label: name || `${px.width}×${px.height}`, bounds: { ...d.bounds }, input: inputRect(platform, d.bounds, d.scaleFactor, toScreen), scaleFactor: d.scaleFactor, primary: d.id === primary };
    })
    .sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y)
    .map((d, i) => ({ ...d, index: i + 1 }));
}

/**
 * Pairs capture sources with monitors: by `display_id`, or by order where the system gives none (some Linux setups).
 *
 * @param displays - Electron's own order (`getAllDisplays`), the same order the sources come in.
 */
export function matchSources<T extends { display_id: string }>(sources: T[], displays: Array<{ id: number }>): Map<string, T> {
  const out = new Map<string, T>();
  sources.forEach((s, i) => {
    const id = s.display_id || (displays[i] ? String(displays[i]!.id) : "");
    if (id) out.set(id, s);
  });
  return out;
}

/**
 * The monitors and their pictures, for the core's remote control.
 *
 * @param screen - Electron's `screen`.
 * @param capture - Electron's `desktopCapturer.getSources`.
 * @param platform - `process.platform`.
 * @param onView - Called on each picture the phone gets (main.ts keeps the monitors awake while someone watches).
 */
export function displaySource(screen: ScreenApi, capture: Capturer, platform: string, onView?: () => void): DisplaySource {
  return {
    list: () => listDisplays(screen, platform),
    ...(onView ? { viewing: onView } : {}),
    async capture(maxWidth: number, ids?: string[]): Promise<DisplayShot[]> {
      const all = screen.getAllDisplays();
      const want = ids ? all.filter((d) => ids.includes(String(d.id))) : all;
      if (!want.length) return [];
      // Never larger than the monitor itself; tall (portrait) monitors get room for their height.
      const physical = (d: ElectronDisplay) => Math.round(d.size.width * d.scaleFactor);
      const width = Math.max(64, Math.min(Math.round(maxWidth), Math.max(...want.map(physical))));
      const tallest = Math.max(...want.map((d) => d.size.height / Math.max(1, d.size.width)));
      const sources = matchSources(await capture({ types: ["screen"], thumbnailSize: { width, height: Math.ceil(width * tallest) } }), all);
      const shots: DisplayShot[] = [];
      for (const d of want) {
        const img = sources.get(String(d.id))?.thumbnail;
        if (!img || img.isEmpty()) continue;
        const size = img.getSize();
        const dark = looksDark(img);
        shots.push({ id: String(d.id), image: img.toJPEG(width <= 200 ? 60 : 75), type: "image/jpeg", width: size.width, height: size.height, ...(dark ? { dark } : {}) });
      }
      return shots;
    },
  };
}

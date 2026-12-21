/**
 * Live scene view (r-20261220-41): the pure parts of the chat's scene player, inspired by open-scenes (MIT): one
 * picture plus its depth (and optionally normals) played live with a sun that moves through the day and weather. No GPU
 * and no network here, so it is tested on its own; the drawing is in live-scene-gl.ts, loaded on first use.
 */

/** A scene bundle's manifest (`*.scene.json`); the picture paths are relative to the manifest, in the chat's folder. */
export interface SceneBundle {
  name: string;
  /** The photo (albedo). */
  image: string;
  /** Depth, white = near (optional: without it the scene is flat). */
  depth?: string;
  /** Normals (optional: they are derived from the depth). */
  normal?: string;
  /** Start hour 0-24. */
  timeOfDay: number;
  weather: WeatherId;
}

export type WeatherId = "clear" | "cloud" | "rain" | "snow" | "fog";
export const WEATHERS: readonly { id: WeatherId; he: string; en: string }[] = [
  { id: "clear", he: "בהיר", en: "Clear" },
  { id: "cloud", he: "מעונן", en: "Cloudy" },
  { id: "rain", he: "גשם", en: "Rain" },
  { id: "snow", he: "שלג", en: "Snow" },
  { id: "fog", he: "ערפל", en: "Fog" },
];

/** The chat files the live-scene surface opens (defined in surface-files.ts, which the surface index loads). */
export { SCENE_BUNDLE_FILES } from "./surface-files";

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/**
 * Reads a bundle manifest.
 *
 * @param raw - The parsed JSON.
 * @param fallbackName - The name when the manifest has none.
 * @returns The bundle, or undefined when it has no usable `image`.
 */
export function parseBundle(raw: unknown, fallbackName = "scene"): SceneBundle | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  const str = (k: string) => (typeof o[k] === "string" && o[k] ? (o[k] as string) : undefined);
  const image = str("image");
  if (!image) return undefined;
  const w = WEATHERS.find((x) => x.id === o["weather"])?.id ?? "clear";
  const t = typeof o["timeOfDay"] === "number" && Number.isFinite(o["timeOfDay"]) ? clamp(o["timeOfDay"], 0, 24) : 14;
  const out: SceneBundle = { name: str("name") ?? fallbackName, image, timeOfDay: t, weather: w };
  const depth = str("depth");
  const normal = str("normal");
  if (depth) out.depth = depth;
  if (normal) out.normal = normal;
  return out;
}

/**
 * Resolves a picture path in a manifest against the manifest's own folder (no `..` out of the chat's folder).
 *
 * @param manifestPath - The manifest's path in the chat's folder.
 * @param rel - The picture path inside the manifest.
 * @returns The path in the chat's folder, or undefined when it leaves it.
 */
export function resolveAsset(manifestPath: string, rel: string): string | undefined {
  if (/^[a-z]+:|^\/|\\/i.test(rel)) return undefined;
  const parts = manifestPath.split("/").slice(0, -1);
  for (const seg of rel.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") { if (!parts.length) return undefined; parts.pop(); } else parts.push(seg);
  }
  return parts.join("/");
}

/** The sun for an hour of the day: the direction towards it (x right, y up, z towards the viewer), its colour and strength. */
export interface Sun { dir: [number, number, number]; color: [number, number, number]; strength: number; ambient: [number, number, number] }

/**
 * The light at an hour: the sun rises at 6, is highest at 12 and sets at 18; warm near the horizon, a dim blue ambient
 * at night (a moon from the opposite side).
 *
 * @param hour - 0-24.
 * @param weather - Cloud, rain and fog dim and flatten the sun.
 * @returns The light.
 */
export function sunAt(hour: number, weather: WeatherId = "clear"): Sun {
  const h = ((hour % 24) + 24) % 24;
  const day = h >= 6 && h <= 18;
  const a = day ? ((h - 6) / 12) * Math.PI : ((((h + 18) % 24) / 12) * Math.PI); // moon: 18-6
  const elev = Math.sin(a);
  const dir: [number, number, number] = [-Math.cos(a), 0.15 + 0.85 * Math.abs(elev), 0.45];
  const len = Math.hypot(...dir);
  const n: [number, number, number] = [dir[0] / len, dir[1] / len, dir[2] / len];
  const low = 1 - Math.abs(elev); // 1 at the horizon
  const dim = weather === "clear" ? 1 : weather === "cloud" ? 0.55 : weather === "snow" ? 0.5 : weather === "fog" ? 0.4 : 0.35;
  const base = day ? Math.pow(Math.abs(elev), 0.6) : 0.12;
  const color: [number, number, number] = day ? [1, 0.95 - 0.35 * low, 0.85 - 0.6 * low] : [0.55, 0.65, 1];
  const amb = day ? 0.18 + 0.2 * Math.abs(elev) : 0.07;
  return { dir: n, color, strength: base * dim, ambient: day ? [amb * 0.9, amb, amb * 1.15] : [amb * 0.8, amb * 0.9, amb * 1.6] };
}

/** How much of each weather the shader draws: rain and snow density, fog amount. */
export function weatherParams(w: WeatherId): { rain: number; snow: number; fog: number; cloud: number } {
  return { rain: w === "rain" ? 1 : 0, snow: w === "snow" ? 1 : 0, fog: w === "fog" ? 0.7 : w === "rain" ? 0.25 : w === "snow" ? 0.2 : 0, cloud: w === "clear" ? 0 : w === "fog" ? 0.3 : 0.7 };
}

/** "14:30" for an hour of 14.5. */
export function hourLabel(h: number): string {
  const m = Math.round((h % 1) * 60);
  const hh = Math.floor(h) + (m === 60 ? 1 : 0);
  return `${String(hh % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** The frame rate over the last frames: the mean of the intervals (ms) as frames per second. */
export function fpsOf(intervalsMs: readonly number[]): number {
  if (!intervalsMs.length) return 0;
  const mean = intervalsMs.reduce((a, b) => a + b, 0) / intervalsMs.length;
  return mean > 0 ? Math.round(1000 / mean) : 0;
}

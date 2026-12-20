/**
 * Live scene: the pure part (no React, no GPU). A scene bundle is open-scenes style (github.com/egeozin/open-scenes,
 * MIT): one picture plus its G-buffers (normal, depth), listed in a `*.scene.json` manifest next to the pictures. This
 * module reads the manifest, turns the controls (time of day, weather) into the numbers the shader needs, and picks
 * the renderer. The shaders and the drawing are in live-scene-gl.ts, loaded on first use.
 */

/** The weather the viewer can draw. */
export type Weather = "clear" | "cloud" | "rain" | "snow" | "fog";

/** Weather ids in the order the shader numbers them. */
export const WEATHERS: readonly Weather[] = ["clear", "cloud", "rain", "snow", "fog"];

/** The names of the weather buttons. */
export const WEATHER_NAMES: Record<Weather, { he: string; en: string }> = {
  clear: { he: "בהיר", en: "Clear" },
  cloud: { he: "מעונן", en: "Cloudy" },
  rain: { he: "גשם", en: "Rain" },
  snow: { he: "שלג", en: "Snow" },
  fog: { he: "ערפל", en: "Fog" },
};

/** A scene bundle's manifest: the picture files are relative to the manifest's own folder. */
export interface SceneBundle {
  name: string;
  /** The colour picture. */
  albedo: string;
  /** Normals as a picture (rgb = xyz * 0.5 + 0.5); a flat surface when missing. */
  normal?: string;
  /** Depth as a grey picture (white = near); a flat depth when missing. */
  depth?: string;
  /** The hour the picture was taken at (0-24), where the time slider starts. */
  hour: number;
}

/** What the shader gets each frame. */
export interface SceneLight {
  /** Direction to the sun (unit vector, y up, z toward the viewer). */
  sun: [number, number, number];
  color: [number, number, number];
  ambient: number;
}

/**
 * Read a manifest. Anything unusable gives `undefined` so the card shows its plain tile instead of failing.
 *
 * @param json - The parsed manifest.
 * @returns The bundle, or `undefined` when there is no colour picture.
 */
export function parseBundle(json: unknown): SceneBundle | undefined {
  if (!json || typeof json !== "object") return undefined;
  const o = json as Record<string, unknown>;
  const pic = (v: unknown): string | undefined => (typeof v === "string" && v.length > 0 && v.length < 300 && !/^[a-z]+:|^\/|\.\.[\\/]/i.test(v) ? v : undefined);
  const albedo = pic(o.albedo ?? o.color ?? o.image);
  if (!albedo) return undefined;
  const hour = typeof o.hour === "number" && o.hour >= 0 && o.hour <= 24 ? o.hour : 12;
  return { name: typeof o.name === "string" ? o.name.slice(0, 80) : albedo, albedo, normal: pic(o.normal), depth: pic(o.depth), hour };
}

/**
 * Where a picture of the bundle is: the manifest's folder plus the picture's name (both with `/`).
 *
 * @param manifest - The manifest's path in the chat's folder.
 * @param file - A picture name from the manifest.
 */
export function siblingPath(manifest: string, file: string): string {
  const i = manifest.lastIndexOf("/");
  return (i < 0 ? "" : manifest.slice(0, i + 1)) + file;
}

/**
 * The sun for an hour of the day: it rises at 6, is highest at 12 and sets at 18; at night a dim blue moon light.
 * Warm and low near sunrise and sunset.
 *
 * @param hour - 0-24.
 * @param weather - Cloud and fog take away direct light.
 */
export function lightAt(hour: number, weather: Weather): SceneLight {
  const h = ((hour % 24) + 24) % 24;
  const day = h >= 6 && h <= 18;
  const t = day ? (h - 6) / 12 : 0;
  const elev = day ? Math.sin(t * Math.PI) : 0.25;
  const az = day ? (t - 0.5) * 2 : -0.4;
  const sun: [number, number, number] = [az * 0.9, 0.15 + 0.85 * elev, 0.5];
  const n = Math.hypot(...sun);
  const warm = day ? 1 - Math.min(1, elev * 1.6) : 0;
  const base: [number, number, number] = day ? [1, 0.93 - 0.3 * warm, 0.82 - 0.5 * warm] : [0.35, 0.45, 0.8];
  const strength = (day ? 0.35 + 0.9 * elev : 0.25) * (weather === "clear" ? 1 : weather === "cloud" ? 0.5 : weather === "fog" ? 0.4 : 0.35);
  return {
    sun: [sun[0] / n, sun[1] / n, sun[2] / n],
    color: [base[0] * strength, base[1] * strength, base[2] * strength],
    ambient: (day ? 0.28 + 0.2 * elev : 0.16) * (weather === "clear" ? 1 : 0.9),
  };
}

/** The size of the uniform block in floats (three vec4). */
export const UNIFORM_FLOATS = 12;

/**
 * The shader's uniform block: `sun.xyz, ambient | color.rgb, weather id | intensity, seconds, aspect, shadows`.
 *
 * @param light - From {@link lightAt}.
 * @param weather - The weather.
 * @param intensity - 0-1: how strong the weather is.
 * @param seconds - Time since the viewer started (rain and snow move with it).
 * @param aspect - Picture width / height.
 * @param shadows - Draw the screen-space shadows.
 * @param out - A block to reuse.
 */
export function packUniforms(light: SceneLight, weather: Weather, intensity: number, seconds: number, aspect: number, shadows: boolean, out = new Float32Array(UNIFORM_FLOATS)): Float32Array {
  out.set([light.sun[0], light.sun[1], light.sun[2], light.ambient, light.color[0], light.color[1], light.color[2], WEATHERS.indexOf(weather), Math.min(1, Math.max(0, intensity)), seconds, aspect, shadows ? 1 : 0]);
  return out;
}

/** Which renderer a machine gets. `webgpu` first, `webgl2` as the fallback, `none` draws a still picture. */
export type Renderer = "webgpu" | "webgl2" | "none";

/**
 * Pick the renderer from what the browser has (no drawing here, so it is testable).
 *
 * @param hasGpu - `navigator.gpu` exists.
 * @param hasGl2 - A WebGL2 context can be made.
 * @param forced - A renderer the user chose (it is used only when the machine has it).
 */
export function chooseRenderer(hasGpu: boolean, hasGl2: boolean, forced?: Renderer): Renderer {
  if (forced === "webgpu" && hasGpu) return "webgpu";
  if (forced === "webgl2" && hasGl2) return "webgl2";
  if (forced === "none") return "none";
  return hasGpu ? "webgpu" : hasGl2 ? "webgl2" : "none";
}

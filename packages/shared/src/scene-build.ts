/**
 * Image -> calibrated 3D scene (task r-20261220-42-11; idea from open-scenes, MIT). Pure helpers only: the steps and
 * what each needs, the GPU rule, the depth map -> metric quad mesh step (pinhole intrinsics) and the per-engine
 * export settings. Running the models (MoGe-2, SegFormer/ViTMatte, Blender) is the caller's job and stays optional.
 */
import type { QuadMesh } from "./kesher3d.js";

/** One step of the pipeline. */
export interface SceneStep {
  id: "depth" | "sky" | "repair" | "mesh" | "bake" | "judge" | "export";
  /** Hebrew label for the live step list. */
  he: string;
  en: string;
  /** What runs it (replaces the paid API open-scenes used). */
  runner: string;
  /** Needs the local GPU (so only in the night window and never while a game runs). */
  gpu: boolean;
  /** Rough VRAM (GB) and time (minutes) for one 1080p photo; to be checked in the research log. */
  vramGb: number;
  minutes: number;
  /** Optional side app / model package installed on first use (with approval). */
  installs?: string;
  /** The step waits for the user's approval (phone or desktop). */
  approve?: boolean;
}

export const SCENE_STEPS: readonly SceneStep[] = [
  { id: "depth", he: "עומק מטרי ופרמטרי מצלמה", en: "Metric depth and intrinsics", runner: "MoGe-2 (local)", gpu: true, vramGb: 6, minutes: 1, installs: "moge-2" },
  { id: "sky", he: "מסכת שמיים", en: "Sky matte", runner: "SegFormer-B5 + ViTMatte (local)", gpu: true, vramGb: 4, minutes: 1, installs: "segformer-vitmatte" },
  { id: "repair", he: "תיקון ושדרוג הרקע", en: "Plate repair and upscale", runner: "Gemini through the user's plan (no API key)", gpu: false, vramGb: 0, minutes: 2, approve: true },
  { id: "mesh", he: "רשת מכוילת מהעומק", en: "Calibrated mesh from depth", runner: "KesherAI (CPU)", gpu: false, vramGb: 0, minutes: 1 },
  { id: "bake", he: "אפייה ופיזיקה", en: "Bake and physics", runner: "Blender 4.2+ (side app)", gpu: false, vramGb: 0, minutes: 5, installs: "blender" },
  { id: "judge", he: "שיפוט איכות", en: "Quality judge", runner: "GhostCLI or a local model (not Claude)", gpu: false, vramGb: 0, minutes: 1, approve: true },
  { id: "export", he: "ייצוא לעורך ולמנוע", en: "Export to the editor and engine", runner: "KesherAI (CPU)", gpu: false, vramGb: 0, minutes: 1 },
];

/** The local GPU window: 23:00 to 08:00, and never while a game runs. */
export function sceneGpuAllowed(hour: number, gameRunning: boolean): boolean {
  if (gameRunning) return false;
  return hour >= 23 || hour < 8;
}

/** The steps still blocked right now (GPU steps outside the window), by id. */
export function sceneBlockedSteps(hour: number, gameRunning: boolean): string[] {
  const ok = sceneGpuAllowed(hour, gameRunning);
  return SCENE_STEPS.filter((s) => s.gpu && !ok).map((s) => s.id);
}

/** Total time and the largest VRAM need of the steps (for the plan shown before starting). */
export function scenePlanTotals(): { minutes: number; peakVramGb: number } {
  return { minutes: SCENE_STEPS.reduce((a, s) => a + s.minutes, 0), peakVramGb: Math.max(...SCENE_STEPS.map((s) => s.vramGb)) };
}

/** Pinhole camera in pixels. */
export interface Intrinsics {
  fx: number;
  fy: number;
  cx: number;
  cy: number;
}

/** Intrinsics from a horizontal field of view (radians), square pixels, centered. */
export function intrinsicsFromFov(width: number, height: number, hfov: number): Intrinsics {
  const fx = width / 2 / Math.tan(hfov / 2);
  return { fx, fy: fx, cx: width / 2, cy: height / 2 };
}

/** Options for {@link depthToQuadMesh}. */
export interface DepthMeshOptions {
  /** Take every Nth pixel (default 1). */
  stride?: number;
  /** Per-pixel mask: nonzero = sky; those pixels get no face. */
  skyMask?: Uint8Array;
  /** Cut a face when its corner depths differ by more than this fraction of the nearest one (default 0.1). */
  maxJump?: number;
}

/**
 * Turn a metric depth map (meters along the camera's forward axis, row-major, top row first) into a quad mesh in meters.
 * Camera at the origin, +Y up, -Z forward (glTF). Invalid depth (not finite, <= 0), sky pixels and depth cliffs get no face.
 */
export function depthToQuadMesh(depth: Float32Array, width: number, height: number, k: Intrinsics, id: string, name: string, o: DepthMeshOptions = {}): QuadMesh {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2 || depth.length !== width * height) throw new Error("depth map size does not match");
  const stride = Math.max(1, Math.floor(o.stride ?? 1));
  const maxJump = o.maxJump ?? 0.1;
  const gw = Math.floor((width - 1) / stride) + 1;
  const gh = Math.floor((height - 1) / stride) + 1;
  const index = new Int32Array(gw * gh).fill(-1);
  const pos: number[] = [];
  const valid = (px: number): boolean => {
    const d = depth[px]!;
    return Number.isFinite(d) && d > 0 && !(o.skyMask && o.skyMask[px]);
  };
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      const x = gx * stride;
      const y = gy * stride;
      const px = y * width + x;
      if (!valid(px)) continue;
      const d = depth[px]!;
      index[gy * gw + gx] = pos.length / 3;
      pos.push(((x - k.cx) / k.fx) * d, -((y - k.cy) / k.fy) * d, -d);
    }
  }
  const faces: number[] = [];
  for (let gy = 0; gy + 1 < gh; gy++) {
    for (let gx = 0; gx + 1 < gw; gx++) {
      const c = [gy * gw + gx, gy * gw + gx + 1, (gy + 1) * gw + gx + 1, (gy + 1) * gw + gx];
      const vs = c.map((i) => index[i]!);
      if (vs.some((v) => v < 0)) continue;
      const ds = c.map((i) => depth[Math.floor(i / gw) * stride * width + (i % gw) * stride]!);
      if (Math.max(...ds) - Math.min(...ds) > maxJump * Math.min(...ds)) continue;
      faces.push(vs[0]!, vs[1]!, vs[2]!, vs[3]!);
    }
  }
  return { id, name, positions: new Float32Array(pos), faces: new Uint32Array(faces) };
}

/** Per-engine export settings for a glTF scene in meters, Y up. */
export interface EngineExport {
  engine: "unity" | "unreal" | "godot";
  /** Multiply meters by this to get the engine's unit. */
  scale: number;
  /** Axes as the engine reads them. */
  axes: string;
  /** Where the file goes in the project. */
  folder: string;
}

export const ENGINE_EXPORTS: readonly EngineExport[] = [
  { engine: "unity", scale: 1, axes: "Y up, left-handed (glTF importer flips Z)", folder: "Assets/Scenes3D" },
  { engine: "unreal", scale: 100, axes: "Z up, left-handed (centimeters)", folder: "Content/Scenes3D" },
  { engine: "godot", scale: 1, axes: "Y up, right-handed", folder: "scenes3d" },
];

/** Positions as the engine wants them (glTF meters, Y up, -Z forward). Returns a new array. */
export function positionsForEngine(positions: Float32Array, engine: EngineExport["engine"]): Float32Array {
  const e = ENGINE_EXPORTS.find((x) => x.engine === engine);
  if (!e) throw new Error("unknown engine");
  const out = new Float32Array(positions.length);
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i]!;
    const y = positions[i + 1]!;
    const z = positions[i + 2]!;
    if (engine === "unreal") {
      // forward (-Z) -> +X, right (+X) -> +Y, up (+Y) -> +Z, in centimeters
      out[i] = -z * e.scale;
      out[i + 1] = x * e.scale;
      out[i + 2] = y * e.scale;
    } else {
      out[i] = x * e.scale;
      out[i + 1] = y * e.scale;
      out[i + 2] = z * e.scale;
    }
  }
  return out;
}

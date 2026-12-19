/**
 * Applying queued collaborator moves (KesherAI/pending-moves.json) to a Unity scene file while Unity is closed (GE-12).
 * The KesherAI Unity package applies them as one Undo step when the scene opens; this does the same on the saved
 * text, so the scene is right before Unity opens it. Only plain scene objects (a Transform's own document) are
 * changed here; a placed prefab's moves (id "a:b") stay queued for the package.
 */
import type { UnityMove } from "./unity-scene.js";

/** What applying did. */
export interface ApplyResult {
  /** The new scene text. */
  text: string;
  /** Names of the objects moved. */
  applied: string[];
  /** Names left where they are, because they moved in Unity too since the move was made (the package's rule). */
  clashes: string[];
  /** Moves not applied here (a placed prefab, or no such Transform): they stay queued for the package. */
  left: UnityMove[];
}

const NUM = "-?[\\d.]+(?:e[+-]?\\d+)?";

/** A float as Unity writes it (up to 9 significant digits, no "-0"). */
export function unityNum(n: number): string {
  const v = Number(n.toPrecision(9));
  return Object.is(v, -0) ? "0" : String(v);
}

/** Unity's euler angles (degrees, its Z-X-Y order) of a quaternion, for m_LocalEulerAnglesHint. */
export function eulerOf(q: readonly number[]): [number, number, number] {
  const [x = 0, y = 0, z = 0, w = 1] = q;
  const deg = (r: number) => (r * 180) / Math.PI;
  const sx = Math.max(-1, Math.min(1, 2 * (w * x - y * z)));
  // Straight up or down (gimbal lock): only y + z is known, so z is 0.
  if (Math.abs(sx) > 0.99999) return [deg(Math.asin(sx)), deg(2 * Math.atan2(y, w)), 0];
  return [deg(Math.asin(sx)), deg(Math.atan2(2 * (w * y + x * z), 1 - 2 * (x * x + y * y))), deg(Math.atan2(2 * (w * z + x * y), 1 - 2 * (x * x + z * z)))];
}

function readVec(body: string, key: string, axes: readonly string[]): number[] | undefined {
  const line = new RegExp(`^\\s*${key}: \\{([^}\\n]*)\\}`, "m").exec(body)?.[1];
  if (line === undefined) return undefined;
  const out = axes.map((a) => Number(new RegExp(`(?:^|,)\\s*${a}: (${NUM})`).exec(line)?.[1]));
  return out.every(Number.isFinite) ? out : undefined;
}

function writeVec(body: string, key: string, axes: readonly string[], v: readonly number[]): string {
  return body.replace(new RegExp(`^(\\s*${key}: )\\{[^}\\n]*\\}`, "m"), (_m, pre: string) => `${pre}{${axes.map((a, i) => `${a}: ${unityNum(v[i] ?? 0)}`).join(", ")}}`);
}

const XYZ = ["x", "y", "z"], XYZW = ["x", "y", "z", "w"];

/** The angle in degrees between two rotations. */
function angle(a: readonly number[], b: readonly number[]): number {
  const dot = Math.abs(a.reduce((s, v, i) => s + v * (b[i] ?? 0), 0));
  return (2 * Math.acos(Math.min(1, dot)) * 180) / Math.PI;
}

/**
 * Applies moves to a scene saved as text: each Transform (or RectTransform) named by its file id gets the move's local
 * position, rotation and scale, unless it is no longer where the move started (then Unity's place is kept).
 *
 * @param text - The .unity file.
 * @param moves - The scene's waiting moves.
 * @returns The new text and what happened to each move.
 */
export function applyMovesToScene(text: string, moves: readonly UnityMove[]): ApplyResult {
  if (!/^%YAML/.test(text) || !/--- !u!/.test(text)) throw new Error("This is not a Unity scene saved as text (Edit → Project Settings → Editor → Asset Serialization: Force Text).");
  const byId = new Map(moves.filter((m) => !String(m.id).includes(":")).map((m) => [String(m.id), m]));
  const applied: string[] = [], clashes: string[] = [];
  const done = new Set<string>();
  // Split at each document header, keeping the headers.
  const parts = text.split(/(?=^--- !u!)/m);
  for (let i = 0; i < parts.length; i++) {
    const head = /^--- !u!(4|224) &(-?\d+)([^\n]*)/.exec(parts[i]!);
    if (!head || /stripped/.test(head[3]!)) continue;
    const m = byId.get(head[2]!);
    if (!m) continue;
    let body = parts[i]!;
    const pos = readVec(body, "m_LocalPosition", XYZ), rot = readVec(body, "m_LocalRotation", XYZW);
    if (!pos || !rot) continue;
    done.add(String(m.id));
    const moved = Math.hypot(...pos.map((v, k) => v - (m.from.position[k] ?? 0))) > 1e-3 || angle(rot, m.from.rotation) > 0.05;
    if (moved) {
      clashes.push(m.name || m.id);
      continue;
    }
    body = writeVec(body, "m_LocalRotation", XYZW, m.to.rotation);
    body = writeVec(body, "m_LocalPosition", XYZ, m.to.position);
    body = writeVec(body, "m_LocalScale", XYZ, m.to.scale);
    body = writeVec(body, "m_LocalEulerAnglesHint", XYZ, eulerOf(m.to.rotation));
    parts[i] = body;
    applied.push(m.name || m.id);
  }
  return { text: parts.join(""), applied, clashes, left: moves.filter((m) => !done.has(String(m.id))) };
}

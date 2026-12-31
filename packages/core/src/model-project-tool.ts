/**
 * Planar UV projection from a view: a pure function that gives a mesh's corners picture coordinates (UVs) by
 * projecting them onto a plane facing a given view direction, then fitting the result into 0..1 keeping the
 * aspect ratio. The same maths as the planar mode of the 3D editor's `uv-project.js`, but the plane is named
 * by a camera forward and up instead of an axis, so a part can be photographed from any angle.
 *
 * Conventions, as in `uv-project.js`: the picture's origin is its top-left, v grows downward, and the top of
 * the part (largest along the view's up) is at v = 0. The projection is orthographic: a corner's u is its
 * dot with the view's right, its v its dot with the view's up, so the depth along the forward is dropped.
 * Library only: no GLB, no file, no chat tool, no switch.
 */

/** A 3D direction (camera forward or up), in the mesh's own units. */
export type Vec3 = readonly [number, number, number];

/** What `projectFromView` returns. */
export interface ProjectFromViewResult {
  /** One UV pair per corner of `positions`, in the same order. */
  uv: Float32Array;
  /** The view's right (u axis), unit length. */
  right: Vec3;
  /** The view's up (v axis, flipped so v grows down), unit length. */
  up: Vec3;
  /** The view's forward (the plane's normal), unit length. */
  forward: Vec3;
  /** The projected width and height before fitting (in the mesh's units). */
  extent: { width: number; height: number };
}

/** A direction that is not usable (not three finite numbers, or zero length). */
export class ProjectError extends Error {
  /** @param message - What is wrong with the input. */
  constructor(message: string) {
    super(message);
    this.name = "ProjectError";
  }
}

const EPS = 1e-12;

/**
 * A unit vector from a direction, or a reason it cannot be one.
 *
 * @param v - The direction to normalise.
 * @param name - What it is called in the error message.
 * @returns The unit vector, or a `ProjectError`.
 */
function unit(v: Vec3, name: string): Vec3 {
  if (!Array.isArray(v) || v.length !== 3 || !v.every((x) => typeof x === "number" && Number.isFinite(x))) {
    throw new ProjectError(`${name} must be three finite numbers`);
  }
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < EPS) throw new ProjectError(`${name} must not be zero`);
  return [v[0] / len, v[1] / len, v[2] / len];
}

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/**
 * The view's right and up from a forward and an up, or a reason they cannot be made.
 *
 * The right is `up x forward` (so the view is right-handed: right, up, forward). When the forward is
 * parallel to the up, the cross is zero and the up is replaced by the world axis least aligned with the
 * forward (x, then y, then z, in that order), so the fallback is stable for the same forward.
 *
 * @param forward - The camera's forward (the direction it looks along).
 * @param up - The camera's up.
 * @returns The view's right and up, both unit and perpendicular to the forward.
 * @throws {ProjectError} when either direction is not three finite numbers or is zero.
 */
export function viewBasis(forward: Vec3, up: Vec3): { right: Vec3; up: Vec3 } {
  const f = unit(forward, "forward");
  const u = unit(up, "up");
  let right = cross(u, f);
  if (Math.hypot(right[0], right[1], right[2]) < EPS) {
    // Forward parallel to up: pick the world axis least aligned with the forward, in a fixed order.
    const axes: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    const pick = axes.reduce((best, a) => (Math.abs(dot(f, a)) < Math.abs(dot(f, best)) ? a : best), axes[0]!);
    right = cross(pick, f);
  }
  const r = unit(right, "right");
  // Re-orthogonalise the up against the forward, so the basis is exactly orthonormal.
  const upUnit = unit(cross(f, r), "up");
  return { right: r, up: upUnit };
}

/**
 * Projects a mesh's corners onto a plane facing a view direction and fits the result into 0..1.
 *
 * @param positions - The mesh's corners (x, y, z each, in the mesh's own units).
 * @param forward - The camera's forward (the direction it looks along).
 * @param up - The camera's up.
 * @returns One UV pair per corner, in the same order, all within 0..1, with the top of the part at v = 0.
 * @throws {ProjectError} when a corner is not finite, or a direction is not three finite numbers or is zero.
 */
export function projectFromView(positions: ArrayLike<number>, forward: Vec3, up: Vec3): ProjectFromViewResult {
  const n = Math.floor(positions.length / 3);
  if (n === 0) {
    const { right, up: upUnit } = viewBasis(forward, up);
    return { uv: new Float32Array(0), right, up: upUnit, forward: unit(forward, "forward"), extent: { width: 0, height: 0 } };
  }
  for (let i = 0; i < positions.length; i++) {
    if (!Number.isFinite(positions[i]!)) throw new ProjectError("The mesh has a damaged corner");
  }
  const { right, up: upUnit } = viewBasis(forward, up);
  const f = unit(forward, "forward");
  const raw: number[] = [];
  let loU = Infinity, hiU = -Infinity, loV = Infinity, hiV = -Infinity;
  for (let i = 0; i < n; i++) {
    const p: Vec3 = [positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!];
    const u = dot(p, right);
    const v = dot(p, upUnit);
    raw[i * 2] = u;
    raw[i * 2 + 1] = v;
    if (u < loU) loU = u;
    if (u > hiU) hiU = u;
    if (v < loV) loV = v;
    if (v > hiV) hiV = v;
  }
  const width = hiU - loU;
  const height = hiV - loV;
  const uv = new Float32Array(n * 2);
  if (width <= 0 && height <= 0) {
    // All corners on one point: nothing to fit, put them at the picture's centre.
    for (let i = 0; i < n; i++) {
      uv[i * 2] = 0.5;
      uv[i * 2 + 1] = 0.5;
    }
    return { uv, right, up: upUnit, forward: f, extent: { width: 0, height: 0 } };
  }
  // One scale for both directions, so the aspect is kept; the longer side fills 0..1, the other is centred.
  const scale = 1 / Math.max(width, height, EPS);
  for (let i = 0; i < n; i++) {
    uv[i * 2] = (raw[i * 2]! - loU) * scale;
    // v grows down the picture: the top (largest up) is v = 0.
    uv[i * 2 + 1] = (hiV - raw[i * 2 + 1]!) * scale;
  }
  return { uv, right, up: upUnit, forward: f, extent: { width, height } };
}

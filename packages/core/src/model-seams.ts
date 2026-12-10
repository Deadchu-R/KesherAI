/**
 * A 3D part's seams as they are saved in a GLB: in the part's node `extras` under `kesherSeams` as `{ v, n, idx, e }`
 * (`e` the corner pairs of the seam edges, flat; `n` and `idx` the corner and index counts they were made on). The 3D
 * editor writes and reads them (plugins/model-editor/ui/seam-store.js, a test keeps the two copies equal); the chat's
 * `model_unwrap` tool reads them as extra seams and writes the seams it makes.
 */

/** The glTF extras name the seams are saved under. */
export const SEAMS_EXTRA = "kesherSeams";
/** Most seams one part may carry. */
export const MAX_SEAMS = 200000;

/** What is written in the file. */
export interface PackedSeams { v: 1; n: number; idx: number; e: number[] }

const name = (a: number, b: number): string => (a < b ? `${a}|${b}` : `${b}|${a}`);

/**
 * The seams in the form written in the file.
 *
 * @param keys - Edge names such as "3|7" (smaller corner first).
 * @param n - The part's corner count.
 * @param idx - Its index count (0 without an index).
 * @returns The packed seams, or nothing when there are none.
 */
export function packSeams(keys: Iterable<string>, n: number, idx: number): PackedSeams | undefined {
  const pairs: Array<[number, number]> = [];
  for (const k of keys) {
    const m = /^(\d+)\|(\d+)$/.exec(k);
    const a = m ? Math.min(Number(m[1]), Number(m[2])) : -1, b = m ? Math.max(Number(m[1]), Number(m[2])) : -1;
    if (m && b < n && a !== b) pairs.push([a, b]);
  }
  if (!pairs.length) return undefined;
  pairs.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  return { v: 1, n, idx, e: pairs.slice(0, MAX_SEAMS).flat() };
}

/**
 * The seams a file holds, checked: whole numbers inside the part's corners, at most `MAX_SEAMS`, and only when the saved
 * counts equal the part's now.
 *
 * @param raw - The extras value (anything).
 * @param n - The part's corner count.
 * @param idx - Its index count.
 * @returns Edge names; empty when they are not for this geometry or not valid.
 */
export function unpackSeams(raw: unknown, n: number, idx: number): string[] {
  const r = raw as Partial<PackedSeams> | null;
  if (!r || typeof r !== "object" || r.v !== 1 || r.n !== n || r.idx !== idx || !Array.isArray(r.e) || r.e.length % 2 || r.e.length > MAX_SEAMS * 2) return [];
  const out = new Set<string>();
  for (let i = 0; i < r.e.length; i += 2) {
    const a = r.e[i], b = r.e[i + 1];
    if (Number.isInteger(a) && Number.isInteger(b) && a! >= 0 && b! >= 0 && a! < n && b! < n && a !== b) out.add(name(a!, b!));
  }
  return [...out];
}

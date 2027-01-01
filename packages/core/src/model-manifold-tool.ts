/**
 * Non-manifold finder and simple repair for an indexed triangle mesh (library only, nothing wired).
 *
 * `findManifoldIssues` reports boundary edges (used by one face), edges used by three or more faces,
 * bow-tie vertices (the faces around a vertex fall into two or more separate rings), degenerate and
 * duplicate faces, and neighbours whose winding disagrees. `repairManifold` returns a new mesh plus
 * counts: it can drop degenerate and duplicate faces, flip faces so neighbours agree, and fill small
 * holes (boundary loops up to `maxHoleEdges` edges) with a fan.
 *
 * Overlap with `model-clean-tool.ts`: that tool works on GLB files through the editor's clean-up module
 * and also drops flat triangles and fills holes; this module is pure, works on plain arrays, and adds
 * the edge, bow-tie and winding checks it does not have.
 */

/** An indexed triangle mesh: three numbers (x, y, z) per vertex, three vertex indices per face. */
export interface IndexedMesh {
  /** Vertex positions, three numbers (x, y, z) per vertex. */
  positions: number[];
  /** Triangle indices, three vertex indices per face. */
  indices: number[];
}

/** One thing wrong with a mesh, as found by `findManifoldIssues`. */
export type ManifoldIssue =
  | { kind: "boundary-edge"; a: number; b: number; face: number }
  | { kind: "multi-edge"; a: number; b: number; faces: number[] }
  | { kind: "bow-tie-vertex"; vertex: number; components: number }
  | { kind: "degenerate-face"; face: number }
  | { kind: "duplicate-face"; face: number; firstFace: number }
  | { kind: "inconsistent-winding"; a: number; b: number; faces: [number, number] };

/** What `repairManifold` may do; every step defaults to on. */
export interface RepairOptions {
  /** Drop faces with no area (a repeated corner or three corners on one line). */
  removeDegenerate?: boolean;
  /** Drop faces that repeat an earlier face (same three corners, any order). */
  removeDuplicates?: boolean;
  /** Flip faces so neighbours walk their shared edge in opposite directions. */
  fixWinding?: boolean;
  /** Close boundary loops of at most `maxHoleEdges` edges with a fan. */
  fillHoles?: boolean;
  /** Longest boundary loop to close, in edges (default 64). */
  maxHoleEdges?: number;
}

/** How much `repairManifold` changed. */
export interface RepairCounts {
  /** Faces dropped for having no area. */
  removedDegenerate: number;
  /** Faces dropped for repeating an earlier face. */
  removedDuplicates: number;
  /** Faces turned over so neighbours agree. */
  flipped: number;
  /** Boundary loops closed with a fan. */
  filled: number;
  /** Triangles added by the fans. */
  added: number;
  /** Boundary loops left open (too long, or tangled). */
  left: number;
}

/** What `repairManifold` returns: the new mesh and what changed. */
export interface RepairResult {
  /** The repaired mesh; the input is never changed. */
  mesh: IndexedMesh;
  /** How much changed. */
  counts: RepairCounts;
}

/** One undirected edge and the faces that use it. */
interface EdgeInfo {
  /** The smaller vertex index. */
  a: number;
  /** The larger vertex index. */
  b: number;
  /** Faces using the edge, in mesh order. */
  faces: number[];
  /** Per face: true when the face walks the edge from `a` to `b`. */
  directions: boolean[];
}

/** The three vertex indices of face `f`. */
function faceAt(indices: number[], f: number): [number, number, number] {
  return [indices[f * 3]!, indices[f * 3 + 1]!, indices[f * 3 + 2]!];
}

/** A key for an undirected edge, smaller vertex first. */
function edgeKey(a: number, b: number): string {
  return a < b ? `${a},${b}` : `${b},${a}`;
}

/** A key for a face, its corners sorted so any winding of the same face matches. */
function faceKey(face: readonly [number, number, number]): string {
  return [...face].sort((x, y) => x - y).join(",");
}

/** True when a face has no area: a repeated corner, or three corners on one line. */
function isDegenerate(positions: number[], a: number, b: number, c: number): boolean {
  if (a === b || b === c || a === c) return true;
  const ax = positions[a * 3]!, ay = positions[a * 3 + 1]!, az = positions[a * 3 + 2]!;
  const bx = positions[b * 3]! - ax, by = positions[b * 3 + 1]! - ay, bz = positions[b * 3 + 2]! - az;
  const cx = positions[c * 3]! - ax, cy = positions[c * 3 + 1]! - ay, cz = positions[c * 3 + 2]! - az;
  const nx = by * cz - bz * cy, ny = bz * cx - bx * cz, nz = bx * cy - by * cx;
  return nx === 0 && ny === 0 && nz === 0;
}

/** Every undirected edge and the faces that use it. */
function buildEdgeMap(indices: number[]): Map<string, EdgeInfo> {
  const edges = new Map<string, EdgeInfo>();
  for (let f = 0; f < Math.floor(indices.length / 3); f++) {
    const [a, b, c] = faceAt(indices, f);
    for (const [x, y] of [[a, b], [b, c], [c, a]] as const) {
      const key = edgeKey(x, y);
      let e = edges.get(key);
      if (!e) {
        e = { a: Math.min(x, y), b: Math.max(x, y), faces: [], directions: [] };
        edges.set(key, e);
      }
      e.faces.push(f);
      e.directions.push(x === e.a);
    }
  }
  return edges;
}

/**
 * How many separate rings of faces meet at a vertex: one for a normal vertex, more for a bow-tie.
 * The link of the vertex is the graph whose corners are the other vertices of its faces and whose
 * edges join the two corners of each face; a bow-tie has two or more connected parts.
 */
function linkComponents(indices: number[], vertex: number): number {
  const neighbours = new Set<number>();
  const link = new Map<number, Set<number>>();
  for (let f = 0; f < Math.floor(indices.length / 3); f++) {
    const face = faceAt(indices, f);
    if (!face.includes(vertex)) continue;
    const others = face.filter((v) => v !== vertex);
    if (others.length !== 2) continue;
    const [x, y] = others as [number, number];
    neighbours.add(x);
    neighbours.add(y);
    for (const [u, v] of [[x, y], [y, x]] as const) {
      let set = link.get(u);
      if (!set) {
        set = new Set();
        link.set(u, set);
      }
      set.add(v);
    }
  }
  let components = 0;
  const seen = new Set<number>();
  for (const start of neighbours) {
    if (seen.has(start)) continue;
    components++;
    const stack = [start];
    seen.add(start);
    while (stack.length) {
      const v = stack.pop()!;
      for (const next of link.get(v) ?? []) {
        if (!seen.has(next)) {
          seen.add(next);
          stack.push(next);
        }
      }
    }
  }
  return components;
}

/**
 * Finds what is not manifold in a mesh: boundary edges, edges used by three or more faces, bow-tie
 * vertices, degenerate and duplicate faces, and neighbours whose winding disagrees.
 *
 * @param mesh - The mesh to inspect; indices must be in range.
 * @returns The issues, in a fixed order: faces first, then edges, then vertices.
 */
export function findManifoldIssues(mesh: IndexedMesh): ManifoldIssue[] {
  const issues: ManifoldIssue[] = [];
  const faceCount = Math.floor(mesh.indices.length / 3);
  const seen = new Map<string, number>();
  for (let f = 0; f < faceCount; f++) {
    const face = faceAt(mesh.indices, f);
    if (isDegenerate(mesh.positions, face[0], face[1], face[2])) issues.push({ kind: "degenerate-face", face: f });
    const first = seen.get(faceKey(face));
    if (first !== undefined) issues.push({ kind: "duplicate-face", face: f, firstFace: first });
    else seen.set(faceKey(face), f);
  }
  for (const e of buildEdgeMap(mesh.indices).values()) {
    if (e.faces.length === 1) issues.push({ kind: "boundary-edge", a: e.a, b: e.b, face: e.faces[0]! });
    else if (e.faces.length > 2) issues.push({ kind: "multi-edge", a: e.a, b: e.b, faces: [...e.faces] });
    else if (e.directions[0] === e.directions[1]) issues.push({ kind: "inconsistent-winding", a: e.a, b: e.b, faces: [e.faces[0]!, e.faces[1]!] });
  }
  const used = new Set<number>();
  for (const v of mesh.indices) used.add(v);
  for (const vertex of used) {
    const components = linkComponents(mesh.indices, vertex);
    if (components > 1) issues.push({ kind: "bow-tie-vertex", vertex, components });
  }
  return issues;
}

/**
 * Flips faces so neighbours walk their shared edge in opposite directions. Faces joined only by
 * edges used once or three-plus times keep their winding; the first face of each connected group
 * keeps its own.
 *
 * @param indices - The mesh's indices.
 * @param counts - The repair counts, updated with how many faces flipped.
 * @returns The indices with flipped faces turned over.
 */
function fixWinding(indices: number[], counts: RepairCounts): number[] {
  const faceCount = Math.floor(indices.length / 3);
  const neighbours = new Map<number, Array<{ face: number; sameDirection: boolean }>>();
  for (const e of buildEdgeMap(indices).values()) {
    if (e.faces.length !== 2) continue;
    const [f1, f2] = e.faces as [number, number];
    const same = e.directions[0] === e.directions[1];
    neighbours.set(f1, [...(neighbours.get(f1) ?? []), { face: f2, sameDirection: same }]);
    neighbours.set(f2, [...(neighbours.get(f2) ?? []), { face: f1, sameDirection: same }]);
  }
  const flip = new Array<boolean>(faceCount).fill(false);
  const seen = new Array<boolean>(faceCount).fill(false);
  for (let seed = 0; seed < faceCount; seed++) {
    if (seen[seed]) continue;
    seen[seed] = true;
    const stack = [seed];
    while (stack.length) {
      const f = stack.pop()!;
      for (const n of neighbours.get(f) ?? []) {
        if (seen[n.face]) continue;
        seen[n.face] = true;
        flip[n.face] = flip[f] !== n.sameDirection;
        stack.push(n.face);
      }
    }
  }
  const out: number[] = [];
  for (let f = 0; f < faceCount; f++) {
    const [a, b, c] = faceAt(indices, f);
    if (flip[f]) {
      counts.flipped++;
      out.push(a, c, b);
    } else out.push(a, b, c);
  }
  return out;
}

/**
 * Closes boundary loops of at most `maxEdges` edges with a fan from the loop's first corner.
 * A loop that branches, repeats a corner or is too long is left open and counted.
 *
 * @param indices - The mesh's indices.
 * @param maxEdges - Longest boundary loop to close, in edges.
 * @param counts - The repair counts, updated with loops filled, triangles added and loops left.
 * @returns The indices with the fans added.
 */
function fillHoles(indices: number[], maxEdges: number, counts: RepairCounts): number[] {
  const edges = buildEdgeMap(indices);
  const boundary = new Map<number, Array<{ to: number; key: string }>>();
  for (const e of edges.values()) {
    if (e.faces.length !== 1) continue;
    const face = faceAt(indices, e.faces[0]!);
    for (const [x, y] of [[face[0], face[1]], [face[1], face[2]], [face[2], face[0]]] as const) {
      if (edgeKey(x, y) === edgeKey(e.a, e.b)) {
        const list = boundary.get(x) ?? [];
        list.push({ to: y, key: edgeKey(x, y) });
        boundary.set(x, list);
      }
    }
  }
  const used = new Set<string>();
  const out = [...indices];
  for (const [from, list] of boundary) {
    for (const first of list) {
      if (used.has(first.key)) continue;
      const loop: number[] = [from, first.to];
      used.add(first.key);
      let cur = first;
      let closed = false;
      while (true) {
        const next = (boundary.get(cur.to) ?? []).find((e) => !used.has(e.key));
        if (!next) break;
        used.add(next.key);
        if (next.to === from) {
          closed = true;
          break;
        }
        if (loop.includes(next.to)) break;
        loop.push(next.to);
        cur = next;
      }
      if (!closed || loop.length < 3 || loop.length > maxEdges) {
        counts.left++;
        continue;
      }
      counts.filled++;
      counts.added += loop.length - 2;
      for (let i = 1; i < loop.length - 1; i++) out.push(loop[0]!, loop[i + 1]!, loop[i]!);
    }
  }
  return out;
}

/**
 * Repairs a mesh and returns a new one plus counts. Steps run in order: drop degenerate faces, drop
 * duplicate faces, fix winding, fill holes. The input is never changed.
 *
 * @param mesh - The mesh to repair; indices must be in range.
 * @param options - Which steps to run (all on by default) and the longest hole to close.
 * @returns The new mesh and how much changed.
 */
export function repairManifold(mesh: IndexedMesh, options: RepairOptions = {}): RepairResult {
  const counts: RepairCounts = { removedDegenerate: 0, removedDuplicates: 0, flipped: 0, filled: 0, added: 0, left: 0 };
  let indices = mesh.indices.slice();
  if (options.removeDegenerate ?? true) {
    const kept: number[] = [];
    for (let f = 0; f < Math.floor(indices.length / 3); f++) {
      const [a, b, c] = faceAt(indices, f);
      if (isDegenerate(mesh.positions, a, b, c)) counts.removedDegenerate++;
      else kept.push(a, b, c);
    }
    indices = kept;
  }
  if (options.removeDuplicates ?? true) {
    const seen = new Set<string>();
    const kept: number[] = [];
    for (let f = 0; f < Math.floor(indices.length / 3); f++) {
      const face = faceAt(indices, f);
      if (seen.has(faceKey(face))) counts.removedDuplicates++;
      else {
        seen.add(faceKey(face));
        kept.push(face[0], face[1], face[2]);
      }
    }
    indices = kept;
  }
  if (options.fixWinding ?? true) indices = fixWinding(indices, counts);
  if (options.fillHoles ?? true) indices = fillHoles(indices, Math.max(0, Math.floor(options.maxHoleEdges ?? 64)), counts);
  return { mesh: { positions: mesh.positions.slice(), indices }, counts };
}

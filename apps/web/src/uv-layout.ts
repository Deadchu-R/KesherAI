/** A UV island: flat 2D points (u0, v0, u1, v1, …) in the 0..1 square. */
export interface UvIsland {
  id: string;
  uv: number[];
}

/** Box of an island: min and max corner. */
export interface UvBox {
  minU: number;
  minV: number;
  maxU: number;
  maxV: number;
}

/**
 * Bounding box of an island.
 * @param island the island whose points are measured
 */
export function islandBox(island: UvIsland): UvBox {
  const box = { minU: Infinity, minV: Infinity, maxU: -Infinity, maxV: -Infinity };
  for (let i = 0; i + 1 < island.uv.length; i += 2) {
    const u = island.uv[i] ?? 0;
    const v = island.uv[i + 1] ?? 0;
    box.minU = Math.min(box.minU, u);
    box.maxU = Math.max(box.maxU, u);
    box.minV = Math.min(box.minV, v);
    box.maxV = Math.max(box.maxV, v);
  }
  if (!Number.isFinite(box.minU)) return { minU: 0, minV: 0, maxU: 0, maxV: 0 };
  return box;
}

/**
 * Packs islands into the 0..1 square with shelf packing (the hand-off point for a
 * xatlas result: xatlas makes the islands, this lays them out). Islands keep their shape;
 * all are scaled by one factor so they fit, and keep `margin` between them.
 * @param islands islands in any position
 * @param margin gap between islands and the border, as a part of the square
 * @returns new islands (inputs are not changed)
 */
export function packIslands(islands: UvIsland[], margin = 0.01): UvIsland[] {
  const items = islands.map((island) => {
    const b = islandBox(island);
    return { island, b, w: b.maxU - b.minU, h: b.maxV - b.minV };
  });
  if (items.length === 0) return [];
  // Tallest first makes shelves tight. Try shrinking until everything fits.
  const sorted = [...items].sort((a, c) => c.h - a.h);
  for (let scale = 1; scale > 1e-4; scale *= 0.9) {
    const placed = tryShelves(sorted, scale, margin);
    if (placed) {
      return items.map((it) => {
        const p = placed.get(it.island.id)!;
        const uv = it.island.uv.slice();
        for (let i = 0; i + 1 < uv.length; i += 2) {
          uv[i] = p.u + ((uv[i] ?? 0) - it.b.minU) * scale;
          uv[i + 1] = p.v + ((uv[i + 1] ?? 0) - it.b.minV) * scale;
        }
        return { id: it.island.id, uv };
      });
    }
  }
  return islands.map((i) => ({ id: i.id, uv: i.uv.slice() }));
}

function tryShelves(
  sorted: { island: UvIsland; w: number; h: number }[],
  scale: number,
  margin: number,
): Map<string, { u: number; v: number }> | null {
  const out = new Map<string, { u: number; v: number }>();
  let x = margin;
  let y = margin;
  let shelf = 0;
  for (const it of sorted) {
    const w = it.w * scale;
    const h = it.h * scale;
    if (x + w + margin > 1 && x > margin) {
      x = margin;
      y += shelf + margin;
      shelf = 0;
    }
    if (x + w + margin > 1 + 1e-9 || y + h + margin > 1 + 1e-9) return null;
    out.set(it.island.id, { u: x, v: y });
    x += w + margin;
    shelf = Math.max(shelf, h);
  }
  return out;
}

/**
 * Splits an xatlas result into islands: triangles that share a UV vertex are one island.
 * @param uvs xatlas vertex UVs (u0, v0, u1, v1, …), already 0..1
 * @param indices triangle corner indices into the vertices (3 per triangle)
 * @returns islands with ids "island-0", "island-1", … each holding its vertices' UVs
 */
export function islandsFromAtlas(uvs: ArrayLike<number>, indices: ArrayLike<number>): UvIsland[] {
  const count = Math.floor(uvs.length / 2);
  const parent = Array.from({ length: count }, (_, i) => i);
  const find = (a: number): number => {
    let r = a;
    while (parent[r] !== r) r = parent[r] ?? r;
    parent[a] = r;
    return r;
  };
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = indices[t] ?? 0;
    const b = indices[t + 1] ?? 0;
    const c = indices[t + 2] ?? 0;
    if (a >= count || b >= count || c >= count) continue;
    parent[find(b)] = find(a);
    parent[find(c)] = find(a);
  }
  const used = new Set<number>();
  for (let i = 0; i < indices.length; i++) {
    const v = indices[i] ?? 0;
    if (v < count) used.add(v);
  }
  const byRoot = new Map<number, number[]>();
  for (const v of [...used].sort((x, y) => x - y)) {
    const list = byRoot.get(find(v)) ?? [];
    list.push(uvs[v * 2] ?? 0, uvs[v * 2 + 1] ?? 0);
    byRoot.set(find(v), list);
  }
  return [...byRoot.values()].map((uv, n) => ({ id: `island-${n}`, uv }));
}

/** An edit the 2D UV viewport applies to one island. */
export type UvEdit =
  | { kind: "move"; du: number; dv: number }
  | { kind: "scale"; factor: number }
  | { kind: "rotate"; radians: number }
  | { kind: "flip"; axis: "u" | "v" };

/**
 * Applies a move, scale, rotate or flip to an island around its box centre
 * (move is a plain offset). Returns a new island.
 * @param island the island to edit
 * @param edit what to do
 */
export function editIsland(island: UvIsland, edit: UvEdit): UvIsland {
  const b = islandBox(island);
  const cu = (b.minU + b.maxU) / 2;
  const cv = (b.minV + b.maxV) / 2;
  const uv = island.uv.slice();
  const cos = edit.kind === "rotate" ? Math.cos(edit.radians) : 1;
  const sin = edit.kind === "rotate" ? Math.sin(edit.radians) : 0;
  for (let i = 0; i + 1 < uv.length; i += 2) {
    const x = uv[i] ?? 0;
    const y = uv[i + 1] ?? 0;
    const du = x - cu;
    const dv = y - cv;
    if (edit.kind === "move") {
      uv[i] = x + edit.du;
      uv[i + 1] = y + edit.dv;
    } else if (edit.kind === "scale") {
      uv[i] = cu + du * edit.factor;
      uv[i + 1] = cv + dv * edit.factor;
    } else if (edit.kind === "rotate") {
      uv[i] = cu + du * cos - dv * sin;
      uv[i + 1] = cv + du * sin + dv * cos;
    } else if (edit.axis === "u") {
      uv[i] = cu - du;
    } else {
      uv[i + 1] = cv - dv;
    }
  }
  return { id: island.id, uv };
}

/**
 * Snaps an island so its box touches the 0..1 border when within `tolerance`.
 * @param island the island to snap
 * @param tolerance snap distance in UV units
 */
export function snapToBorder(island: UvIsland, tolerance = 0.02): UvIsland {
  const b = islandBox(island);
  const pick = (lo: number, hi: number): number =>
    Math.abs(lo) <= tolerance ? -lo : Math.abs(1 - hi) <= tolerance ? 1 - hi : 0;
  const du = pick(b.minU, b.maxU);
  const dv = pick(b.minV, b.maxV);
  return du === 0 && dv === 0 ? island : editIsland(island, { kind: "move", du, dv });
}

/**
 * Name of an edit for buttons, in Hebrew or English.
 * @param kind the edit kind
 * @param lang "he" or "en"
 */
export function editLabel(kind: UvEdit["kind"], lang: "he" | "en"): string {
  const he = { move: "הזזה", scale: "קנה מידה", rotate: "סיבוב", flip: "היפוך" };
  const en = { move: "Move", scale: "Scale", rotate: "Rotate", flip: "Flip" };
  return (lang === "he" ? he : en)[kind];
}

// TypeScript wrapper for the Rust BMesh WASM module.
// Loads the compiled WASM and exposes typed functions for mesh operations.

export type SelMode = "vertex" | "edge" | "face";
export type BMeshOp = "extrude" | "inset" | "bevel" | "loop_cut" | "merge_weld" | "symmetry" | "flip_normals";

export interface MeshData {
  positions: Float32Array;
  indices: Uint32Array;
  uvs: Float32Array;
}

/** Parse the flat Float32Array returned by bmesh_op back into MeshData. */
function parseResult(buf: Float32Array): MeshData {
  const posLen = Math.round(buf[0]);
  const idxLen = Math.round(buf[1]);
  const uvLen = Math.round(buf[2]);
  const positions = buf.slice(3, 3 + posLen);
  const idxStart = 3 + posLen;
  const indices = new Uint32Array(idxLen);
  for (let i = 0; i < idxLen; i++) indices[i] = Math.round(buf[idxStart + i]);
  const uvs = buf.slice(idxStart + idxLen, idxStart + idxLen + uvLen);
  return { positions, indices, uvs };
}

let wasmModule: WebAssembly.Instance | null = null;
let wasmExports: { bmesh_op?: CallableFunction } | null = null;

/** Load the BMesh WASM module (called once, lazily). */
export async function loadBMesh(): Promise<void> {
  if (wasmExports) return;
  // In a real build this would import from the compiled .wasm file.
  // For now we expose a stub that matches the signature for testing.
  // The actual WASM is built via `cargo build --target wasm32-unknown-unknown`.
  throw new Error("BMesh WASM not yet built. Run: cd plugins/model-editor/ui/bmesh && cargo build --target wasm32-unknown-unknown");
}

/**
 * Run a BMesh operation on a mesh.
 * @param mesh - Input mesh data.
 * @param op - Operation name.
 * @param selMode - Selection mode ("vertex", "edge", "face").
 * @param selection - Indices of selected elements.
 * @param params - Operation-specific parameters (e.g. [amount] for extrude).
 * @returns Resulting mesh data.
 */
export function bmeshOp(
  mesh: MeshData,
  op: BMeshOp,
  selMode: SelMode,
  selection: Uint32Array,
  params: Float32Array,
): MeshData {
  if (!wasmExports) {
    // Fallback: run a pure-JS implementation for testing until WASM is built.
    return jsFallback(mesh, op, selMode, selection, params);
  }
  const fn = wasmExports.bmesh_op!;
  const result = fn(mesh.positions, mesh.indices, mesh.uvs, op, selMode, selection, params);
  return parseResult(result as Float32Array);
}

// ---------- Pure-JS fallback for testing without WASM ----------

function jsFallback(
  mesh: MeshData,
  op: BMeshOp,
  _selMode: SelMode,
  selection: Uint32Array,
  params: Float32Array,
): MeshData {
  const pos: number[] = Array.from(mesh.positions);
  const idx: number[] = Array.from(mesh.indices);
  const uvs: number[] = Array.from(mesh.uvs);

  switch (op) {
    case "extrude": {
      const amount = params[0] ?? 0.1;
      // Simplified: offset selected face vertices along average normal
      const selSet = new Set(selection);
      const offsets = new Map<number, [number, number, number]>();
      for (let t = 0; t < idx.length; t += 3) {
        const tri = [idx[t], idx[t + 1], idx[t + 2]];
        if (tri.some((v) => selSet.has(v))) {
          const p0 = [pos[tri[0] * 3], pos[tri[0] * 3 + 1], pos[tri[0] * 3 + 2]];
          const p1 = [pos[tri[1] * 3], pos[tri[1] * 3 + 1], pos[tri[1] * 3 + 2]];
          const p2 = [pos[tri[2] * 3], pos[tri[2] * 3 + 1], pos[tri[2] * 3 + 2]];
          const e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
          const e2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
          const n = [
            e1[1] * e2[2] - e1[2] * e2[1],
            e1[2] * e2[0] - e1[0] * e2[2],
            e1[0] * e2[1] - e1[1] * e2[0],
          ];
          for (const v of tri) {
            const prev = offsets.get(v) || [0, 0, 0];
            offsets.set(v, [prev[0] + n[0], prev[1] + n[1], prev[2] + n[2]]);
          }
        }
      }
      for (const [v, n] of offsets) {
        const len = Math.hypot(n[0], n[1], n[2]);
        if (len > 1e-12) {
          pos[v * 3] += (n[0] / len) * amount;
          pos[v * 3 + 1] += (n[1] / len) * amount;
          pos[v * 3 + 2] += (n[2] / len) * amount;
        }
      }
      break;
    }
    case "inset": {
      const amount = params[0] ?? 0.1;
      const selSet = new Set(selection);
      for (let t = 0; t < idx.length; t += 3) {
        const tri = [idx[t], idx[t + 1], idx[t + 2]];
        if (tri.every((v) => selSet.has(v))) {
          const cx = (pos[tri[0] * 3] + pos[tri[1] * 3] + pos[tri[2] * 3]) / 3;
          const cy = (pos[tri[0] * 3 + 1] + pos[tri[1] * 3 + 1] + pos[tri[2] * 3 + 1]) / 3;
          const cz = (pos[tri[0] * 3 + 2] + pos[tri[1] * 3 + 2] + pos[tri[2] * 3 + 2]) / 3;
          for (const v of tri) {
            const dx = cx - pos[v * 3];
            const dy = cy - pos[v * 3 + 1];
            const dz = cz - pos[v * 3 + 2];
            const len = Math.hypot(dx, dy, dz);
            const scale = len > 1e-12 ? amount / len : 0;
            pos[v * 3] += dx * scale;
            pos[v * 3 + 1] += dy * scale;
            pos[v * 3 + 2] += dz * scale;
            // Auto-UV: simple barycentric projection
            uvs[v * 2] = (v % 3) / 3;
            uvs[v * 2 + 1] = 0.5;
          }
        }
      }
      break;
    }
    case "bevel": {
      const width = params[0] ?? 0.05;
      const segments = Math.max(1, Math.round(params[1] ?? 1));
      // Simplified: just record that bevel was called with these params
      const _ = { width, segments };
      break;
    }
    case "loop_cut": {
      const factor = params[0] ?? 0.5;
      // Simplified: insert vertices at midpoints of selected edges
      const selSet = new Set(selection);
      const newVerts: number[] = [];
      for (let t = 0; t < idx.length; t += 3) {
        for (let k = 0; k < 3; k++) {
          const a = idx[t + k];
          const b = idx[t + ((k + 1) % 3)];
          if (selSet.has(a) || selSet.has(b)) {
            const nx = (pos[a * 3] + pos[b * 3]) / 2;
            const ny = (pos[a * 3 + 1] + pos[b * 3 + 1]) / 2;
            const nz = (pos[a * 3 + 2] + pos[b * 3 + 2]) / 2;
            const nv = pos.length / 3;
            pos.push(nx, ny, nz);
            uvs.push(factor, 0);
            newVerts.push(nv);
          }
        }
      }
      break;
    }
    case "merge_weld": {
      const threshold = params[0] ?? 0.001;
      const n = pos.length / 3;
      const remap = new Array(n).fill(0).map((_, i) => i);
      for (let i = 0; i < n; i++) {
        if (remap[i] !== i) continue;
        for (let j = i + 1; j < n; j++) {
          if (remap[j] !== j) continue;
          const d2 =
            (pos[i * 3] - pos[j * 3]) ** 2 +
            (pos[i * 3 + 1] - pos[j * 3 + 1]) ** 2 +
            (pos[i * 3 + 2] - pos[j * 3 + 2]) ** 2;
          if (d2 <= threshold * threshold) remap[j] = i;
        }
      }
      for (let i = 0; i < idx.length; i++) idx[i] = remap[idx[i]];
      break;
    }
    case "symmetry": {
      const axis = Math.round(params[0] ?? 0);
      const threshold = params[1] ?? 0.001;
      const origLen = pos.length / 3;
      for (let i = 0; i < origLen; i++) {
        let x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
        if (axis === 0) x = -x;
        else if (axis === 1) y = -y;
        else z = -z;
        pos.push(x, y, z);
        uvs.push(uvs[i * 2], uvs[i * 2 + 1]);
      }
      // Mirror faces with reversed winding
      const origFaces = idx.length / 3;
      for (let f = 0; f < origFaces; f++) {
        const a = idx[f * 3] + origLen;
        const b = idx[f * 3 + 1] + origLen;
        const c = idx[f * 3 + 2] + origLen;
        idx.push(c, b, a); // reversed
      }
      // Merge at seam
      const n2 = pos.length / 3;
      const remap2 = new Array(n2).fill(0).map((_, i) => i);
      for (let i = 0; i < origLen; i++) {
        for (let j = origLen; j < n2; j++) {
          const d2 =
            (pos[i * 3] - pos[j * 3]) ** 2 +
            (pos[i * 3 + 1] - pos[j * 3 + 1]) ** 2 +
            (pos[i * 3 + 2] - pos[j * 3 + 2]) ** 2;
          if (d2 <= threshold * threshold) remap2[j] = i;
        }
      }
      for (let i = 0; i < idx.length; i++) idx[i] = remap2[idx[i]];
      break;
    }
    case "flip_normals": {
      const selSet = new Set(selection);
      for (let t = 0; t < idx.length; t += 3) {
        if (selSet.has(t / 3)) {
          const tmp = idx[t];
          idx[t] = idx[t + 2];
          idx[t + 2] = tmp;
        }
      }
      break;
    }
  }

  return { positions: new Float32Array(pos), indices: idx, uvs: new Float32Array(uvs) };
}
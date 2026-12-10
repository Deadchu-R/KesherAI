// Web Worker for manifold-3d CSG operations (Apache-2.0). Runs boolean union/subtract/intersect
// off the main thread so the UI stays responsive. The WASM binary is passed in on init because
// workers cannot import base64 modules the same way pages do.
/* eslint-disable no-restricted-globals */

let wasm = null;

/**
 * Loads manifold-3d inside the worker from a pre-decoded WASM binary.
 * @param {ArrayBuffer|Uint8Array} wasmBinary The decoded manifold.wasm bytes.
 */
async function init(wasmBinary) {
  if (wasm) return;
  // The vendored bundle is an ES module that exports the emscripten factory as default.
  // Workers can import it when the page serves it from the same origin.
  const [{ default: initModule }] = await Promise.all([import("./vendor/manifold/manifold.js")]);
  const bin = wasmBinary instanceof Uint8Array ? wasmBinary : new Uint8Array(wasmBinary);
  wasm = await initModule({ wasmBinary: bin });
  wasm.setup();
}

/**
 * Welds vertices that sit at the same place (three.js meshes often repeat a corner per face normal).
 * Mirrors weldMesh in boolean-op.js so the worker produces identical input.
 */
function weldMesh(positions, index) {
  const count = Math.floor(positions.length / 3);
  const ids = new Map();
  const verts = [];
  const remap = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new Error("A corner is not a number");
    }
    const key = `${Math.round(x * 1e5)},${Math.round(y * 1e5)},${Math.round(z * 1e5)}`;
    let id = ids.get(key);
    if (id === undefined) { id = verts.length / 3; ids.set(key, id); verts.push(x, y, z); }
    remap[i] = id;
  }
  const n = index ? index.length : count;
  const tris = [];
  for (let t = 0; t + 2 < n; t += 3) {
    const a = remap[index ? index[t] : t];
    const b = remap[index ? index[t + 1] : t + 1];
    const c = remap[index ? index[t + 2] : t + 2];
    if (a === undefined || b === undefined || c === undefined) throw new Error("A triangle points past the corners");
    if (a !== b && b !== c && a !== c) tris.push(a, b, c);
  }
  return { vertProperties: new Float32Array(verts), triVerts: new Uint32Array(tris) };
}

const MAX_TRIANGLES = 400000;

self.onmessage = async (e) => {
  const { id, type, op, a, b, wasmBinary } = e.data || {};
  try {
    if (type === "init") {
      await init(wasmBinary);
      self.postMessage({ id, ok: true });
      return;
    }
    if (!wasm) throw new Error("Worker not initialised");
    if (type !== "boolean") throw new Error(`Unknown message type: ${type}`);
    if (!["union", "subtract", "intersect"].includes(op)) throw new Error(`Unknown op: ${op}`);
    const made = [];
    const build = (m) => {
      const w = weldMesh(m.positions, m.index ?? null);
      if (w.triVerts.length / 3 > MAX_TRIANGLES) throw new Error("The part has too many triangles");
      if (!w.triVerts.length) throw new Error("The part has no triangles");
      const mesh = new wasm.Mesh({ numProp: 3, vertProperties: w.vertProperties, triVerts: w.triVerts });
      made.push(mesh);
      let man;
      try { man = new wasm.Manifold(mesh); } catch (err) { throw new Error(`open:${err?.message ?? err}`); }
      made.push(man);
      return man;
    };
    const x = build(a), y = build(b);
    const r = op === "union" ? wasm.Manifold.union(x, y)
      : op === "subtract" ? wasm.Manifold.difference(x, y)
      : wasm.Manifold.intersection(x, y);
    made.push(r);
    if (r.isEmpty()) throw new Error("empty:The result is empty");
    const out = r.getMesh();
    const stride = out.numProp;
    const positions = new Float32Array((out.vertProperties.length / stride) * 3);
    for (let i = 0, n = positions.length / 3; i < n; i++) {
      for (let k = 0; k < 3; k++) positions[i * 3 + k] = out.vertProperties[i * stride + k];
    }
    const index = Uint32Array.from(out.triVerts);
    self.postMessage({ id, ok: true, positions, index }, [positions.buffer, index.buffer]);
  } catch (err) {
    const msg = String(err?.message ?? err);
    self.postMessage({ id, ok: false, error: msg });
  }
};
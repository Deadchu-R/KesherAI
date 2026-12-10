// The 3D editor's boolean (union, subtract, intersect) of two closed meshes, as logic with no three.js and no DOM.
// The geometry comes from manifold-3d (Apache-2.0, WebAssembly, shipped in ./vendor/manifold: no network at runtime).
// It is loaded only when a boolean is first used, never at page start. The tests
// (packages/core/src/boolean-op.test.ts) run this same file against the library and against a fake.

/** The three operations, in the order of the menu. */
export const BOOLEAN_OPS = ["union", "subtract", "intersect"];
/** The most triangles one operand may have, so a phone does not freeze. */
export const MAX_TRIANGLES = 400000;

/** Thrown when the WASM cannot load or the operation fails; `code` is "load", "input", "open" or "empty". */
export class BooleanError extends Error {
  constructor(code, message) { super(message); this.name = "BooleanError"; this.code = code; }
}

let loading = null;
/**
 * The library, loaded on first use and then kept. `loader` is for tests; the page uses the default, which imports
 * the vendored library and its WASM bytes (a base64 module, because the page may not fetch files).
 * A failed load is not kept, so the next try loads again.
 * @param {() => Promise<any>} [loader] Resolves to the initialised library (with `setup()` already called).
 */
export function loadBoolean(loader = defaultLoader) {
  loading ??= Promise.resolve().then(loader).catch((e) => {
    loading = null;
    throw new BooleanError("load", String(e?.message ?? e));
  });
  return loading;
}
/** Forget the loaded library (tests). */
export function resetBoolean() { loading = null; workerPool = null; }

// ---------- Web Worker pool for non-destructive CSG off the main thread ----------
let workerPool = null;
const WORKER_URL = new URL("./boolean-worker.js", import.meta.url);

/**
 * Returns a ready worker, creating and initialising it once with the decoded WASM binary.
 * The same worker is reused across calls so the WASM stays loaded between booleans.
 */
async function getWorker() {
  if (typeof Worker === "undefined") throw new BooleanError("load", "Workers not supported");
  workerPool ??= (async () => {
    const w = new Worker(WORKER_URL, { type: "module" });
    let initId = 0;
    const [{ default: b64 }] = await Promise.all([import("./vendor/manifold/manifold-wasm.js")]);
    const bin = Uint8Array.from(globalThis.atob(b64), (c) => c.charCodeAt(0));
    await new Promise((resolve, reject) => {
      const id = ++initId;
      const onMsg = (e) => {
        if (e.data?.id !== id) return;
        w.removeEventListener("message", onMsg);
        w.removeEventListener("error", onErr);
        if (e.data.ok) resolve(); else reject(new BooleanError("load", e.data.error || "worker init failed"));
      };
      const onErr = (err) => {
        w.removeEventListener("message", onMsg);
        w.removeEventListener("error", onErr);
        reject(new BooleanError("load", String(err?.message ?? err)));
      };
      w.addEventListener("message", onMsg);
      w.addEventListener("error", onErr);
      w.postMessage({ id, type: "init", wasmBinary: bin }, [bin.buffer]);
    });
    return w;
  })();
  try { return await workerPool; } catch (e) { workerPool = null; throw e; }
}

let nextReqId = 0;
/**
 * Runs a boolean through the Web Worker so the UI thread stays responsive. Falls back to the
 * main-thread path when workers are unavailable or fail, so existing behaviour is preserved.
 * @param {"union"|"subtract"|"intersect"} op
 * @param {{ positions: ArrayLike<number>, index?: ArrayLike<number> | null }} a
 * @param {{ positions: ArrayLike<number>, index?: ArrayLike<number> | null }} b
 * @returns {Promise<{ positions: Float32Array, index: Uint32Array }>}
 */
export async function booleanMeshesAsync(op, a, b) {
  if (!BOOLEAN_OPS.includes(op)) throw new BooleanError("input", `Unknown operation: ${op}`);
  try {
    const worker = await getWorker();
    const id = ++nextReqId;
    const aPos = a.positions instanceof Float32Array ? a.positions : Float32Array.from(a.positions);
    const aIdx = a.index == null ? null : a.index instanceof Uint32Array ? a.index : Uint32Array.from(a.index);
    const bPos = b.positions instanceof Float32Array ? b.positions : Float32Array.from(b.positions);
    const bIdx = b.index == null ? null : b.index instanceof Uint32Array ? b.index : Uint32Array.from(b.index);
    const transfer = [aPos.buffer, bPos.buffer];
    if (aIdx) transfer.push(aIdx.buffer);
    if (bIdx) transfer.push(bIdx.buffer);
    return await new Promise((resolve, reject) => {
      const onMsg = (e) => {
        if (e.data?.id !== id) return;
        worker.removeEventListener("message", onMsg);
        worker.removeEventListener("error", onErr);
        if (e.data.ok) resolve({ positions: e.data.positions, index: e.data.index });
        else {
          const err = String(e.data.error || "");
          const code = err.startsWith("open:") ? "open" : err.startsWith("empty:") ? "empty" : "input";
          reject(new BooleanError(code, err.replace(/^(open|empty):/, "")));
        }
      };
      const onErr = (err) => {
        worker.removeEventListener("message", onMsg);
        worker.removeEventListener("error", onErr);
        reject(new BooleanError("load", String(err?.message ?? err)));
      };
      worker.addEventListener("message", onMsg);
      worker.addEventListener("error", onErr);
      worker.postMessage({ id, type: "boolean", op, a: { positions: aPos, index: aIdx }, b: { positions: bPos, index: bIdx } }, transfer);
    });
  } catch (e) {
    // Fall back to the synchronous main-thread path so the feature still works where workers cannot run.
    if (e instanceof BooleanError && e.code !== "load") throw e;
    const wasm = await loadBoolean();
    return booleanMeshes(wasm, op, a, b);
  }
}

async function defaultLoader() {
  const [{ default: init }, { default: b64 }] = await Promise.all([import("./vendor/manifold/manifold.js"), import("./vendor/manifold/manifold-wasm.js")]);
  const bin = Uint8Array.from(globalThis.atob(b64), (c) => c.charCodeAt(0));
  const wasm = await init({ wasmBinary: bin });
  wasm.setup();
  return wasm;
}

/**
 * Welds vertices that sit at the same place (three.js meshes often repeat a corner for each face's normal), which
 * a closed shape needs. Returns the shared corners and the triangles as indexes into them.
 * @param {ArrayLike<number>} positions x, y, z for each corner.
 * @param {ArrayLike<number> | null} [index] Triangles as corner indexes; null when every 3 corners are a triangle.
 * @returns {{ vertProperties: Float32Array, triVerts: Uint32Array }}
 */
export function weldMesh(positions, index = null) {
  const count = Math.floor(positions.length / 3);
  const ids = new Map();
  const verts = [];
  const remap = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) throw new BooleanError("input", "A corner is not a number");
    // Corners 1e-5 apart or less are one corner (rounded on a grid), the way modelling tools weld.
    const key = `${Math.round(x * 1e5)},${Math.round(y * 1e5)},${Math.round(z * 1e5)}`;
    let id = ids.get(key);
    if (id === undefined) { id = verts.length / 3; ids.set(key, id); verts.push(x, y, z); }
    remap[i] = id;
  }
  const n = index ? index.length : count;
  const tris = [];
  for (let t = 0; t + 2 < n; t += 3) {
    const a = remap[index ? index[t] : t], b = remap[index ? index[t + 1] : t + 1], c = remap[index ? index[t + 2] : t + 2];
    if (a === undefined || b === undefined || c === undefined) throw new BooleanError("input", "A triangle points past the corners");
    if (a !== b && b !== c && a !== c) tris.push(a, b, c); // a triangle squeezed to a line is dropped
  }
  return { vertProperties: new Float32Array(verts), triVerts: new Uint32Array(tris) };
}

/**
 * Runs one operation on two meshes given in the same space.
 * @param {any} wasm The library from `loadBoolean`.
 * @param {"union"|"subtract"|"intersect"} op `subtract` removes b from a.
 * @param {{ positions: ArrayLike<number>, index?: ArrayLike<number> | null }} a
 * @param {{ positions: ArrayLike<number>, index?: ArrayLike<number> | null }} b
 * @returns {{ positions: Float32Array, index: Uint32Array }} The result's welded corners and triangles.
 */
export function booleanMeshes(wasm, op, a, b) {
  if (!BOOLEAN_OPS.includes(op)) throw new BooleanError("input", `Unknown operation: ${op}`);
  const made = [];
  const build = (m) => {
    const w = weldMesh(m.positions, m.index ?? null);
    if (w.triVerts.length / 3 > MAX_TRIANGLES) throw new BooleanError("input", "The part has too many triangles");
    if (!w.triVerts.length) throw new BooleanError("input", "The part has no triangles");
    const mesh = new wasm.Mesh({ numProp: 3, vertProperties: w.vertProperties, triVerts: w.triVerts });
    made.push(mesh);
    let man;
    try { man = new wasm.Manifold(mesh); } catch (e) { throw new BooleanError("open", String(e?.message ?? e)); }
    made.push(man);
    return man;
  };
  try {
    const x = build(a), y = build(b);
    const r = op === "union" ? wasm.Manifold.union(x, y) : op === "subtract" ? wasm.Manifold.difference(x, y) : wasm.Manifold.intersection(x, y);
    made.push(r);
    if (r.isEmpty()) throw new BooleanError("empty", "The result is empty");
    const out = r.getMesh();
    const stride = out.numProp;
    const positions = new Float32Array((out.vertProperties.length / stride) * 3);
    for (let i = 0, n = positions.length / 3; i < n; i++) for (let k = 0; k < 3; k++) positions[i * 3 + k] = out.vertProperties[i * stride + k];
    return { positions, index: Uint32Array.from(out.triVerts) };
  } finally {
    for (const o of made) { try { o.delete?.(); } catch { /* already freed */ } }
  }
}

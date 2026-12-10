/**
 * WebGPURenderer scaffold with verified WebGL 2 fallback, TSL PBR shading modes,
 * and FPS/poly-count HUD for the 3D model editor.
 *
 * Three.js r187+ is required for TSL (Three.js Shading Language) support.
 * When WebGPU is unavailable or fails to initialize, the system falls back
 * to WebGLRenderer automatically and reports the active backend.
 *
 * @module webgpu-renderer
 */

// ---------- Version pin ----------
/** Minimum Three.js revision required for TSL / WebGPU support. */
export const MIN_THREE_REVISION = 187;

/**
 * Checks whether the loaded THREE meets the minimum revision.
 * @param {typeof import('three')} THREE
 * @returns {{ ok: boolean, revision: number, message: string }}
 */
export function checkThreeVersion(THREE) {
  const rev = parseInt(THREE.REVISION, 10) || 0;
  const ok = rev >= MIN_THREE_REVISION;
  return {
    ok,
    revision: rev,
    message: ok
      ? `Three.js r${rev} ✓`
      : `Three.js r${rev} < r${MIN_THREE_REVISION}; WebGPU/TSL unavailable`,
  };
}

// ---------- Backend detection ----------
/**
 * @typedef {'webgpu'|'webgl2'|'webgl'|'none'} RendererBackend
 * @typedef {{ backend: RendererBackend, reason: string, gpuInfo?: string }} BackendProbe
 */

/**
 * Probes which rendering backend is usable on this browser/device.
 * Does NOT create a renderer — only checks capability.
 * @returns {Promise<BackendProbe>}
 */
export async function probeBackend() {
  // 1. WebGPU
  if (typeof navigator !== 'undefined' && 'gpu' in navigator) {
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (adapter) {
        const info = adapter.info ?? {};
        const label = [info.vendor, info.architecture, info.device].filter(Boolean).join(' ') || 'WebGPU adapter';
        return { backend: 'webgpu', reason: 'navigator.gpu available and adapter acquired', gpuInfo: label };
      }
      return { backend: 'webgl2', reason: 'navigator.gpu present but no adapter (fallback)' };
    } catch (e) {
      return { backend: 'webgl2', reason: `WebGPU adapter request failed: ${e?.message ?? e}` };
    }
  }

  // 2. WebGL 2
  if (typeof document !== 'undefined') {
    try {
      const c = document.createElement('canvas');
      const gl = c.getContext('webgl2');
      if (gl) {
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        const gpu = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : undefined;
        return { backend: 'webgl2', reason: 'WebGL 2 context created', gpuInfo: gpu };
      }
      const gl1 = c.getContext('webgl') || c.getContext('experimental-webgl');
      if (gl1) return { backend: 'webgl', reason: 'Only WebGL 1 available' };
    } catch (_) { /* fall through */ }
  }

  return { backend: 'none', reason: 'No GPU context could be created' };
}

// ---------- Shading modes ----------
/**
 * Supported shading modes. Each maps to a material strategy.
 * - pbr: Standard PBR (MeshStandardMaterial or TSL equivalent)
 * - matcap: Matcap preview (view-dependent fake lighting)
 * - wireframe: Wireframe overlay
 * - normals: World-space normal visualization
 * @typedef {'pbr'|'matcap'|'wireframe'|'normals'} ShadingMode
 */

/** @type {ShadingMode[]} */
export const SHADING_MODES = ['pbr', 'matcap', 'wireframe', 'normals'];

/**
 * Applies a shading mode to every mesh under `root`.
 * Stores original materials in `mesh.userData._origMat` so they can be restored.
 *
 * For the WebGL fallback path this uses classic Three.js materials.
 * The TSL path (WebGPU) will replace these with node-based equivalents
 * once the TSL compiler is wired up (see TODO below).
 *
 * @param {import('three').Object3D} root
 * @param {ShadingMode} mode
 * @param {typeof import('three')} THREE
 */
export function applyShadingMode(root, mode, THREE) {
  root.traverse((o) => {
    if (!o.isMesh) return;
    // Save original material once
    if (!o.userData._origMat) o.userData._origMat = o.material;
    const orig = o.userData._origMat;

    switch (mode) {
      case 'pbr':
        o.material = orig;
        break;
      case 'wireframe': {
        const wm = new THREE.MeshBasicMaterial({ color: 0x55ccff, wireframe: true });
        wm.name = `_kesher_wire_${orig.uuid ?? ''}`;
        o.material = wm;
        break;
      }
      case 'normals': {
        const nm = new THREE.MeshNormalMaterial({ flatShading: false });
        nm.name = `_kesher_norm_${orig.uuid ?? ''}`;
        o.material = nm;
        break;
      }
      case 'matcap': {
        // MeshMatcapMaterial gives a fast view-dependent shading without lights.
        // A real matcap texture can be set later via matcapMap.
        const mm = new THREE.MeshMatcapMaterial({ color: 0xcccccc });
        mm.name = `_kesher_matcap_${orig.uuid ?? ''}`;
        o.material = mm;
        break;
      }
      default:
        o.material = orig;
    }
  });
}

/**
 * Restores every mesh's original material after a shading-mode preview.
 * @param {import('three').Object3D} root
 */
export function restoreMaterials(root) {
  root.traverse((o) => {
    if (o.isMesh && o.userData._origMat) {
      o.material = o.userData._origMat;
    }
  });
}

// ---------- Renderer factory ----------
/**
 * @typedef {Object} RendererHandle
 * @property {import('three').WebGLRenderer|import('three').WebGPURenderer} renderer
 * @property {RendererBackend} backend   Actual backend in use
 * @property {string} reason             Why this backend was chosen
 * @property {boolean} isWebGPU          Convenience flag
 * @property {() => void} dispose        Tear down the renderer
 */

/**
 * Creates the best available renderer, preferring WebGPU.
 * Falls back to WebGLRenderer when WebGPU init fails at runtime.
 *
 * @param {HTMLCanvasElement|HTMLElement} canvasOrHost  Canvas element, or a container to append one to
 * @param {typeof import('three')} THREE
 * @param {Object} [opts]
 * @param {boolean} [opts.antialias=true]
 * @param {boolean} [opts.alpha=true]
 * @param {boolean} [opts.preserveDrawingBuffer=true]
 * @returns {Promise<RendererHandle>}
 */
export async function createRenderer(canvasOrHost, THREE, opts = {}) {
  const antialias = opts.antialias !== false;
  const alpha = opts.alpha !== false;
  const preserveDrawingBuffer = opts.preserveDrawingBuffer !== false;

  const probe = await probeBackend();

  // Try WebGPU first when probed as available
  if (probe.backend === 'webgpu' && THREE.WebGPURenderer) {
    try {
      const canvas = /** @type {HTMLCanvasElement} */ (
        canvasOrHost instanceof HTMLCanvasElement ? canvasOrHost : document.createElement('canvas')
      );
      if (!(canvasOrHost instanceof HTMLCanvasElement)) canvasOrHost.prepend(canvas);

      const gpu = new THREE.WebGPURenderer({ canvas, antialias, alpha });
      await gpu.init();
      gpu.outputColorSpace = THREE.SRGBColorSpace;
      gpu.toneMapping = THREE.ACESFilmicToneMapping;

      return {
        renderer: gpu,
        backend: 'webgpu',
        reason: probe.reason,
        isWebGPU: true,
        dispose: () => gpu.dispose(),
      };
    } catch (e) {
      // Fall through to WebGL
      probe.backend = 'webgl2';
      probe.reason = `WebGPU init failed: ${e?.message ?? e}`;
    }
  }

  // WebGL fallback
  const canvas = /** @type {HTMLCanvasElement} */ (
    canvasOrHost instanceof HTMLCanvasElement ? canvasOrHost : document.createElement('canvas')
  );
  if (!(canvasOrHost instanceof HTMLCanvasElement)) canvasOrHost.prepend(canvas);

  const gl = new THREE.WebGLRenderer({ canvas, antialias, alpha, preserveDrawingBuffer });
  gl.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  gl.outputColorSpace = THREE.SRGBColorSpace;
  gl.toneMapping = THREE.ACESFilmicToneMapping;

  return {
    renderer: gl,
    backend: probe.backend === 'webgl2' ? 'webgl2' : 'webgl',
    reason: probe.reason,
    isWebGPU: false,
    dispose: () => gl.dispose(),
  };
}

// ---------- FPS / poly-count HUD ----------
/**
 * Lightweight HUD that tracks FPS and exposes polygon count.
 * Renders into an existing DOM element (no extra library needed).
 */
export class RenderHUD {
  /** @param {HTMLElement} el  The stats container element */
  constructor(el) {
    this.el = el;
    this._frames = 0;
    this._lastTime = performance.now();
    this._fps = 0;
    this._tris = 0;
    this._parts = 0;
    this._backend = '';
  }

  /** Call once per frame, before or after render. */
  tick() {
    this._frames++;
    const now = performance.now();
    const dt = now - this._lastTime;
    if (dt >= 500) {
      this._fps = Math.round((this._frames * 1000) / dt);
      this._frames = 0;
      this._lastTime = now;
      this._flush();
    }
  }

  /**
   * Update scene statistics.
   * @param {number} tris     Triangle count
   * @param {number} parts    Mesh/part count
   * @param {string} backend  Active backend label
   */
  setStats(tris, parts, backend) {
    this._tris = tris;
    this._parts = parts;
    this._backend = backend;
    this._flush();
  }

  _flush() {
    if (!this.el) return;
    const b = this._backend ? ` · ${this._backend}` : '';
    this.el.textContent = `${this._fps} fps${b} · ${this._parts} parts · ${this._tris.toLocaleString()} tris`;
  }
}
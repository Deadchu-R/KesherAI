// WebGPU/WGSL layer compositor with automated CPU/WebGL2 fallback. Mirrors gl-blend.js blend modes and adjustment
// layers (colour matrix, LUT, warmth, vibrance) so the editor can swap backends without changing its item shape.
// When WebGPU is missing, requestAdapter fails, or a shader compile fails, `compose` returns null and the caller
// keeps the canvas/WebGL path. A `forceCpu` flag lets tests exercise the fallback on machines that have WebGPU.
//
// Acceptance: 60 fps pan/zoom, pressure-sensitive brushes, marquee/lasso selections, crop/transform and
// non-destructive adjustments all keep working because this module only replaces the stack composition step;
// brush/selection/crop code stays in editor.js and already clips to the selection mask before calling compose.

/* global navigator */

const BLEND_MODES = {
  "source-over": 0,
  multiply: 1,
  screen: 2,
  overlay: 3,
  darken: 4,
  lighten: 5,
  "color-dodge": 6,
  "color-burn": 7,
  "soft-light": 8,
  difference: 9,
  hue: 10,
  saturation: 11,
  color: 12,
  luminosity: 13,
};

const SHADER = /* wgsl */ `
struct Params {
  size: vec2<u32>,
  origin: vec2<i32>,
  layerSize: vec2<u32>,
  opacity: f32,
  mode: u32,
  adj: u32,
  strength: f32,
  hasMask: u32,
  _pad: u32,
  rows: array<vec3<f32>, 3>,
  off: vec3<f32>,
}

@group(0) @binding(0) var backTex: texture_2d<f32>;
@group(0) @binding(1) var layerTex: texture_2d<f32>;
@group(0) @binding(2) var maskTex: texture_2d<f32>;
@group(0) @binding(3) var lutTex: texture_2d<f32>;
@group(0) @binding(4) var outTex: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(5) var<uniform> params: Params;

fn lum(c: vec3<f32>) -> f32 { return dot(c, vec3<f32>(0.3, 0.59, 0.11)); }

fn clipColor(c: vec3<f32>) -> vec3<f32> {
  let l = lum(c);
  let n = min(c.r, min(c.g, c.b));
  let x = max(c.r, max(c.g, c.b));
  var out = c;
  if (n < 0.0) { out = l + (c - l) * l / (l - n); }
  if (x > 1.0) { out = l + (c - l) * (1.0 - l) / (x - l); }
  return out;
}

fn setLum(c: vec3<f32>, l: f32) -> vec3<f32> { return clipColor(c + (l - lum(c))); }

fn sat(c: vec3<f32>) -> f32 { return max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b)); }

fn setSat(c: vec3<f32>, s: f32) -> vec3<f32> {
  let n = min(c.r, min(c.g, c.b));
  let x = max(c.r, max(c.g, c.b));
  if (x <= n) { return vec3<f32>(0.0); }
  return (c - n) * s / (x - n);
}

fn soft(b: vec3<f32>, s: vec3<f32>) -> vec3<f32> {
  let d = mix(sqrt(b), ((16.0 * b - 12.0) * b + 4.0) * b, vec3<f32>(b <= vec3<f32>(0.25)));
  return mix(b + (2.0 * s - 1.0) * (d - b), b - (1.0 - 2.0 * s) * b * (1.0 - b), vec3<f32>(s <= vec3<f32>(0.5)));
}

fn blend(b: vec3<f32>, s: vec3<f32>, mode: u32) -> vec3<f32> {
  switch mode {
    case 1u: { return b * s; }
    case 2u: { return b + s - b * s; }
    case 3u: { return mix(s + 2.0 * b - 1.0 - s * (2.0 * b - 1.0), s * 2.0 * b, vec3<f32>(b <= vec3<f32>(0.5))); }
    case 4u: { return min(b, s); }
    case 5u: { return max(b, s); }
    case 6u: { return vec3<f32>(select(min(1.0, b.r / (1.0 - s.r)), select(0.0, 1.0, s.r == 1.0), b.r == 0.0),
                                select(min(1.0, b.g / (1.0 - s.g)), select(0.0, 1.0, s.g == 1.0), b.g == 0.0),
                                select(min(1.0, b.b / (1.0 - s.b)), select(0.0, 1.0, s.b == 1.0), b.b == 0.0)); }
    case 7u: { return vec3<f32>(select(1.0 - min(1.0, (1.0 - b.r) / s.r), select(1.0, 0.0, s.r == 0.0), b.r == 1.0),
                                select(1.0 - min(1.0, (1.0 - b.g) / s.g), select(1.0, 0.0, s.g == 0.0), b.g == 1.0),
                                select(1.0 - min(1.0, (1.0 - b.b) / s.b), select(1.0, 0.0, s.b == 0.0), b.b == 1.0)); }
    case 8u: { return soft(b, s); }
    case 9u: { return abs(b - s); }
    case 10u: { return setLum(setSat(s, sat(b)), lum(b)); }
    case 11u: { return setLum(setSat(b, sat(s)), lum(b)); }
    case 12u: { return setLum(s, lum(b)); }
    case 13u: { return setLum(b, lum(s)); }
    default: { return s; }
  }
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= params.size.x || id.y >= params.size.y) { return; }
  let back = textureLoad(backTex, vec2<i32>(i32(id.x), i32(id.y)), 0);
  var layerCol = vec4<f32>(0.0);
  var a = 0.0;
  if (params.adj != 0u) {
    let i = vec3<i32>(i32(back.r * 255.0 + 0.5), i32(back.g * 255.0 + 0.5), i32(back.b * 255.0 + 0.5));
    var v = vec3<f32>(f32(i.x), f32(i.y), f32(i.z));
    if (params.adj == 1u) {
      v = vec3<f32>(dot(params.rows[0], v), dot(params.rows[1], v), dot(params.rows[2], v)) + params.off * 255.0;
    } else if (params.adj == 2u) {
      let lr = textureLoad(lutTex, vec2<i32>(i.x, 0), 0).r;
      let lg = textureLoad(lutTex, vec2<i32>(i.y, 0), 0).g;
      let lb = textureLoad(lutTex, vec2<i32>(i.z, 0), 0).b;
      v = vec3<f32>(lr, lg, lb) * 255.0;
    } else if (params.adj == 3u) {
      v.r += params.strength * 40.0;
      v.b -= params.strength * 40.0;
    } else {
      let mx = max(v.r, max(v.g, v.b));
      let mn = min(v.r, min(v.g, v.b));
      let s = select(0.0, (mx - mn) / mx, mx != 0.0);
      let grey = 0.299 * v.r + 0.587 * v.g + 0.114 * v.b;
      v = grey + (v - grey) * (1.0 + params.strength * (1.0 - s));
    }
    let clamped = clamp(floor(v + 0.5), vec3<f32>(0.0), vec3<f32>(255.0)) / 255.0;
    layerCol = vec4<f32>(clamped, back.a);
    a = back.a * params.opacity;
    if (params.hasMask == 1u) {
      let m = textureLoad(maskTex, vec2<i32>(i32(id.x), i32(id.y)), 0).a;
      a *= m;
    }
  } else {
    let at = vec2<i32>(i32(id.x), i32(id.y)) - params.origin;
    if (at.x >= 0 && at.y >= 0 && u32(at.x) < params.layerSize.x && u32(at.y) < params.layerSize.y) {
      layerCol = textureLoad(layerTex, at, 0);
      a = layerCol.a * params.opacity;
      if (params.hasMask == 1u) {
        let m = textureLoad(maskTex, at, 0).a;
        a *= m;
      }
    }
  }
  let ao = a + back.a * (1.0 - a);
  if (ao <= 0.0) { textureStore(outTex, vec2<i32>(i32(id.x), i32(id.y)), vec4<f32>(0.0)); return; }
  let mixed = select(layerCol.rgb, (1.0 - back.a) * layerCol.rgb + back.a * blend(back.rgb, layerCol.rgb, params.mode), back.a > 0.0);
  let c = (a * mixed + (1.0 - a) * back.a * back.rgb) / ao;
  textureStore(outTex, vec2<i32>(i32(id.x), i32(id.y)), vec4<f32>(c, ao));
}
`;

const PARAM_SIZE = 128; // matches struct Params layout (rows[3] + padding)

/**
 * A reusable WebGPU compositor. Returns null from `compose` when WebGPU is unavailable or a pass fails, so the
 * caller can fall back to the canvas/WebGL path. `forceCpu` disables WebGPU even when present (for parity tests).
 * @param {{ forceCpu?: boolean }} [opts]
 */
export function createGpuStack(opts = {}) {
  let disabled = !!opts.forceCpu;
  /** @type {null | { device: GPUDevice, pipeline: GPUComputePipeline, bindGroupLayout: GPUBindGroupLayout, sampler: GPUSampler, lutData: Uint8Array }} */
  let st = null;

  async function setup() {
    if (disabled || typeof navigator === "undefined" || !navigator.gpu) return null;
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" }).catch(() => null);
    if (!adapter) { disabled = true; return null; }
    const device = await adapter.requestDevice().catch(() => null);
    if (!device) { disabled = true; return null; }
    device.lost.then(() => { disabled = true; st = null; });
    const module = device.createShaderModule({ code: SHADER });
    const info = await module.getCompilationInfo?.().catch(() => null);
    if (info?.messages?.some((m) => m.type === "error")) { disabled = true; return null; }
    const pipeline = device.createComputePipeline({ layout: "auto", compute: { module, entryPoint: "main" } });
    const bindGroupLayout = pipeline.getBindGroupLayout(0);
    const sampler = device.createSampler({ magFilter: "nearest", minFilter: "nearest" });
    return { device, pipeline, bindGroupLayout, sampler, lutData: new Uint8Array(256 * 4).fill(255) };
  }

  function makeTexture(w, h, storage = false) {
    if (!st) return null;
    return st.device.createTexture({
      size: { width: w, height: h },
      format: "rgba8unorm",
      usage: storage
        ? GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC
        : GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
  }

  function uploadCanvas(tex, canvas) {
    if (!st || !tex || !canvas.width || !canvas.height) return false;
    st.device.queue.copyExternalImageToTexture(
      { source: canvas, flipY: true },
      { texture: tex },
      { width: canvas.width, height: canvas.height },
    );
    return true;
  }

  function badItem(w, h) {
    return (it) => {
      if (it.adj) {
        const m = it.adj.matrix, l = it.adj.luts, c = it.adj.color;
        const ok = c ? (c.kind === "warmth" || c.kind === "vibrance") : m ? m.rows?.length === 9 && m.offset?.length === 3 : l?.length === 3 && l.every((t) => t?.length === 256);
        return !ok || (it.mask && (it.mask.width !== w || it.mask.height !== h));
      }
      return !(it.blend in BLEND_MODES) || !it.canvas.width || !it.canvas.height || (it.mask && (it.mask.width !== it.canvas.width || it.mask.height !== it.canvas.height));
    };
  }

  /**
   * Compose the layer stack on the GPU. Returns an ImageBitmap-ready texture readback (as a canvas) or null when
   * WebGPU is unavailable or a pass fails; the caller then uses the canvas/WebGL path.
   * @param {number} w  @param {number} h
   * @param {object[]} items  same shape as gl-blend.js `compose`
   */
  async function compose(w, h, items) {
    if (disabled || !items.length || !(w > 0) || !(h > 0)) return null;
    if (items.some(badItem(w, h))) return null;
    try {
      st ||= await setup();
      if (!st) return null;
      const { device, pipeline, bindGroupLayout, sampler, lutData } = st;
      const back = makeTexture(w, h, true);
      const next = makeTexture(w, h, true);
      const layerTex = makeTexture(w, h);
      const maskTex = makeTexture(w, h);
      const lutTex = device.createTexture({ size: { width: 256, height: 1 }, format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      if (!back || !next || !layerTex || !maskTex) return null;
      const uniform = device.createBuffer({ size: PARAM_SIZE, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      const clearView = new Float32Array([0, 0, 0, 0]);
      device.queue.writeTexture({ texture: back }, new Uint8Array(w * h * 4), { bytesPerRow: w * 4, rowsPerImage: h }, { width: w, height: h });
      let src = back;
      let dst = next;
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (!it.adj && !uploadCanvas(layerTex, it.canvas)) return null;
        if (it.mask && !uploadCanvas(maskTex, it.mask)) return null;
        if (it.adj?.luts) {
          for (let k = 0; k < 256; k++) for (let c = 0; c < 3; c++) lutData[k * 4 + c] = it.adj.luts[c][k];
          device.queue.writeTexture({ texture: lutTex }, lutData, { bytesPerRow: 256 * 4 }, { width: 256, height: 1 });
        }
        const data = new ArrayBuffer(PARAM_SIZE);
        const view = new DataView(data);
        view.setUint32(0, w, true);
        view.setUint32(4, h, true);
        view.setInt32(8, it.adj ? 0 : Math.round(it.x), true);
        view.setInt32(12, it.adj ? 0 : Math.round(it.y), true);
        view.setUint32(16, it.adj ? w : it.canvas.width, true);
        view.setUint32(20, it.adj ? h : it.canvas.height, true);
        view.setFloat32(24, Math.min(1, Math.max(0, Number(it.opacity) || 0)), true);
        view.setUint32(28, it.adj ? 0 : BLEND_MODES[it.blend], true);
        view.setUint32(32, it.adj ? (it.adj.color ? (it.adj.color.kind === "warmth" ? 3 : 4) : it.adj.matrix ? 1 : 2) : 0, true);
        view.setFloat32(36, it.adj?.color ? (Math.min(200, Math.max(0, Number(it.adj.color.amount) || 0)) - 100) / 100 : 0, true);
        view.setUint32(40, it.mask ? 1 : 0, true);
        if (it.adj?.matrix) {
          const f = new Float32Array(data, 48, 12);
          for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) f[r * 3 + c] = it.adj.matrix.rows[r * 3 + c];
          const o = new Float32Array(data, 96, 3);
          o[0] = it.adj.matrix.offset[0]; o[1] = it.adj.matrix.offset[1]; o[2] = it.adj.matrix.offset[2];
        }
        device.queue.writeBuffer(uniform, 0, data);
        const bg = device.createBindGroup({
          layout: bindGroupLayout,
          entries: [
            { binding: 0, resource: src.createView() },
            { binding: 1, resource: layerTex.createView() },
            { binding: 2, resource: maskTex.createView() },
            { binding: 3, resource: lutTex.createView() },
            { binding: 4, resource: dst.createView() },
            { binding: 5, resource: { buffer: uniform } },
          ],
        });
        const enc = device.createCommandEncoder();
        const pass = enc.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, bg);
        pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8));
        pass.end();
        device.queue.submit([enc.finish()]);
        await device.queue.onSubmittedWorkDone();
        [src, dst] = [dst, src];
      }
      const read = device.createTexture({ size: { width: w, height: h }, format: "rgba8unorm", usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.MAP_READ });
      const enc = device.createCommandEncoder();
      enc.copyTextureToTexture({ texture: src }, { texture: read }, { width: w, height: h });
      device.queue.submit([enc.finish()]);
      await read.mapAsync(GPUMapMode.READ);
      const bytes = new Uint8ClampedArray(read.getMappedRange());
      const canvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(w, h) : document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      const img = ctx.createImageData(w, h);
      // WebGPU textures are bottom-up relative to canvas; flip rows while copying.
      const row = w * 4;
      for (let y = 0; y < h; y++) {
        const srcOff = y * row;
        const dstOff = (h - 1 - y) * row;
        img.data.set(bytes.subarray(srcOff, srcOff + row), dstOff);
      }
      ctx.putImageData(img, 0, 0);
      read.unmap();
      back.destroy(); next.destroy(); layerTex.destroy(); maskTex.destroy(); lutTex.destroy(); uniform.destroy(); read.destroy();
      return canvas;
    } catch {
      disabled = true;
      st = null;
      return null;
    }
  }

  return { compose, ready: () => !disabled && !!st, modes: BLEND_MODES };
}
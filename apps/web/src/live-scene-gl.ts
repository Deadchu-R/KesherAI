/**
 * The live scene drawer (r-20261220-41): one full-screen pass that lights a photo with its depth: normals from the
 * depth, a sun that moves with the hour, soft shadows marched across the depth, fog, rain and snow. WebGPU (WGSL) when
 * the browser has it, WebGL2 (GLSL) otherwise; the same maths in both. Loaded with `import()` the first time a scene
 * card opens, never at app start.
 */
import { fpsOf, sunAt, weatherParams, type WeatherId } from "./live-scene";

/** What the drawer needs from the panel, changed live. */
export interface SceneLook { hour: number; weather: WeatherId }

export interface SceneRenderer {
  backend: "webgpu" | "webgl2";
  set(look: SceneLook): void;
  /** Frames per second over the last second. */
  fps(): number;
  destroy(): void;
}

// The WebGPU API has no types in this repo (no dependency may be added): a loose handle, used in this file only.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Gpu = any;

/** The uniform floats, 5 vec4: [res.xy, time, hasDepth] [sunDir, strength] [sunColor, rain] [ambient, snow] [fog, cloud, 0, 0]. */
function uniforms(w: number, h: number, time: number, hasDepth: boolean, look: SceneLook): Float32Array {
  const s = sunAt(look.hour, look.weather);
  const p = weatherParams(look.weather);
  return new Float32Array([w, h, time, hasDepth ? 1 : 0, ...s.dir, s.strength, ...s.color, p.rain, ...s.ambient, p.snow, p.fog, p.cloud, 0, 0]);
}

const WGSL = /* wgsl */ `
struct U { a: vec4f, b: vec4f, c: vec4f, d: vec4f, e: vec4f }
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var smp: sampler;
@group(0) @binding(2) var tA: texture_2d<f32>;
@group(0) @binding(3) var tD: texture_2d<f32>;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(p[i], 0.0, 1.0);
}
fn dep(uv: vec2f) -> f32 { return select(0.5, textureSampleLevel(tD, smp, uv, 0.0).r, u.a.w > 0.5); }
fn hash(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453); }
@fragment fn fs(@builtin(position) fc: vec4f) -> @location(0) vec4f {
  let res = u.a.xy; let t = u.a.z; let uv = fc.xy / res;
  let alb = textureSampleLevel(tA, smp, uv, 0.0).rgb;
  let d = dep(uv); let px = 1.5 / res;
  let nx = dep(uv + vec2f(px.x, 0.0)) - dep(uv - vec2f(px.x, 0.0));
  let ny = dep(uv + vec2f(0.0, px.y)) - dep(uv - vec2f(0.0, px.y));
  let n = normalize(vec3f(-nx * 6.0, ny * 6.0, 1.0));
  let L = u.b.xyz; let diff = max(dot(n, L), 0.0);
  var sh = 1.0;
  for (var i = 1; i <= 14; i = i + 1) {
    let k = f32(i) / 14.0;
    let p = uv + vec2f(L.x, -L.y) * k * 0.12;
    if (dep(p) > d + k * L.z * 0.12 + 0.015) { sh = 0.25; break; }
  }
  var col = alb * (u.d.xyz + u.c.xyz * u.b.w * diff * sh * 1.6) * 1.5;
  let g = dot(col, vec3f(0.3, 0.59, 0.11));
  col = mix(col, vec3f(g), u.e.y * 0.5);
  let fogc = mix(vec3f(0.55, 0.6, 0.66), vec3f(0.03, 0.04, 0.08), 1.0 - clamp(u.b.w * 3.0 + u.d.x, 0.0, 1.0)) ;
  col = mix(col, fogc, clamp(u.e.x * (0.35 + (1.0 - d) * 0.65), 0.0, 1.0));
  let cx = floor(uv.x * res.x / 4.0); let h = hash(vec2f(cx, 1.0));
  let ry = fract(uv.y * res.y / 90.0 - t * (1.3 + h) + h * 9.0);
  col = col + vec3f(0.55, 0.65, 0.8) * u.c.w * step(0.62, h) * smoothstep(0.0, 0.02, ry) * (1.0 - smoothstep(0.02, 0.22, ry)) * 0.5;
  var cell = uv * res / 14.0; cell.y = cell.y - t * 0.7; let id = floor(cell);
  cell.x = cell.x + sin(t + id.y) * 0.3;
  let fl = length(fract(cell) - 0.5 + (hash(id) - 0.5) * 0.4);
  col = col + vec3f(1.0) * u.d.w * step(0.72, hash(id)) * smoothstep(0.22, 0.08, fl);
  return vec4f(col, 1.0);
}`;

const GLSL_FS = `#version 300 es
precision highp float;
uniform vec4 U[5]; uniform sampler2D tA; uniform sampler2D tD; out vec4 o;
float dep(vec2 uv) { return U[0].w > 0.5 ? textureLod(tD, uv, 0.0).r : 0.5; }
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main() {
  vec2 res = U[0].xy; float t = U[0].z; vec2 uv = vec2(gl_FragCoord.x, res.y - gl_FragCoord.y) / res;
  vec3 alb = textureLod(tA, uv, 0.0).rgb;
  float d = dep(uv); vec2 px = 1.5 / res;
  float nx = dep(uv + vec2(px.x, 0.0)) - dep(uv - vec2(px.x, 0.0));
  float ny = dep(uv + vec2(0.0, px.y)) - dep(uv - vec2(0.0, px.y));
  vec3 n = normalize(vec3(-nx * 6.0, ny * 6.0, 1.0));
  vec3 L = U[1].xyz; float diff = max(dot(n, L), 0.0);
  float sh = 1.0;
  for (int i = 1; i <= 14; i++) {
    float k = float(i) / 14.0;
    vec2 p = uv + vec2(L.x, -L.y) * k * 0.12;
    if (dep(p) > d + k * L.z * 0.12 + 0.015) { sh = 0.25; break; }
  }
  vec3 col = alb * (U[3].xyz + U[2].xyz * U[1].w * diff * sh * 1.6) * 1.5;
  float g = dot(col, vec3(0.3, 0.59, 0.11));
  col = mix(col, vec3(g), U[4].y * 0.5);
  vec3 fogc = mix(vec3(0.55, 0.6, 0.66), vec3(0.03, 0.04, 0.08), 1.0 - clamp(U[1].w * 3.0 + U[3].x, 0.0, 1.0));
  col = mix(col, fogc, clamp(U[4].x * (0.35 + (1.0 - d) * 0.65), 0.0, 1.0));
  float cx = floor(uv.x * res.x / 4.0); float h = hash(vec2(cx, 1.0));
  float ry = fract(uv.y * res.y / 90.0 - t * (1.3 + h) + h * 9.0);
  col += vec3(0.55, 0.65, 0.8) * U[2].w * step(0.62, h) * smoothstep(0.0, 0.02, ry) * (1.0 - smoothstep(0.02, 0.22, ry)) * 0.5;
  vec2 cell = uv * res / 14.0; cell.y -= t * 0.7; vec2 id = floor(cell);
  cell.x += sin(t + id.y) * 0.3;
  float fl = length(fract(cell) - 0.5 + (hash(id) - 0.5) * 0.4);
  col += vec3(1.0) * U[3].w * step(0.72, hash(id)) * smoothstep(0.22, 0.08, fl);
  o = vec4(col, 1.0);
}`;
const GLSL_VS = "#version 300 es\nvoid main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }";

/** Frame-timing helper shared by both drawers: a loop that keeps the last 60 intervals. */
function loop(draw: (time: number) => void): { stop(): void; fps(): number } {
  let id = 0;
  let last = 0;
  const iv: number[] = [];
  const tick = (ms: number) => {
    if (last) { iv.push(ms - last); if (iv.length > 60) iv.shift(); }
    last = ms;
    draw(ms / 1000);
    id = requestAnimationFrame(tick);
  };
  id = requestAnimationFrame(tick);
  return { stop: () => cancelAnimationFrame(id), fps: () => fpsOf(iv) };
}

const bitmap = (b: Blob) => createImageBitmap(b, { premultiplyAlpha: "none", colorSpaceConversion: "none" });

async function startWebGpu(canvas: HTMLCanvasElement, albedo: Blob, depth: Blob | undefined, look: SceneLook): Promise<SceneRenderer | undefined> {
  const gpu: Gpu = (navigator as unknown as { gpu?: Gpu }).gpu;
  if (!gpu) return undefined;
  const adapter = await gpu.requestAdapter();
  if (!adapter) return undefined;
  const dev: Gpu = await adapter.requestDevice();
  const ctx = canvas.getContext("webgpu") as Gpu;
  if (!ctx) return undefined;
  const format: string = gpu.getPreferredCanvasFormat();
  ctx.configure({ device: dev, format, alphaMode: "opaque" });
  const mk = async (b: Blob | undefined) => {
    const bmp = b ? await bitmap(b) : undefined;
    const w = bmp?.width ?? 1;
    const h = bmp?.height ?? 1;
    // 0x16 = TEXTURE_BINDING | COPY_DST | RENDER_ATTACHMENT (copyExternalImageToTexture needs the last).
    const tex: Gpu = dev.createTexture({ size: [w, h], format: "rgba8unorm", usage: 0x04 | 0x02 | 0x10 });
    if (bmp) dev.queue.copyExternalImageToTexture({ source: bmp }, { texture: tex }, [w, h]);
    else dev.queue.writeTexture({ texture: tex }, new Uint8Array([128, 128, 128, 255]), { bytesPerRow: 4 }, [1, 1]);
    return tex;
  };
  const [tA, tD] = [await mk(albedo), await mk(depth)];
  const ubuf: Gpu = dev.createBuffer({ size: 80, usage: 0x40 | 0x08 }); // UNIFORM | COPY_DST
  const mod: Gpu = dev.createShaderModule({ code: WGSL });
  const pipe: Gpu = dev.createRenderPipeline({ layout: "auto", vertex: { module: mod, entryPoint: "vs" }, fragment: { module: mod, entryPoint: "fs", targets: [{ format }] }, primitive: { topology: "triangle-list" } });
  const smp: Gpu = dev.createSampler({ magFilter: "linear", minFilter: "linear" });
  const bind: Gpu = dev.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: ubuf } }, { binding: 1, resource: smp }, { binding: 2, resource: tA.createView() }, { binding: 3, resource: tD.createView() }] });
  let cur = look;
  const lp = loop((t) => {
    dev.queue.writeBuffer(ubuf, 0, uniforms(canvas.width, canvas.height, t, !!depth, cur));
    const enc: Gpu = dev.createCommandEncoder();
    const pass: Gpu = enc.beginRenderPass({ colorAttachments: [{ view: ctx.getCurrentTexture().createView(), loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 1 } }] });
    pass.setPipeline(pipe);
    pass.setBindGroup(0, bind);
    pass.draw(3);
    pass.end();
    dev.queue.submit([enc.finish()]);
  });
  return { backend: "webgpu", set: (l) => { cur = l; }, fps: lp.fps, destroy: () => { lp.stop(); tA.destroy(); tD.destroy(); ubuf.destroy(); dev.destroy(); } };
}

async function startWebGl(canvas: HTMLCanvasElement, albedo: Blob, depth: Blob | undefined, look: SceneLook): Promise<SceneRenderer | undefined> {
  const gl = canvas.getContext("webgl2");
  if (!gl) return undefined;
  const sh = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
    return s;
  };
  const prog = gl.createProgram()!;
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, GLSL_VS));
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, GLSL_FS));
  gl.linkProgram(prog);
  gl.useProgram(prog);
  const tex = async (unit: number, b: Blob | undefined) => {
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    const bmp = b ? await bitmap(b) : undefined;
    if (bmp) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([128, 128, 128, 255]));
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]] as const) gl.texParameteri(gl.TEXTURE_2D, k, v);
    return t;
  };
  const ta = await tex(0, albedo);
  const td = await tex(1, depth);
  gl.uniform1i(gl.getUniformLocation(prog, "tA"), 0);
  gl.uniform1i(gl.getUniformLocation(prog, "tD"), 1);
  const loc = gl.getUniformLocation(prog, "U");
  let cur = look;
  const lp = loop((t) => {
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform4fv(loc, uniforms(canvas.width, canvas.height, t, !!depth, cur));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  });
  return { backend: "webgl2", set: (l) => { cur = l; }, fps: lp.fps, destroy: () => { lp.stop(); gl.deleteTexture(ta); gl.deleteTexture(td); gl.deleteProgram(prog); } };
}

/**
 * Starts drawing a scene in a host element: WebGPU first, WebGL2 (on a fresh canvas, since one canvas keeps the first
 * context it gave) when that is missing or fails.
 *
 * @param host - The element the canvas goes into.
 * @param size - The canvas's pixel size.
 * @param albedo - The photo.
 * @param depth - Its depth, white = near (none: flat).
 * @param look - The hour and weather to start with.
 * @returns The running drawer, or undefined when neither API works (the panel then shows the still photo).
 */
export async function startScene(host: HTMLElement, size: { w: number; h: number }, albedo: Blob, depth: Blob | undefined, look: SceneLook): Promise<SceneRenderer | undefined> {
  for (const start of [startWebGpu, startWebGl]) {
    const canvas = document.createElement("canvas");
    canvas.width = size.w;
    canvas.height = size.h;
    canvas.className = "live-scene-canvas";
    host.appendChild(canvas);
    try {
      const r = await start(canvas, albedo, depth, look);
      if (r) return { ...r, destroy: () => { r.destroy(); canvas.remove(); } };
    } catch { /* this API failed: the next one */ }
    canvas.remove();
  }
  return undefined;
}

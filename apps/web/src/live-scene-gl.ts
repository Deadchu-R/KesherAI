/* eslint-disable @typescript-eslint/no-explicit-any -- no WebGPU typings in this repo: the GPU objects are used by name */
/**
 * Live scene: the drawing. One full-screen triangle whose fragment shader lights the picture from its G-buffers
 * (colour, normal, depth): sun and ambient light, screen-space shadows from the depth, and weather (cloud, rain, snow,
 * fog). WebGPU (WGSL) first, WebGL2 (GLSL) as the fallback; both shaders do the same maths. Loaded with `import()` the
 * first time a live scene is shown, never at app start. Inspired by open-scenes (MIT); the code is KesherAI's own.
 */
import { UNIFORM_FLOATS, packUniforms, type Renderer, type SceneLight, type Weather } from "./live-scene";

/** The three pictures of a scene. */
export interface ScenePictures {
  albedo: ImageBitmap;
  normal: ImageBitmap;
  depth: ImageBitmap;
}

/** What the controls set; the viewer reads it every frame. */
export interface SceneState {
  light: SceneLight;
  weather: Weather;
  intensity: number;
  shadows: boolean;
}

/** A running viewer. */
export interface SceneViewer {
  renderer: Renderer;
  /** The frames drawn in the last half second, per second. */
  fps(): number;
  /** Stop drawing and free the GPU objects. */
  destroy(): void;
}

const WGSL = /* wgsl */ `
struct U { sun: vec4f, col: vec4f, p: vec4f };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var smp: sampler;
@group(0) @binding(2) var tA: texture_2d<f32>;
@group(0) @binding(3) var tN: texture_2d<f32>;
@group(0) @binding(4) var tD: texture_2d<f32>;
struct VO { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VO {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  var o: VO;
  o.pos = vec4f(p[i], 0.0, 1.0);
  o.uv = vec2f((p[i].x + 1.0) * 0.5, 1.0 - (p[i].y + 1.0) * 0.5);
  return o;
}
fn hash(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(12.9898, 78.233))) * 43758.5453); }
@fragment fn fs(in: VO) -> @location(0) vec4f {
  let uv = in.uv;
  let aspect = u.p.z;
  let I = u.p.x;
  let wx = u.col.w;
  let a = textureSampleLevel(tA, smp, uv, 0.0).rgb;
  let n = normalize(textureSampleLevel(tN, smp, uv, 0.0).xyz * 2.0 - 1.0);
  let d = textureSampleLevel(tD, smp, uv, 0.0).r;
  let L = normalize(u.sun.xyz);
  var sh = 1.0;
  if (u.p.w > 0.5) {
    let dir = vec2f(L.x / aspect, -L.y * 0.6);
    let slope = 3.0 * L.y + 0.05;
    for (var i = 1; i <= 14; i = i + 1) {
      let t = f32(i) / 14.0 * 0.16;
      let h = textureSampleLevel(tD, smp, uv + dir * t * 3.0, 0.0).r;
      if (h > d + t * slope + 0.015) { sh = 0.25; break; }
    }
  }
  let lit = max(dot(n, L), 0.0);
  var c = a * (u.sun.w + lit * sh * u.col.rgb);
  let g = dot(c, vec3f(0.3, 0.59, 0.11));
  if (wx > 0.5 && wx < 1.5) { c = mix(c, vec3f(g * 0.85), I * 0.45); }
  if (wx > 1.5 && wx < 2.5) {
    c = mix(c, vec3f(g * 0.7), I * 0.3);
    let cell = vec2f(floor(uv.x * aspect * 70.0), 0.0);
    let hh = hash(cell);
    let y = fract(uv.y * 5.0 + u.p.y * (1.6 + hh) + hh * 9.0);
    let x = fract(uv.x * aspect * 70.0);
    if (hh < I * 0.7 && y < 0.16 && abs(x - 0.5) < 0.12) { c = c + vec3f(0.35); }
  }
  if (wx > 2.5 && wx < 3.5) {
    c = mix(c, vec3f(g * 0.9 + 0.1), I * 0.2);
    for (var k = 0; k < 2; k = k + 1) {
      let sz = 28.0 + f32(k) * 22.0;
      let q = vec2f(uv.x * aspect * sz + sin(u.p.y * 0.7 + f32(k)) * 0.6, uv.y * sz + u.p.y * (1.0 + f32(k) * 0.7));
      let cl = floor(q);
      let f = fract(q) - vec2f(0.5 + (hash(cl) - 0.5) * 0.5);
      if (hash(cl + vec2f(7.0, 3.0)) < I * 0.6 && length(f) < 0.12) { c = c + vec3f(0.8); }
    }
  }
  if (wx > 3.5) { c = mix(c, vec3f(0.75, 0.78, 0.82) * (0.4 + u.sun.w), clamp((1.0 - d) * I * 1.1, 0.0, 0.92)); }
  return vec4f(clamp(c, vec3f(0.0), vec3f(1.0)), 1.0);
}`;

const GLSL_VS = `#version 300 es
out vec2 uv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0;
  uv = vec2((p.x + 1.0) * 0.5, 1.0 - (p.y + 1.0) * 0.5);
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const GLSL_FS = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 outColor;
uniform vec4 uSun; uniform vec4 uCol; uniform vec4 uP;
uniform sampler2D tA; uniform sampler2D tN; uniform sampler2D tD;
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  float aspect = uP.z; float I = uP.x; float wx = uCol.w;
  vec3 a = texture(tA, uv).rgb;
  vec3 n = normalize(texture(tN, uv).xyz * 2.0 - 1.0);
  float d = texture(tD, uv).r;
  vec3 L = normalize(uSun.xyz);
  float sh = 1.0;
  if (uP.w > 0.5) {
    vec2 dir = vec2(L.x / aspect, -L.y * 0.6);
    float slope = 3.0 * L.y + 0.05;
    for (int i = 1; i <= 14; i++) {
      float t = float(i) / 14.0 * 0.16;
      float h = texture(tD, uv + dir * t * 3.0).r;
      if (h > d + t * slope + 0.015) { sh = 0.25; break; }
    }
  }
  float lit = max(dot(n, L), 0.0);
  vec3 c = a * (uSun.w + lit * sh * uCol.rgb);
  float g = dot(c, vec3(0.3, 0.59, 0.11));
  if (wx > 0.5 && wx < 1.5) c = mix(c, vec3(g * 0.85), I * 0.45);
  if (wx > 1.5 && wx < 2.5) {
    c = mix(c, vec3(g * 0.7), I * 0.3);
    float hh = hash(vec2(floor(uv.x * aspect * 70.0), 0.0));
    float y = fract(uv.y * 5.0 + uP.y * (1.6 + hh) + hh * 9.0);
    float x = fract(uv.x * aspect * 70.0);
    if (hh < I * 0.7 && y < 0.16 && abs(x - 0.5) < 0.12) c += vec3(0.35);
  }
  if (wx > 2.5 && wx < 3.5) {
    c = mix(c, vec3(g * 0.9 + 0.1), I * 0.2);
    for (int k = 0; k < 2; k++) {
      float sz = 28.0 + float(k) * 22.0;
      vec2 q = vec2(uv.x * aspect * sz + sin(uP.y * 0.7 + float(k)) * 0.6, uv.y * sz + uP.y * (1.0 + float(k) * 0.7));
      vec2 cl = floor(q);
      vec2 f = fract(q) - vec2(0.5 + (hash(cl) - 0.5) * 0.5);
      if (hash(cl + vec2(7.0, 3.0)) < I * 0.6 && length(f) < 0.12) c += vec3(0.8);
    }
  }
  if (wx > 3.5) c = mix(c, vec3(0.75, 0.78, 0.82) * (0.4 + uSun.w), clamp((1.0 - d) * I * 1.1, 0.0, 0.92));
  outColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

/**
 * A scene to look at when the chat has no bundle yet (and for the card's first frame): a sky, hills, houses and a
 * ground, drawn on canvases as colour, normal and depth. No file, no network.
 *
 * @returns The three pictures.
 */
export async function sampleScene(): Promise<ScenePictures> {
  const W = 640;
  const H = 400;
  const mk = () => { const c = document.createElement("canvas"); c.width = W; c.height = H; return c; };
  const [ca, cn, cd] = [mk(), mk(), mk()];
  const a = ca.getContext("2d")!;
  const n = cn.getContext("2d")!;
  const d = cd.getContext("2d")!;
  const sky = a.createLinearGradient(0, 0, 0, H * 0.6);
  sky.addColorStop(0, "#5b9bd5"); sky.addColorStop(1, "#cfe6f5");
  a.fillStyle = sky; a.fillRect(0, 0, W, H);
  n.fillStyle = "rgb(128,128,255)"; n.fillRect(0, 0, W, H);
  d.fillStyle = "#000"; d.fillRect(0, 0, W, H);
  // Ground: depth grows toward the bottom of the picture.
  const ground = a.createLinearGradient(0, H * 0.6, 0, H);
  ground.addColorStop(0, "#6b9a4d"); ground.addColorStop(1, "#4a7a35");
  a.fillStyle = ground; a.fillRect(0, H * 0.6, W, H * 0.4);
  const gd = d.createLinearGradient(0, H * 0.6, 0, H);
  gd.addColorStop(0, "#202020"); gd.addColorStop(1, "#808080");
  d.fillStyle = gd; d.fillRect(0, H * 0.6, W, H * 0.4);
  // Houses: a wall facing us and a roof tilted up; they stand taller (nearer) than the ground behind them.
  const houses: Array<[number, number, number, number, string]> = [[70, 230, 130, 120, "#d9b38c"], [260, 250, 110, 100, "#c97b63"], [440, 220, 140, 130, "#e6d5a8"]];
  for (const [x, y, w, h, col] of houses) {
    a.fillStyle = col; a.fillRect(x, y, w, h);
    a.fillStyle = "#8c3b32"; a.beginPath(); a.moveTo(x - 10, y); a.lineTo(x + w / 2, y - 55); a.lineTo(x + w + 10, y); a.fill();
    a.fillStyle = "#3a4a5c"; a.fillRect(x + w * 0.2, y + h * 0.3, w * 0.2, h * 0.25); a.fillRect(x + w * 0.6, y + h * 0.3, w * 0.2, h * 0.25);
    d.fillStyle = "#b0b0b0"; d.fillRect(x, y, w, h);
    d.fillStyle = "#d0d0d0"; d.beginPath(); d.moveTo(x - 10, y); d.lineTo(x + w / 2, y - 55); d.lineTo(x + w + 10, y); d.fill();
    n.fillStyle = "rgb(128,200,200)"; n.beginPath(); n.moveTo(x - 10, y); n.lineTo(x + w / 2, y - 55); n.lineTo(x + w + 10, y); n.fill();
  }
  const [albedo, normal, depth] = await Promise.all([createImageBitmap(ca), createImageBitmap(cn), createImageBitmap(cd)]);
  return { albedo, normal, depth };
}

/** A one-pixel picture for a G-buffer the bundle does not have. */
export function flatPicture(r: number, g: number, b: number): Promise<ImageBitmap> {
  return createImageBitmap(new ImageData(new Uint8ClampedArray([r, g, b, 255]), 1, 1));
}

/** The picture size on screen: the colour picture, at most 1280 wide. */
function fit(canvas: HTMLCanvasElement, p: ScenePictures): number {
  const k = Math.min(1, 1280 / p.albedo.width);
  canvas.width = Math.max(2, Math.round(p.albedo.width * k));
  canvas.height = Math.max(2, Math.round(p.albedo.height * k));
  return p.albedo.width / p.albedo.height;
}

/** Counts frames and gives the rate of the last half second. */
function fpsMeter() {
  let t0 = performance.now();
  let n = 0;
  let last = 0;
  return { tick() { n++; const t = performance.now(); if (t - t0 >= 500) { last = Math.round((n * 1000) / (t - t0)); n = 0; t0 = t; } }, get: () => last };
}

/**
 * Start drawing a scene in a canvas. Returns undefined when the chosen renderer cannot start (the caller then tries
 * the next one).
 *
 * @param canvas - Where to draw.
 * @param pics - The three pictures.
 * @param renderer - `webgpu` or `webgl2`.
 * @param state - The controls' values, read every frame.
 */
export async function startViewer(canvas: HTMLCanvasElement, pics: ScenePictures, renderer: Renderer, state: { current: SceneState }): Promise<SceneViewer | undefined> {
  const aspect = fit(canvas, pics);
  const meter = fpsMeter();
  const buf = new Float32Array(UNIFORM_FLOATS);
  const t0 = performance.now();
  const uniforms = () => packUniforms(state.current.light, state.current.weather, state.current.intensity, (performance.now() - t0) / 1000, aspect, state.current.shadows, buf);
  let raf = 0;
  let dead = false;
  if (renderer === "webgpu") {
    const gpu = (navigator as any).gpu;
    const adapter = gpu && (await gpu.requestAdapter());
    const device = adapter && (await adapter.requestDevice());
    const ctx = canvas.getContext("webgpu") as any;
    if (!device || !ctx) return undefined;
    const format = gpu.getPreferredCanvasFormat();
    ctx.configure({ device, format, alphaMode: "opaque" });
    const module = device.createShaderModule({ code: WGSL });
    const pipeline = device.createRenderPipeline({ layout: "auto", vertex: { module, entryPoint: "vs" }, fragment: { module, entryPoint: "fs", targets: [{ format }] }, primitive: { topology: "triangle-list" } });
    // 22 = TEXTURE_BINDING | COPY_DST | RENDER_ATTACHMENT (copyExternalImageToTexture needs the last).
    const tex = (bmp: ImageBitmap) => {
      const t = device.createTexture({ size: [bmp.width, bmp.height], format: "rgba8unorm", usage: 22 });
      device.queue.copyExternalImageToTexture({ source: bmp }, { texture: t }, [bmp.width, bmp.height]);
      return t;
    };
    const textures = [tex(pics.albedo), tex(pics.normal), tex(pics.depth)];
    // 72 = UNIFORM | COPY_DST.
    const ubuf = device.createBuffer({ size: UNIFORM_FLOATS * 4, usage: 72 });
    const bind = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: ubuf } }, { binding: 1, resource: device.createSampler({ magFilter: "linear", minFilter: "linear" }) }, ...textures.map((t, i) => ({ binding: 2 + i, resource: t.createView() }))],
    });
    const frame = () => {
      if (dead) return;
      device.queue.writeBuffer(ubuf, 0, uniforms());
      const enc = device.createCommandEncoder();
      const pass = enc.beginRenderPass({ colorAttachments: [{ view: ctx.getCurrentTexture().createView(), loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 1 } }] });
      pass.setPipeline(pipeline); pass.setBindGroup(0, bind); pass.draw(3); pass.end();
      device.queue.submit([enc.finish()]);
      meter.tick();
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return { renderer, fps: meter.get, destroy() { dead = true; cancelAnimationFrame(raf); textures.forEach((t) => t.destroy()); ubuf.destroy(); device.destroy(); } };
  }
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: false });
  if (!gl) return undefined;
  const sh = (type: number, src: string) => { const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s); return s; };
  const prog = gl.createProgram()!;
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, GLSL_VS));
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, GLSL_FS));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return undefined;
  gl.useProgram(prog);
  const textures = [pics.albedo, pics.normal, pics.depth].map((bmp, i) => {
    const t = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0 + i);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  });
  ["tA", "tN", "tD"].forEach((name, i) => gl.uniform1i(gl.getUniformLocation(prog, name), i));
  const locs = ["uSun", "uCol", "uP"].map((n) => gl.getUniformLocation(prog, n));
  gl.viewport(0, 0, canvas.width, canvas.height);
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const frame = () => {
    if (dead) return;
    const u = uniforms();
    locs.forEach((l, i) => gl.uniform4f(l, u[i * 4] ?? 0, u[i * 4 + 1] ?? 0, u[i * 4 + 2] ?? 0, u[i * 4 + 3] ?? 0));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    meter.tick();
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);
  return { renderer, fps: meter.get, destroy() { dead = true; cancelAnimationFrame(raf); textures.forEach((t) => gl.deleteTexture(t)); gl.deleteProgram(prog); gl.getExtension("WEBGL_lose_context")?.loseContext(); } };
}

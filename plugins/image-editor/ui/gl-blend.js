// WebGL2 layer compositor, first slice: the plain pixel layers of the stack (position, opacity, blend mode, layer mask)
// are composed on the graphics card, one small pass per layer, instead of a canvas drawImage plus a masked copy per
// layer. The separable blend modes are here (normal, multiply, screen, overlay, darken, lighten, color-dodge,
// color-burn, soft-light, difference) and the four non-separable ones (hue, saturation, color, luminosity), with the
// W3C compositing maths the canvas uses. Anything else (an unknown mode, a layer larger than the card allows, a mask
// of another size, no WebGL2, a lost context) makes `compose` answer null and the caller keeps the canvas path.
// Adjustment layers (a lookup table or a colour matrix, from gl-adjust.js's kinds) are items too: `adj` instead of a
// picture, they change what is composed so far, cut by their mask and opacity (the same as adjusted() in editor.js).
// Checked against the canvas result in packages/core/src/image-gl.test.ts.

/* global document */
const VERT = `#version 300 es
in vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }`;

const FRAG = `#version 300 es
precision highp float;
uniform sampler2D back;   // what is composed so far (straight alpha)
uniform sampler2D layer;
uniform sampler2D mask;
uniform int hasMask;
uniform int mode;
uniform int adj;          // 0 = a picture layer, 1 = colour matrix, 2 = lookup tables, 3 = warmth, 4 = vibrance (an adjustment layer)
uniform float strength;   // (amount - 100) / 100, for adj 3 and 4 (adjust.js colorPixels)
uniform sampler2D lut;    // 256 x 1, red / green / blue tables
uniform vec3 rows[3];
uniform vec3 off;
uniform float opacity;
uniform vec2 origin;      // the layer's top-left on the picture
uniform vec2 size;        // the layer's size
uniform float height;     // the picture's height (canvas rows run top to bottom)
out vec4 color;

vec3 soft(vec3 b, vec3 s) {
  vec3 d = mix(sqrt(b), ((16.0 * b - 12.0) * b + 4.0) * b, vec3(lessThanEqual(b, vec3(0.25))));
  return mix(b + (2.0 * s - 1.0) * (d - b), b - (1.0 - 2.0 * s) * b * (1.0 - b), vec3(lessThanEqual(s, vec3(0.5))));
}
// The W3C non-separable helpers: Lum, ClipColor, SetLum, Sat, SetSat.
float lum(vec3 c) { return dot(c, vec3(0.3, 0.59, 0.11)); }
vec3 clipColor(vec3 c) {
  float l = lum(c), n = min(c.r, min(c.g, c.b)), x = max(c.r, max(c.g, c.b));
  if (n < 0.0) c = l + (c - l) * l / (l - n);
  if (x > 1.0) c = l + (c - l) * (1.0 - l) / (x - l);
  return c;
}
vec3 setLum(vec3 c, float l) { return clipColor(c + (l - lum(c))); }
float sat(vec3 c) { return max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b)); }
vec3 setSat(vec3 c, float s) {
  float n = min(c.r, min(c.g, c.b)), x = max(c.r, max(c.g, c.b));
  if (x <= n) return vec3(0.0);
  return (c - n) * s / (x - n);
}
vec3 blend(vec3 b, vec3 s) {
  if (mode == 1) return b * s;
  if (mode == 2) return b + s - b * s;
  if (mode == 3) return mix(s + 2.0 * b - 1.0 - s * (2.0 * b - 1.0), s * 2.0 * b, vec3(lessThanEqual(b, vec3(0.5))));
  if (mode == 4) return min(b, s);
  if (mode == 5) return max(b, s);
  if (mode == 6) return vec3(b.r == 0.0 ? 0.0 : s.r == 1.0 ? 1.0 : min(1.0, b.r / (1.0 - s.r)), b.g == 0.0 ? 0.0 : s.g == 1.0 ? 1.0 : min(1.0, b.g / (1.0 - s.g)), b.b == 0.0 ? 0.0 : s.b == 1.0 ? 1.0 : min(1.0, b.b / (1.0 - s.b)));
  if (mode == 7) return vec3(b.r == 1.0 ? 1.0 : s.r == 0.0 ? 0.0 : 1.0 - min(1.0, (1.0 - b.r) / s.r), b.g == 1.0 ? 1.0 : s.g == 0.0 ? 0.0 : 1.0 - min(1.0, (1.0 - b.g) / s.g), b.b == 1.0 ? 1.0 : s.b == 0.0 ? 0.0 : 1.0 - min(1.0, (1.0 - b.b) / s.b));
  if (mode == 8) return soft(b, s);
  if (mode == 9) return abs(b - s);
  if (mode == 10) return setLum(setSat(s, sat(b)), lum(b));   // hue
  if (mode == 11) return setLum(setSat(b, sat(s)), lum(b));   // saturation
  if (mode == 12) return setLum(s, lum(b));                   // color
  if (mode == 13) return setLum(b, lum(s));                   // luminosity
  return s;
}

void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  vec4 b = texelFetch(back, px, 0);
  vec2 at = vec2(float(px.x), height - 1.0 - float(px.y)) - origin;
  float a = 0.0;
  vec4 l = vec4(0.0);
  if (adj != 0) {
    // The adjusted copy of the backdrop (same alpha), shown with the layer's opacity and mask: normal blend.
    ivec3 i = ivec3(b.rgb * 255.0 + 0.5);
    vec3 v = vec3(i);
    if (adj == 1) {
      v = vec3(dot(rows[0], v), dot(rows[1], v), dot(rows[2], v)) + off * 255.0;
    } else if (adj == 2) {
      v = vec3(texelFetch(lut, ivec2(i.r, 0), 0).r, texelFetch(lut, ivec2(i.g, 0), 0).g, texelFetch(lut, ivec2(i.b, 0), 0).b) * 255.0;
    } else if (adj == 3) {
      v.r += strength * 40.0;
      v.b -= strength * 40.0;
    } else {
      float mx = max(v.r, max(v.g, v.b));
      float sat = mx == 0.0 ? 0.0 : (mx - min(v.r, min(v.g, v.b))) / mx;
      float grey = 0.299 * v.r + 0.587 * v.g + 0.114 * v.b;
      v = grey + (v - grey) * (1.0 + strength * (1.0 - sat));
    }
    l = vec4(clamp(floor(v + 0.5), 0.0, 255.0) / 255.0, b.a);
    a = b.a * opacity;
    if (hasMask == 1) a *= texelFetch(mask, ivec2(px.x, int(height) - 1 - px.y), 0).a;
  } else if (at.x >= 0.0 && at.y >= 0.0 && at.x < size.x && at.y < size.y) {
    ivec2 q = ivec2(at);
    l = texelFetch(layer, q, 0);
    a = l.a * opacity;
    if (hasMask == 1) a *= texelFetch(mask, q, 0).a;
  }
  float ao = a + b.a * (1.0 - a);
  if (ao <= 0.0) { color = vec4(0.0); return; }
  vec3 mixed = b.a > 0.0 ? (1.0 - b.a) * l.rgb + b.a * blend(b.rgb, l.rgb) : l.rgb;
  vec3 c = (a * mixed + (1.0 - a) * b.a * b.rgb) / ao;
  color = vec4(c, ao);
}`;

/** The canvas globalCompositeOperation names this compositor knows, with the shader's mode number. */
export const GL_BLEND_MODES = { "source-over": 0, multiply: 1, screen: 2, overlay: 3, darken: 4, lighten: 5, "color-dodge": 6, "color-burn": 7, "soft-light": 8, difference: 9, hue: 10, saturation: 11, color: 12, luminosity: 13 };

/**
 * A reusable WebGL2 layer compositor. Nothing is created until the first `compose`; when WebGL2 is missing or fails it
 * turns itself off for good and every `compose` answers null.
 * @param {() => HTMLCanvasElement | OffscreenCanvas} [makeCanvas]  where to draw (a test can pass its own)
 * @returns {{ compose: (w: number, h: number, items: object[]) => HTMLCanvasElement | OffscreenCanvas | null, ready: () => boolean }}
 */
export function createGlStack(makeCanvas = () => document.createElement("canvas")) {
  let off = false;
  let st = null;
  const lutBytes = new Uint8Array(256 * 4).fill(255);

  function setup() {
    const canvas = makeCanvas();
    const gl = canvas.getContext("webgl2", { premultipliedAlpha: false, preserveDrawingBuffer: true, antialias: false, depth: false, stencil: false });
    if (!gl) return null;
    canvas.addEventListener?.("webglcontextlost", () => { off = true; st = null; });
    const shader = (type, text) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, text);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || "shader");
      return s;
    };
    const prog = gl.createProgram();
    gl.attachShader(prog, shader(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || "link");
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const at = gl.getAttribLocation(prog, "p");
    gl.enableVertexAttribArray(at);
    gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
    const texture = () => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
      for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
      return t;
    };
    const u = (n) => gl.getUniformLocation(prog, n);
    // Two buffers that take turns being the backdrop and the target; units 0 backdrop, 1 layer, 2 mask.
    const ping = [0, 1].map(() => ({ tex: null, fbo: gl.createFramebuffer() }));
    gl.activeTexture(gl.TEXTURE0);
    for (const b of ping) b.tex = texture();
    gl.activeTexture(gl.TEXTURE1);
    const layer = texture();
    gl.activeTexture(gl.TEXTURE2);
    const mask = texture();
    gl.activeTexture(gl.TEXTURE3);
    const lut = texture();
    gl.uniform1i(u("lut"), 3);
    gl.uniform1i(u("back"), 0);
    gl.uniform1i(u("layer"), 1);
    gl.uniform1i(u("mask"), 2);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    return { gl, canvas, ping, layer, mask, lut, size: [0, 0], max: gl.getParameter(gl.MAX_TEXTURE_SIZE), loc: { adj: u("adj"), strength: u("strength"), rows: u("rows"), off: u("off"), hasMask: u("hasMask"), mode: u("mode"), opacity: u("opacity"), origin: u("origin"), size: u("size"), height: u("height") } };
  }

  /** True when an item cannot go through the shader (the caller then keeps the canvas path). */
  const badItem = (w, h) => (it) => {
    if (it.adj) {
      const m = it.adj.matrix, l = it.adj.luts, c = it.adj.color;
      const ok = c ? (c.kind === "warmth" || c.kind === "vibrance") : m ? m.rows?.length === 9 && m.offset?.length === 3 : l?.length === 3 && l.every((t) => t?.length === 256);
      return !ok || (it.mask && (it.mask.width !== w || it.mask.height !== h));
    }
    return !(it.blend in GL_BLEND_MODES) || !it.canvas.width || !it.canvas.height || (it.mask && (it.mask.width !== it.canvas.width || it.mask.height !== it.canvas.height));
  };

  /**
   * Compose the layers, bottom first, on the graphics card.
   * @param {number} w  the picture's width  @param {number} h  its height
   * @param {({canvas: CanvasImageSource & {width: number, height: number}, x: number, y: number, opacity: number, blend: string, mask?: (CanvasImageSource & {width: number, height: number}) | null} | {adj: {matrix?: {rows: number[], offset: number[]}, luts?: Uint8ClampedArray[]}, opacity: number, mask?: (CanvasImageSource & {width: number, height: number}) | null})[]} items
   *   the visible layers: pixels, place, opacity 0-1, canvas blend name, optional mask (alpha = how much shows, same size as the pixels);
   *   or an adjustment layer: `adj` = a colour matrix (adjust.js `adjMatrix`) or [red, green, blue] tables, its mask the picture's size
   * @returns {HTMLCanvasElement | OffscreenCanvas | null}  a shared canvas (draw it before the next call), or null = use the canvas path
   */
  function compose(w, h, items) {
    if (off || !items.length || !(w > 0) || !(h > 0)) return null;
    if (items.some(badItem(w, h))) return null;
    try {
      st ||= setup();
      if (!st) { off = true; return null; }
      const { gl, canvas, ping, loc, max } = st;
      if (gl.isContextLost() || w > max || h > max || items.some((it) => !it.adj && (it.canvas.width > max || it.canvas.height > max))) return null;
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      if (st.size[0] !== w || st.size[1] !== h) {
        gl.activeTexture(gl.TEXTURE0);
        for (const b of ping) {
          gl.bindTexture(gl.TEXTURE_2D, b.tex);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
          gl.bindFramebuffer(gl.FRAMEBUFFER, b.fbo);
          gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, b.tex, 0);
        }
        st.size = [w, h];
      }
      gl.viewport(0, 0, w, h);
      gl.uniform1f(loc.height, h);
      // Start from nothing: the first backdrop is cleared.
      gl.bindFramebuffer(gl.FRAMEBUFFER, ping[0].fbo);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      items.forEach((it, i) => {
        const last = i === items.length - 1;
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, ping[i % 2].tex);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, st.layer);
        if (!it.adj) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, it.canvas);
        // The mask's unit always holds the mask texture (never a buffer being drawn into).
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, st.mask);
        if (it.mask) {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, it.mask);
        }
        gl.uniform1i(loc.hasMask, it.mask ? 1 : 0);
        gl.uniform1i(loc.adj, it.adj ? (it.adj.color ? (it.adj.color.kind === "warmth" ? 3 : 4) : it.adj.matrix ? 1 : 2) : 0);
        if (it.adj?.color) gl.uniform1f(loc.strength, (Math.min(200, Math.max(0, Number(it.adj.color.amount) || 0)) - 100) / 100);
        if (it.adj?.matrix) {
          gl.uniform3fv(loc.rows, it.adj.matrix.rows);
          gl.uniform3fv(loc.off, it.adj.matrix.offset);
        } else if (it.adj?.luts) {
          for (let k = 0; k < 256; k++) for (let c = 0; c < 3; c++) lutBytes[k * 4 + c] = it.adj.luts[c][k];
          gl.activeTexture(gl.TEXTURE3);
          gl.bindTexture(gl.TEXTURE_2D, st.lut);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, lutBytes);
        }
        gl.uniform1i(loc.mode, it.adj ? 0 : GL_BLEND_MODES[it.blend]);
        gl.uniform1f(loc.opacity, Math.min(1, Math.max(0, Number(it.opacity) || 0)));
        gl.uniform2f(loc.origin, it.adj ? 0 : Math.round(it.x), it.adj ? 0 : Math.round(it.y));
        gl.uniform2f(loc.size, it.adj ? w : it.canvas.width, it.adj ? h : it.canvas.height);
        gl.bindFramebuffer(gl.FRAMEBUFFER, last ? null : ping[(i + 1) % 2].fbo);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      });
      return gl.getError() === gl.NO_ERROR ? canvas : null;
    } catch {
      off = true;
      st = null;
      return null;
    }
  }

  return { compose, ready: () => !off && !!st };
}

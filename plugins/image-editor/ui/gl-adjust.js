// WebGL2 path for the live adjustment layers that are lookup tables (Curves with its red / green / blue curves, Levels,
// Shadows, Highlights): the picture goes to the graphics card once and one small shader maps every pixel, instead of a
// JavaScript loop over getImageData. Everything else, and any page without WebGL2 (an old phone, a lost context, a
// picture larger than the card allows), keeps the canvas path: `apply` then answers null and the caller does it itself.
// The result is the same bytes as the canvas path for opaque pixels (checked in packages/core/src/image-gl.test.ts).

/* global document */
const VERT = `#version 300 es
in vec2 p;
out vec2 uv;
void main() {
  // Canvas rows go top to bottom, GL rows bottom to top: flip so the result reads back upright.
  uv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
uniform sampler2D src;
uniform sampler2D lut;
in vec2 uv;
out vec4 color;
void main() {
  vec4 c = texture(src, uv);
  ivec3 i = ivec3(c.rgb * 255.0 + 0.5);
  color = vec4(texelFetch(lut, ivec2(i.r, 0), 0).r, texelFetch(lut, ivec2(i.g, 0), 0).g, texelFetch(lut, ivec2(i.b, 0), 0).b, c.a);
}`;

/**
 * A reusable WebGL2 lookup-table runner. Nothing is created until the first `apply`; when WebGL2 is missing or fails
 * it turns itself off for good and every `apply` answers null.
 * @param {() => HTMLCanvasElement | OffscreenCanvas} [makeCanvas]  where to draw (a test can pass its own)
 * @returns {{ apply: (source: CanvasImageSource & {width: number, height: number}, lut: Uint8ClampedArray | Uint8ClampedArray[]) => HTMLCanvasElement | OffscreenCanvas | null, ready: () => boolean }}
 */
export function createGlLut(makeCanvas = () => document.createElement("canvas")) {
  let off = false;
  /** @type {null | {gl: WebGL2RenderingContext, canvas: HTMLCanvasElement | OffscreenCanvas, src: WebGLTexture, lut: WebGLTexture, max: number}} */
  let st = null;
  const lutBytes = new Uint8Array(256 * 4);

  function setup() {
    const canvas = makeCanvas();
    // Straight (not premultiplied) colour, like getImageData, and a buffer that stays readable for drawImage.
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
    // One triangle that covers the whole canvas.
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const at = gl.getAttribLocation(prog, "p");
    gl.enableVertexAttribArray(at);
    gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
    const texture = (unit) => {
      const t = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, t);
      for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
      for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
      return t;
    };
    const src = texture(0);
    const lut = texture(1);
    gl.uniform1i(gl.getUniformLocation(prog, "src"), 0);
    gl.uniform1i(gl.getUniformLocation(prog, "lut"), 1);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    return { gl, canvas, src, lut, max: gl.getParameter(gl.MAX_TEXTURE_SIZE) };
  }

  /**
   * Run the lookup table(s) over `source` on the graphics card.
   * @param {CanvasImageSource & {width: number, height: number}} source  e.g. the canvas of what is under the layer
   * @param {Uint8ClampedArray | Uint8ClampedArray[]} lut  one 256-entry table, or [red, green, blue] tables
   * @returns {HTMLCanvasElement | OffscreenCanvas | null}  a shared canvas (draw it before the next call), or null = use the canvas path
   */
  function apply(source, lut) {
    if (off || !source.width || !source.height) return null;
    try {
      st ||= setup();
      if (!st) { off = true; return null; }
      const { gl, canvas, max } = st;
      if (gl.isContextLost() || source.width > max || source.height > max) return null;
      const [lr, lg, lb] = Array.isArray(lut) ? lut : [lut, lut, lut];
      for (let i = 0; i < 256; i++) {
        lutBytes[i * 4] = lr[i];
        lutBytes[i * 4 + 1] = lg[i];
        lutBytes[i * 4 + 2] = lb[i];
        lutBytes[i * 4 + 3] = 255;
      }
      if (canvas.width !== source.width) canvas.width = source.width;
      if (canvas.height !== source.height) canvas.height = source.height;
      gl.viewport(0, 0, source.width, source.height);
      gl.activeTexture(gl.TEXTURE1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, lutBytes);
      gl.activeTexture(gl.TEXTURE0);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return gl.getError() === gl.NO_ERROR ? canvas : null;
    } catch {
      // A driver that cannot build the shader: the canvas path from now on.
      off = true;
      st = null;
      return null;
    }
  }

  return { apply, ready: () => !off && !!st };
}

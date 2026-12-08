// The video editor's player preview of the colour wheels and a .cube LUT, on the graphics card (a small WebGL shader).
// The same maths as the export (grade.js `value`, FFmpeg's lutrgb and lut3d), so the preview matches the exported file.
// Pure parts (`parseCube`, `params`, `lookup`) have no page and no clock, so a test runs them
// (packages/core/src/video-glgrade.test.ts). `create` needs a canvas; it returns `null` when WebGL is missing, and the
// editor then keeps the SVG filter (grade.js `table`) for the wheels, as before.
(function () {
  "use strict";

  /**
   * Packs a `.cube` 3D LUT into one 2D RGBA strip for a texture: `size` slices of `size` x `size` side by side
   * (width `size * size`, height `size`). Slice = blue, row = green, column = red. Values outside 0..1 are clamped.
   * The text must already pass `KGrade.checkCube`; rows beyond the expected count are ignored.
   * @param {string} text the .cube file's text
   * @returns {{size:number, data:Uint8Array}} the cube's edge length and the strip's RGBA bytes
   * @throws {Error} when there is no `LUT_3D_SIZE` or too few rows
   */
  function parseCube(text) {
    let size = 0;
    const rows = [];
    for (const raw of String(text).split(/\r?\n/)) {
      const line = raw.replace(/#.*$/, "").trim();
      if (!line) continue;
      const parts = line.split(/\s+/);
      if (parts[0] === "LUT_3D_SIZE") size = Number(parts[1]);
      else if (parts.length >= 3 && parts.slice(0, 3).every((v) => v !== "" && Number.isFinite(Number(v)))) rows.push(parts.slice(0, 3).map(Number));
    }
    if (!Number.isInteger(size) || size < 2 || size > 65) throw new Error("size");
    if (rows.length < size ** 3) throw new Error("rows");
    const data = new Uint8Array(size ** 3 * 4);
    // The file runs red fastest, then green, then blue.
    for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) {
      const src = rows[r + size * g + size * size * b];
      const at = (g * size * size + b * size + r) * 4;
      for (let k = 0; k < 3; k++) data[at + k] = Math.round(Math.min(1, Math.max(0, src[k])) * 255);
      data[at + 3] = 255;
    }
    return { size, data };
  }

  /**
   * The shader's numbers for a clip's grade: per channel lift (added), gain (multiplied) and power (the exponent),
   * the same as `KGrade.channel`. An untouched grade gives 0, 1, 1.
   * @param {object|undefined} grade a cleaned grade (`KGrade.clean`)
   * @returns {{lift:number[], gain:number[], power:number[]}}
   */
  function params(grade) {
    const out = { lift: [0, 0, 0], gain: [1, 1, 1], power: [1, 1, 1] };
    for (let c = 0; c < 3; c++) {
      const k = globalThis.KGrade.channel(grade ?? {}, c);
      out.lift[c] = k.lift; out.gain[c] = k.gain; out.power[c] = k.power;
    }
    return out;
  }

  /**
   * Looks a colour up in a packed LUT with trilinear blending, the way the shader does (the reference for the test).
   * @param {{size:number, data:Uint8Array}} lut from `parseCube`
   * @param {number[]} rgb three numbers between 0 and 1
   * @returns {number[]} the new red, green, blue between 0 and 1
   */
  function lookup(lut, rgb) {
    const n = lut.size, pos = rgb.map((v) => Math.min(1, Math.max(0, v)) * (n - 1));
    const lo = pos.map((v) => Math.min(n - 2, Math.floor(v))), f = pos.map((v, i) => v - lo[i]);
    const out = [0, 0, 0];
    for (let i = 0; i < 8; i++) {
      const dr = i & 1, dg = (i >> 1) & 1, db = (i >> 2) & 1;
      const w = (dr ? f[0] : 1 - f[0]) * (dg ? f[1] : 1 - f[1]) * (db ? f[2] : 1 - f[2]);
      const at = ((lo[1] + dg) * n * n + (lo[2] + db) * n + lo[0] + dr) * 4;
      for (let k = 0; k < 3; k++) out[k] += w * lut.data[at + k] / 255;
    }
    return out;
  }

  const VERT = "attribute vec2 p; varying vec2 uv; void main(){ uv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5); gl_Position = vec4(p, 0.0, 1.0); }";
  const FRAG = `precision highp float;
varying vec2 uv;
uniform sampler2D frame, lut;
uniform vec3 lift, gain, power;
uniform float size, useLut;
// Trilinear lookup in the strip: blue picks two slices, each read with the card's linear filter inside the slice.
vec3 cube(vec3 c) {
  float b = c.b * (size - 1.0), b0 = min(floor(b), size - 2.0), t = b - b0;
  float w = size * size, py = 0.5 / size;
  vec2 a = vec2((b0 * size + c.r * (size - 1.0) + 0.5) / w, c.g * (size - 1.0) / size + py);
  vec2 d = vec2(((b0 + 1.0) * size + c.r * (size - 1.0) + 0.5) / w, a.y);
  return mix(texture2D(lut, a).rgb, texture2D(lut, d).rgb, t);
}
void main() {
  vec3 x = texture2D(frame, uv).rgb;
  vec3 v = clamp(gain * (x + lift * (1.0 - x)), 0.0, 1.0);
  v = pow(v, power);
  if (useLut > 0.5) v = cube(clamp(v, 0.0, 1.0));
  gl_FragColor = vec4(v, 1.0);
}`;

  /**
   * Makes the shader on a canvas. Returns `null` when WebGL (or a 4096 px wide texture for a big LUT) is missing.
   * @param {HTMLCanvasElement} canvas the canvas that will show the graded picture
   * @returns {{draw: Function, setLut: Function, dispose: Function}|null}
   */
  function create(canvas) {
    const gl = canvas.getContext("webgl", { premultipliedAlpha: false, preserveDrawingBuffer: false });
    if (!gl) return null;
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null; };
    const vs = sh(gl.VERTEX_SHADER, VERT), fs = sh(gl.FRAGMENT_SHADER, FRAG);
    const prog = gl.createProgram();
    if (!vs || !fs) return null;
    gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "p");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const tex = () => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      return t;
    };
    const frameTex = tex(), lutTex = tex();
    const u = (n) => gl.getUniformLocation(prog, n);
    gl.uniform1i(u("frame"), 0);
    gl.uniform1i(u("lut"), 1);
    let lutSize = 0, lutOf = null;

    return {
      /**
       * Keeps one LUT for the next draws (`null` = none). The same parsed LUT object is only uploaded once.
       * @param {{size:number, data:Uint8Array}|null} lut from `parseCube`
       * @returns {boolean} false when the card cannot take a strip this wide
       */
      setLut(lut) {
        if (lut === lutOf) return true;
        if (lut && lut.size * lut.size > gl.getParameter(gl.MAX_TEXTURE_SIZE)) return false;
        lutOf = lut;
        lutSize = lut ? lut.size : 0;
        if (lut) {
          gl.activeTexture(gl.TEXTURE1);
          gl.bindTexture(gl.TEXTURE_2D, lutTex);
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, lut.size * lut.size, lut.size, 0, gl.RGBA, gl.UNSIGNED_BYTE, lut.data);
        }
        return true;
      },
      /**
       * Draws one picture (a playing video or a canvas) through the wheels and the LUT.
       * @param {HTMLVideoElement|HTMLCanvasElement} source what to grade
       * @param {{lift:number[], gain:number[], power:number[]}} k from `params`
       * @returns {boolean} false when the picture could not be read (not ready, or the browser refuses it)
       */
      draw(source, k) {
        const w = source.videoWidth || source.width, h = source.videoHeight || source.height;
        if (!w || !h) return false;
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
        gl.viewport(0, 0, w, h);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, frameTex);
        try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source); } catch { return false; }
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, lutTex);
        gl.uniform3fv(u("lift"), k.lift); gl.uniform3fv(u("gain"), k.gain); gl.uniform3fv(u("power"), k.power);
        gl.uniform1f(u("size"), lutSize || 2); gl.uniform1f(u("useLut"), lutSize ? 1 : 0);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        return true;
      },
      /** Frees the card's memory (the textures and the program). */
      dispose() { gl.deleteTexture(frameTex); gl.deleteTexture(lutTex); gl.deleteProgram(prog); },
    };
  }

  globalThis.KGL = { parseCube, params, lookup, create };
})();

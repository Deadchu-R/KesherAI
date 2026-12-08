/**
 * LUTs and lift / gamma / gain colour wheels for the video export. The page (plugins/video-editor/ui/grade.js) edits and
 * previews the wheels; a test keeps the two the same. Like DaVinci Resolve's colour page: a 3D LUT (.cube, the format
 * Resolve, Premiere, Photoshop and cameras all write) and three wheels that push the shadows (lift), the middle (gamma)
 * and the highlights (gain) toward a colour.
 *
 * Everything that reaches FFmpeg is rebuilt here from numbers (never the uploaded text), so a bad file cannot put
 * anything into a command or a filter.
 */

/** The biggest .cube text taken (characters): a 65-point LUT is about 6.5 million. */
export const MAX_CUBE_CHARS = 8_000_000;
/** The biggest and smallest LUT_3D_SIZE taken. */
const MAX_LUT_SIZE = 65;
const MIN_LUT_SIZE = 2;

/** A parsed 3D LUT: `data` holds `size`^3 rows of r, g, b (red changes fastest, as in the .cube format). */
export interface Cube {
  title: string;
  size: number;
  /** DOMAIN_MIN and DOMAIN_MAX (0,0,0 and 1,1,1 unless the file says otherwise). */
  min: [number, number, number];
  max: [number, number, number];
  data: Float32Array;
}

/**
 * Reads the text of a .cube file (Adobe / Resolve 3D LUT): `TITLE`, `LUT_3D_SIZE`, `DOMAIN_MIN`, `DOMAIN_MAX`,
 * `LUT_3D_INPUT_RANGE`, comments (`#`) and one `r g b` row per grid point.
 *
 * @param text - The file's text.
 * @returns The LUT.
 * @throws When it is too big, is a 1D LUT, or is not a complete, finite 3D LUT.
 */
export function parseCube(text: string): Cube {
  if (typeof text !== "string" || text.length > MAX_CUBE_CHARS) throw new Error("The LUT file is too big.");
  let title = "", size = 0;
  let min: [number, number, number] = [0, 0, 0], max: [number, number, number] = [1, 1, 1];
  const rows: number[] = [];
  const triple = (parts: string[]): [number, number, number] => {
    const v = parts.slice(0, 3).map(Number);
    if (v.length < 3 || v.some((n) => !Number.isFinite(n))) throw new Error("The LUT has a line that is not three numbers.");
    return [v[0]!, v[1]!, v[2]!];
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    const key = parts[0]!;
    if (key === "TITLE") title = line.slice(5).trim().replace(/^"|"$/g, "").slice(0, 80);
    else if (key === "LUT_1D_SIZE") throw new Error("Only 3D LUTs are supported (this one is 1D).");
    else if (key === "LUT_3D_SIZE") {
      size = Number(parts[1]);
      if (!Number.isInteger(size) || size < MIN_LUT_SIZE || size > MAX_LUT_SIZE) throw new Error(`The LUT size must be ${MIN_LUT_SIZE} to ${MAX_LUT_SIZE}.`);
    } else if (key === "DOMAIN_MIN") min = triple(parts.slice(1));
    else if (key === "DOMAIN_MAX") max = triple(parts.slice(1));
    else if (key === "LUT_3D_INPUT_RANGE") { const a = Number(parts[1]), b = Number(parts[2]); min = [a, a, a]; max = [b, b, b]; } else if (/^[A-Z_]+\d*$/.test(key)) continue; // other keywords (e.g. LUT_IN_VIDEO_RANGE)
    else {
      if (rows.length >= MAX_LUT_SIZE ** 3 * 3) throw new Error("The LUT has too many rows.");
      rows.push(...triple(parts));
    }
  }
  if (!size) throw new Error("The LUT has no LUT_3D_SIZE.");
  if (rows.length !== size ** 3 * 3) throw new Error(`A ${size}-point LUT needs ${size ** 3} rows.`);
  if ([...min, ...max].some((n) => !Number.isFinite(n)) || min.some((n, i) => n >= max[i]!)) throw new Error("The LUT's domain is not usable.");
  return { title, size, min, max, data: Float32Array.from(rows) };
}

/**
 * A clean .cube text from a parsed LUT (what FFmpeg's `lut3d` reads): numbers only, six decimals, no comments.
 *
 * @param cube - A parsed LUT.
 */
export function cubeText(cube: Cube): string {
  const head = [`LUT_3D_SIZE ${cube.size}`, `DOMAIN_MIN ${cube.min.join(" ")}`, `DOMAIN_MAX ${cube.max.join(" ")}`];
  const lines: string[] = [];
  for (let i = 0; i < cube.data.length; i += 3) lines.push(`${cube.data[i]!.toFixed(6)} ${cube.data[i + 1]!.toFixed(6)} ${cube.data[i + 2]!.toFixed(6)}`);
  return `${head.join("\n")}\n${lines.join("\n")}\n`;
}

/** The filter that applies a LUT file by its plain name (FFmpeg runs in the output's folder); put it after the other picture filters. */
export function lutFilter(name: string): string {
  if (!/^[\w.-]+\.cube$/.test(name)) throw new Error("The LUT file name must be plain.");
  return `,lut3d=file=${name}:interp=tetrahedral`;
}

/** One colour wheel's puck: a point in the unit disc (x right, y up); the middle is no change. */
export interface Wheel {
  x: number;
  y: number;
}

/** Lift (shadows), gamma (middle) and gain (highlights): one wheel each; a missing wheel is untouched. */
export interface Grade {
  lift?: Wheel;
  gamma?: Wheel;
  gain?: Wheel;
}

const WHEELS = ["lift", "gamma", "gain"] as const;
const r2 = (x: number): number => Math.round(x * 100) / 100;

/**
 * A safe grade from anything sent: finite numbers only, each puck kept inside the disc (longer ones are shortened),
 * rounded to hundredths, pucks in the middle dropped.
 *
 * @param given - Untrusted input.
 * @returns The cleaned grade, or `undefined` when nothing is left.
 */
export function cleanGrade(given: unknown): Grade | undefined {
  if (!given || typeof given !== "object") return undefined;
  const out: Grade = {};
  for (const n of WHEELS) {
    const w = (given as Record<string, { x?: unknown; y?: unknown } | undefined>)[n];
    const x = w?.x, y = w?.y;
    if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) continue;
    const len = Math.hypot(x, y), k = len > 1 ? 1 / len : 1;
    const p = { x: r2(x * k), y: r2(y * k) };
    if (p.x !== 0 || p.y !== 0) out[n] = p;
  }
  return Object.keys(out).length ? out : undefined;
}

/** How far a puck at the edge moves each channel: lift adds up to 0.25, gain scales by up to 1.5, gamma bends by up to 2^0.5. */
export const WHEEL_STRENGTH = { lift: 0.25, gamma: 0.5, gain: 0.5 } as const;

/**
 * The red, green and blue push of a puck: the three channels sit 120 degrees apart (red to the right), so a puck toward a
 * colour pushes that channel up and the others down, and the three always add up to zero (no brightness change).
 */
export function wheelRgb(w: Wheel): [number, number, number] {
  const s = Math.sqrt(3) / 2;
  return [w.x, -w.x / 2 + w.y * s, -w.x / 2 - w.y * s];
}

/** One channel's three numbers: lift added, gain multiplied, and the power the result is raised to. */
function channel(g: Grade, c: 0 | 1 | 2): { lift: number; gain: number; power: number } {
  const o = (n: (typeof WHEELS)[number]): number => (g[n] ? wheelRgb(g[n]!)[c] * WHEEL_STRENGTH[n] : 0);
  return { lift: o("lift"), gain: 1 + o("gain"), power: 2 ** -o("gamma") };
}

/**
 * The value of one channel after the grade, for an input between 0 and 1 (what the FFmpeg filter and the page's preview both compute):
 * `(gain * (x + lift * (1 - x))) ^ power`, kept between 0 and 1.
 */
export function gradeValue(g: Grade, c: 0 | 1 | 2, x: number): number {
  const k = channel(g, c);
  const v = Math.min(1, Math.max(0, k.gain * (x + k.lift * (1 - x))));
  return Math.min(1, Math.max(0, v ** k.power));
}

/**
 * The FFmpeg filter for a grade (`lutrgb`, one expression per channel), to put after the stretch's other picture filters.
 *
 * @param grade - A cleaned grade.
 * @returns `,lutrgb=...` (numbers and FFmpeg functions only), or an empty string when untouched.
 */
export function gradeFilter(grade?: Grade): string {
  if (!grade) return "";
  const part = (name: string, c: 0 | 1 | 2): string => {
    const k = channel(grade, c);
    return `${name}='clip(pow(clip(${k.gain.toFixed(4)}*(val/maxval+${k.lift.toFixed(4)}*(1-val/maxval)),0,1),${k.power.toFixed(4)}),0,1)*maxval'`;
  };
  return `,lutrgb=${part("r", 0)}:${part("g", 1)}:${part("b", 2)}`;
}

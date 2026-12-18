/**
 * "How it works" pages for student mode (task 14, inkworks-style: numbered parts, pause / step / slow motion, a cycle
 * chart to scrub, an orbit camera, no model files or video). This file holds the pure numbers of the first sample, a
 * four-stroke single-cylinder engine, so the page (apps/web `pages/study/HowItWorks.tsx`) only draws them and the
 * physics is tested on its own (how-it-works.test.ts).
 *
 * Angles are crank degrees over one full cycle, 0 to 720 (two turns of the crank): 0 is top dead centre at the start of
 * intake, 360 is top dead centre at the spark.
 */

/** One stroke of the cycle: its id, Hebrew and English names, and where it starts and ends (crank degrees). */
export interface EngineStroke {
  id: "intake" | "compression" | "power" | "exhaust";
  he: string;
  en: string;
  from: number;
  to: number;
}

export const ENGINE_STROKES: readonly EngineStroke[] = [
  { id: "intake", he: "יניקה", en: "Intake", from: 0, to: 180 },
  { id: "compression", he: "דחיסה", en: "Compression", from: 180, to: 360 },
  { id: "power", he: "עבודה (התפוצצות)", en: "Power", from: 360, to: 540 },
  { id: "exhaust", he: "פליטה", en: "Exhaust", from: 540, to: 720 },
];

/** The sizes of the sample engine (scene units): crank radius, connecting-rod length, bore, compression ratio. */
export const ENGINE = { crank: 0.5, rod: 1.6, bore: 1.1, ratio: 9 } as const;

/** The numbered parts, in label order, with a one-line explanation in each language. */
export const ENGINE_PARTS: ReadonlyArray<{ id: string; he: string; en: string; heWhat: string; enWhat: string }> = [
  { id: "piston", he: "בוכנה", en: "Piston", heWhat: "נעה למעלה ולמטה בתוך הצילינדר; הלחץ של הגז דוחף אותה בשלב העבודה.", enWhat: "Slides up and down in the cylinder; the burning gas pushes it down in the power stroke." },
  { id: "rod", he: "טלטל", en: "Connecting rod", heWhat: "מחבר את הבוכנה לגל הארכובה והופך תנועה ישרה לסיבוב.", enWhat: "Joins the piston to the crankshaft and turns the straight motion into rotation." },
  { id: "crank", he: "גל ארכובה", en: "Crankshaft", heWhat: "מסתובב פעמיים בכל מחזור; התנופה שלו מחזירה את הבוכנה בשלבים האחרים.", enWhat: "Turns twice per cycle; its momentum carries the piston through the other strokes." },
  { id: "intake", he: "שסתום יניקה", en: "Intake valve", heWhat: "נפתח בשלב היניקה ומכניס תערובת של אוויר ודלק.", enWhat: "Opens in the intake stroke to let the air and fuel mixture in." },
  { id: "exhaust", he: "שסתום פליטה", en: "Exhaust valve", heWhat: "נפתח בשלב הפליטה ומוציא את הגזים השרופים.", enWhat: "Opens in the exhaust stroke to push the burnt gas out." },
  { id: "spark", he: "מצת", en: "Spark plug", heWhat: "נותן ניצוץ בסוף הדחיסה, והתערובת נשרפת.", enWhat: "Sparks at the end of compression and the mixture burns." },
  { id: "cylinder", he: "צילינדר", en: "Cylinder", heWhat: "התא שבו הגז נדחס ונשרף.", enWhat: "The chamber where the gas is squeezed and burned." },
];

/** Wraps any angle into 0 ≤ a < 720. */
export function cycleAngle(deg: number): number {
  const a = deg % 720;
  return a < 0 ? a + 720 : a;
}

/** The stroke at a crank angle. */
export function strokeAt(deg: number): EngineStroke {
  const a = cycleAngle(deg);
  return ENGINE_STROKES.find((s) => a >= s.from && a < s.to) ?? ENGINE_STROKES[0]!;
}

/**
 * Piston height above the crank centre (slider-crank): r·cos θ + √(l² − r²·sin² θ). Highest (r + l) at 0 and 360,
 * lowest (l − r) at 180 and 540.
 */
export function pistonHeight(deg: number, r: number = ENGINE.crank, l: number = ENGINE.rod): number {
  const t = (cycleAngle(deg) * Math.PI) / 180;
  const s = r * Math.sin(t);
  return r * Math.cos(t) + Math.sqrt(l * l - s * s);
}

/** How far each valve is open, 0 (shut) to 1 (fully open): a smooth lift inside its own stroke. */
export function valveLift(deg: number): { intake: number; exhaust: number } {
  const a = cycleAngle(deg);
  const lift = (from: number) => (a >= from && a < from + 180 ? Math.sin(((a - from) / 180) * Math.PI) : 0);
  return { intake: lift(0), exhaust: lift(540) };
}

/** True for a short moment after top dead centre at the end of compression, when the plug fires. */
export function sparkOn(deg: number): boolean {
  const a = cycleAngle(deg);
  return a >= 352 && a < 376;
}

/**
 * The gas volume as a share of the largest (1 at bottom dead centre, 1/ratio at top dead centre), from the piston
 * height.
 */
export function cylinderVolume(deg: number): number {
  const top = ENGINE.crank + ENGINE.rod;
  const sweep = 2 * ENGINE.crank;
  const clearance = sweep / (ENGINE.ratio - 1);
  return (clearance + (top - pistonHeight(deg))) / (clearance + sweep);
}

/**
 * Cylinder pressure in atmospheres (a teaching curve, not a measured one): about 1 while it breathes in, polytropic
 * compression (n = 1.3) up to the spark, a burn that peaks just after top dead centre and polytropic expansion, then
 * a little above 1 while it pushes the exhaust out.
 */
export function cylinderPressure(deg: number): number {
  const a = cycleAngle(deg);
  const v = cylinderVolume(a);
  const n = 1.3;
  if (a < 180) return 0.95;
  if (a < 360) return Math.pow(1 / v, n);
  if (a < 540) {
    const compressed = Math.pow(ENGINE.ratio, n);
    const burn = Math.min(1, (a - 352) / 16);
    const peak = compressed * (1 + 2.2 * burn);
    return Math.max(1.2, peak * Math.pow(1 / ENGINE.ratio / v, n));
  }
  return 1.1;
}

/** The chart's points: `count` evenly spaced angles over the cycle with their pressure. */
export function pressureCurve(count = 145): Array<{ deg: number; p: number }> {
  const out: Array<{ deg: number; p: number }> = [];
  for (let i = 0; i < count; i++) {
    const deg = (720 * i) / (count - 1);
    out.push({ deg, p: cylinderPressure(deg) });
  }
  return out;
}

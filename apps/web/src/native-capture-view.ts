/**
 * The words and numbers of "Faster capture (experimental)" in Settings > Computer > Remote control (NativeCaptureSection):
 * the state line, the measurement table and the verdict, in Hebrew and English. No React and no network, so the wording
 * is tested on its own. The shapes are what `GET /api/remote-desktop/native` answers (packages/core
 * native-capture-switch.ts and capture-measure.ts).
 */
import type { Tone } from "./ui/Rows";

/** What the switch is doing (see the server's `NativeState`). */
export type NativeState = "off" | "on" | "fallback" | "unavailable";

/** The numbers of one path. */
export interface PathNumbers {
  frames: number;
  fps: number;
  p50Ms: number;
  p95Ms: number;
  kbps: number;
  cpuPct: number;
}

/** One saved measurement. */
export interface Measure {
  at: string;
  seconds: number;
  platform: string;
  capture?: string;
  encoder?: string;
  native?: PathNumbers;
  nativeReason?: string;
  jpeg: PathNumbers;
  gpuEncodePct?: number;
  verdict: "native-better" | "similar" | "native-worse" | "no-native" | "no-data";
  notes: Array<"idle-native" | "no-native" | "native-stopped" | "gpu-na">;
}

/** The page's whole answer. */
export interface NativeView {
  enabled: boolean;
  forcedByEnv: boolean;
  state: NativeState;
  reason?: string;
  capture?: string;
  encoder?: string;
  job: { state: "idle" } | { state: "running"; phase: "native" | "jpeg" | "starting"; startedAt: number; seconds: number } | { state: "failed"; error: string };
  measures: Measure[];
}

/**
 * The one-line state under the switch: a word for the state (never colour alone) and the reason when there is one.
 *
 * @param v - The page's answer.
 * @param he - Hebrew.
 */
export function nativeStateLine(v: Pick<NativeView, "state" | "reason" | "encoder">, he: boolean): { text: string; tone: Tone } {
  const why = v.reason ? ` (${v.reason})` : "";
  switch (v.state) {
    case "on":
      return { text: he ? `פעיל: קליטה בכרטיס המסך${v.encoder ? ` · ${v.encoder}` : ""}` : `In use: graphics-card capture${v.encoder ? ` · ${v.encoder}` : ""}`, tone: "good" };
    case "fallback":
      return { text: he ? `חזר ל-JPEG אחרי 3 כשלונות${why}` : `Went back to JPEG after 3 failures${why}`, tone: "warn" };
    case "unavailable":
      return { text: he ? `לא זמין במחשב הזה, נשאר JPEG${why}` : `Not available on this computer, staying on JPEG${why}`, tone: "warn" };
    default:
      return { text: he ? "כבוי: JPEG" : "Off: JPEG", tone: "muted" };
  }
}

/** One line of the table: what, native, JPEG. */
export interface MeasureRow {
  label: string;
  native: string;
  jpeg: string;
}

/**
 * The table of one measurement (native next to JPEG; "-" where a number does not exist).
 *
 * @param m - The measurement.
 * @param he - Hebrew.
 */
export function measureRows(m: Measure, he: boolean): MeasureRow[] {
  const n = m.native;
  const dash = "-";
  const num = (x: number | undefined, unit = "") => (x === undefined ? dash : `${x}${unit}`);
  return [
    { label: he ? "זמן תמונה (חציון)" : "Frame time (p50)", native: num(n?.p50Ms, " ms"), jpeg: num(m.jpeg.p50Ms, " ms") },
    { label: he ? "זמן תמונה (p95)" : "Frame time (p95)", native: num(n?.p95Ms, " ms"), jpeg: num(m.jpeg.p95Ms, " ms") },
    { label: he ? "תמונות בשנייה" : "Pictures per second", native: num(n?.fps), jpeg: num(m.jpeg.fps) },
    { label: he ? "מעבד (CPU)" : "CPU", native: num(n?.cpuPct, " %"), jpeg: num(m.jpeg.cpuPct, " %") },
    { label: he ? "כרטיס מסך: קידוד וידאו" : "GPU video encode", native: n ? num(m.gpuEncodePct, " %") : dash, jpeg: dash },
    { label: he ? "קצב נתונים" : "Data rate", native: num(n?.kbps, " kbps"), jpeg: num(m.jpeg.kbps, " kbps") },
  ];
}

/**
 * The verdict sentence of a measurement.
 *
 * @param v - The measurement's verdict.
 * @param he - Hebrew.
 */
export function verdictText(v: Measure["verdict"], he: boolean): string {
  const t: Record<Measure["verdict"], [string, string]> = {
    "native-better": ["הקליטה המהירה טובה יותר מ-JPEG.", "Faster capture is better than JPEG."],
    similar: ["אין הבדל משמעותי.", "No clear difference."],
    "native-worse": ["הקליטה המהירה גרועה מ-JPEG: כדאי להשאיר כבוי ולשלוח את המספרים.", "Faster capture is worse than JPEG: keep it off and send the numbers."],
    "no-native": ["הקליטה המהירה לא רצה, אז אין השוואה.", "Faster capture did not run, so there is nothing to compare."],
    "no-data": ["אין מספיק תמונות להשוואה: המסך צריך להשתנות בזמן המדידה.", "Not enough pictures to compare: the screen has to change while it measures."],
  };
  return t[v][he ? 0 : 1];
}

/**
 * The notes a measurement carries, as sentences.
 *
 * @param m - The measurement.
 * @param he - Hebrew.
 */
export function measureNotes(m: Measure, he: boolean): string[] {
  const out: string[] = [];
  for (const n of m.notes) {
    if (n === "idle-native") out.push(he ? "המסך כמעט לא השתנה, ולכן יש מעט תמונות. חזור על המדידה וגלול דף." : "The screen hardly changed, so there are few pictures. Measure again and scroll a page.");
    else if (n === "native-stopped") out.push(he ? "הקליטה המהירה נעצרה באמצע (כשלונות רצופים)." : "Faster capture stopped half way (failures in a row).");
    else if (n === "gpu-na") out.push(he ? "אין קריאה של עומס הקידוד בכרטיס המסך (רק ב-Windows)." : "The card's encoder load could not be read (Windows only).");
    else if (n === "no-native" && m.nativeReason) out.push(he ? `הקליטה המהירה לא רצה: ${m.nativeReason}` : `Faster capture did not run: ${m.nativeReason}`);
  }
  return out;
}

/**
 * How far a running measurement is (0..100), from its start time: two phases of `seconds` each.
 *
 * @param job - The running job.
 * @param now - The clock (ms).
 */
export function measureProgress(job: { startedAt: number; seconds: number }, now: number): number {
  const total = Math.max(1, job.seconds * 2 * 1000);
  return Math.max(0, Math.min(99, Math.round(((now - job.startedAt) / total) * 100)));
}

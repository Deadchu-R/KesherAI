/**
 * The remote capture measurement (docs/REMOTE_CAPTURE.md, "How Roee measures"), run by KesherAI itself so nobody types
 * a command: the same capture code the phone's live view uses, native (GPU H.264) first, then JPEG, each for a few
 * seconds back to back, with the numbers the live socket's `stats` give (frame time p50/p95, fps, CPU %, kbps) plus the
 * graphics card's "Video Encode" use on Windows. The last results are kept in one small file in KesherAI's data folder
 * (numbers and a time only: no pictures, no paths, no names).
 *
 * What it measures is the PC's side (capture and encode), not the Wi-Fi: glass-to-glass time still needs the phone. The
 * steps are passed in, so everything here is tested with fakes on any platform.
 */
import { execFile } from "node:child_process";
import { readFile, rename, writeFile } from "node:fs/promises";
import { CaptureMeter, type CaptureSummary } from "./capture-meter.js";

/** The numbers of one path over the run. */
export interface PathNumbers extends CaptureSummary {
  /** Pictures counted (a still screen sends few: native sends only what changed). */
  frames: number;
}

/** What the measurement noticed, as codes the page words in the owner's language. */
export type MeasureNote = "idle-native" | "no-native" | "native-stopped" | "gpu-na";

/** The comparison of native with JPEG. */
export type MeasureVerdict = "native-better" | "similar" | "native-worse" | "no-native" | "no-data";

/** One finished measurement. */
export interface MeasureResult {
  /** ISO time it finished. */
  at: string;
  /** Seconds each path ran. */
  seconds: number;
  /** `process.platform`. */
  platform: string;
  /** What the native probe found (capture API and encoder), when native ran. */
  capture?: string;
  encoder?: string;
  native?: PathNumbers;
  /** Why native did not run (no addon, no hardware encoder, dropped to JPEG), when it did not. */
  nativeReason?: string;
  jpeg: PathNumbers;
  /** The card's Video Encode use during the native run, in % (Windows only). */
  gpuEncodePct?: number;
  verdict: MeasureVerdict;
  notes: MeasureNote[];
}

/** Longest and default run of one path, in seconds. */
export const MEASURE_MAX_SECONDS = 30;
export const MEASURE_DEFAULT_SECONDS = 10;

/** Fewest native pictures for the numbers to mean anything (a still screen sends almost none). */
const MIN_NATIVE_FRAMES = 5;

/** What one run needs from outside. */
export interface MeasureDeps {
  /** Seconds each path runs (clamped to 1..{@link MEASURE_MAX_SECONDS}). */
  seconds: number;
  /** `process.platform`. */
  platform: string;
  /**
   * One native step: the picture's size in bytes, `null` when the screen did not change, `undefined` when native cannot
   * serve it. Absent: native is off or not available, only JPEG is measured.
   */
  nativeStep?: () => number | null | undefined;
  /** Why native could not run (shown with the result); set when `nativeStep` is absent. */
  nativeReason?: string;
  /** What the native probe found. */
  info?: { capture?: string; encoder?: string };
  /** One JPEG picture of the same monitor: its size in bytes (throws when the screen cannot be captured). */
  jpegStep: () => Promise<number>;
  /** The graphics card's Video Encode use, sampled once during the native run. */
  gpuEncodePct?: () => Promise<number | undefined>;
  /** The phase that starts now (for the page's progress). */
  onPhase?: (phase: "native" | "jpeg") => void;
  /** The clock in ms and a pause (a test moves them). */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** This process's CPU time in µs (a test gives its own). */
  cpuUs?: () => number;
}

/** Failures in a row that end a path early. */
const STEP_FAILS = 3;

/**
 * Runs one path for `ms`, recording each picture the way the live view's meter does.
 *
 * @returns The numbers, and whether the path gave up (steps kept failing).
 */
async function runPath(step: () => Promise<number | null | undefined>, ms: number, now: () => number, sleep: (ms: number) => Promise<void>, cpuUs: (() => number) | undefined): Promise<{ numbers: PathNumbers; stopped: boolean }> {
  const meter = new CaptureMeter(ms + 1000, cpuUs);
  let frames = 0;
  let fails = 0;
  let stopped = false;
  const end = now() + ms;
  while (now() < end) {
    const t0 = now();
    let size: number | null | undefined;
    try {
      size = await step();
    } catch {
      size = undefined;
    }
    if (size === undefined) {
      if (++fails >= STEP_FAILS) {
        stopped = true;
        break;
      }
    } else {
      fails = 0;
      if (size !== null) {
        frames++;
        meter.record(now(), now() - t0, size);
      }
    }
    await sleep(0); // lets the server answer other requests between pictures
  }
  return { numbers: { frames, ...meter.summary() }, stopped };
}

/**
 * Compares native with JPEG on four numbers (frame time, fps, CPU, kbps); a number counts when it differs by more than
 * 10 %. Native is "better" when it wins more of them than it loses and wins at least two.
 *
 * @param native - Native's numbers, or undefined when it did not run.
 * @param jpeg - JPEG's numbers.
 */
export function compareRuns(native: PathNumbers | undefined, jpeg: PathNumbers): MeasureVerdict {
  if (!native) return "no-native";
  if (native.frames < MIN_NATIVE_FRAMES || jpeg.frames < 2) return "no-data";
  let better = 0;
  let worse = 0;
  const judge = (n: number, j: number, lowerIsBetter: boolean) => {
    if (j === 0 && n === 0) return;
    const base = Math.max(Math.abs(j), 1e-9);
    const diff = ((lowerIsBetter ? j - n : n - j) / base);
    if (diff > 0.1) better++;
    else if (diff < -0.1) worse++;
  };
  judge(native.p50Ms, jpeg.p50Ms, true);
  judge(native.fps, jpeg.fps, false);
  judge(native.cpuPct, jpeg.cpuPct, true);
  judge(native.kbps, jpeg.kbps, true);
  if (better >= 2 && better > worse) return "native-better";
  if (worse >= 2 && worse > better) return "native-worse";
  return "similar";
}

/**
 * Runs the measurement: native (when it can), then JPEG.
 *
 * @param d - The steps and the clock.
 * @returns The result (not saved here).
 * @throws When JPEG cannot capture the screen at all.
 */
export async function runMeasure(d: MeasureDeps): Promise<MeasureResult> {
  const seconds = Math.max(1, Math.min(MEASURE_MAX_SECONDS, Math.round(d.seconds) || MEASURE_DEFAULT_SECONDS));
  const ms = seconds * 1000;
  const now = d.now ?? Date.now;
  const sleep = d.sleep ?? ((t: number) => new Promise<void>((r) => setTimeout(r, t)));
  const notes: MeasureNote[] = [];
  let native: PathNumbers | undefined;
  let gpuEncodePct: number | undefined;
  if (d.nativeStep) {
    d.onPhase?.("native");
    // The card's encoder load is read once, half way, while pictures flow.
    const gpu = d.gpuEncodePct ? sleep(ms * 0.4).then(() => d.gpuEncodePct!()).catch(() => undefined) : undefined;
    const r = await runPath(async () => d.nativeStep!(), ms, now, sleep, d.cpuUs);
    native = r.numbers;
    if (r.stopped) notes.push("native-stopped");
    else if (native.frames < MIN_NATIVE_FRAMES) notes.push("idle-native");
    gpuEncodePct = await gpu;
    if (d.gpuEncodePct && gpuEncodePct === undefined) notes.push("gpu-na");
  } else notes.push("no-native");
  d.onPhase?.("jpeg");
  const j = await runPath(() => d.jpegStep(), ms, now, sleep, d.cpuUs);
  if (j.stopped && j.numbers.frames === 0) throw new Error("the screen could not be captured");
  const result: MeasureResult = {
    at: new Date(now()).toISOString(),
    seconds,
    platform: d.platform,
    ...(native && d.info?.capture ? { capture: d.info.capture } : {}),
    ...(native && d.info?.encoder ? { encoder: d.info.encoder } : {}),
    ...(native ? { native } : {}),
    ...(!native && d.nativeReason ? { nativeReason: d.nativeReason.slice(0, 120) } : {}),
    jpeg: j.numbers,
    ...(gpuEncodePct !== undefined ? { gpuEncodePct } : {}),
    verdict: compareRuns(native, j.numbers),
    notes,
  };
  return result;
}

/**
 * Reads the graphics card's Video Encode use from the output of Windows' `typeperf` for
 * `\GPU Engine(*engtype_VideoEncode)\Utilization Percentage`: the counters of this process (`pid_<pid>_`), summed per
 * sample and averaged over the samples.
 *
 * @param csv - `typeperf`'s CSV text.
 * @param pid - This process's id.
 * @returns The percentage (0..100), or undefined when no Video Encode counter was in the output.
 */
export function parseGpuEncode(csv: string, pid: number): number | undefined {
  const lines = csv.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('"'));
  if (lines.length < 2) return undefined;
  const cells = (l: string) => l.slice(1, -1).split('","');
  const head = cells(lines[0]!);
  const cols: number[] = [];
  let anyEncode = false;
  head.forEach((h, i) => {
    if (i === 0 || !/engtype_VideoEncode/i.test(h)) return;
    anyEncode = true;
    if (h.includes(`pid_${pid}_`)) cols.push(i);
  });
  if (!anyEncode) return undefined;
  const rows = lines.slice(1).map(cells).filter((r) => /^\d/.test(r[0] ?? ""));
  if (!rows.length) return undefined;
  const sums = rows.map((r) => cols.reduce((s, i) => s + (Number.parseFloat(r[i] ?? "") || 0), 0));
  const mean = sums.reduce((a, b) => a + b, 0) / sums.length;
  return Math.round(Math.min(100, Math.max(0, mean)) * 10) / 10;
}

/**
 * This process's Video Encode use on Windows (two one-second samples of `typeperf`); undefined elsewhere or when the
 * counter is not there (an older driver).
 *
 * @param exec - Runs a program and gives its output (a test gives its own).
 * @param platform - `process.platform`.
 * @param pid - This process's id.
 */
export async function readGpuEncodePct(
  exec: (cmd: string, args: string[]) => Promise<string> = (cmd, args) => new Promise((res, rej) => execFile(cmd, args, { timeout: 8000, windowsHide: true }, (e, out) => (e ? rej(e) : res(out)))),
  platform: string = process.platform,
  pid: number = process.pid,
): Promise<number | undefined> {
  if (platform !== "win32") return undefined;
  try {
    return parseGpuEncode(await exec("typeperf", ["\\GPU Engine(*engtype_VideoEncode)\\Utilization Percentage", "-sc", "2"]), pid);
  } catch {
    return undefined;
  }
}

/** How many past results the file keeps. */
const KEEP = 5;

/**
 * Reads the saved results (newest last). A missing, damaged or foreign file gives none.
 *
 * @param file - The results file in KesherAI's data folder.
 */
export async function loadMeasures(file: string): Promise<MeasureResult[]> {
  try {
    const raw = JSON.parse(await readFile(file, "utf8")) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter(isResult).slice(-KEEP);
  } catch {
    return [];
  }
}

function isNums(x: unknown): x is PathNumbers {
  if (!x || typeof x !== "object") return false;
  const o = x as Record<string, unknown>;
  return ["frames", "fps", "p50Ms", "p95Ms", "kbps", "cpuPct"].every((k) => typeof o[k] === "number" && Number.isFinite(o[k]));
}

function isResult(x: unknown): x is MeasureResult {
  if (!x || typeof x !== "object") return false;
  const o = x as Record<string, unknown>;
  return typeof o.at === "string" && typeof o.seconds === "number" && typeof o.verdict === "string" && isNums(o.jpeg) && (o.native === undefined || isNums(o.native)) && Array.isArray(o.notes);
}

/**
 * Adds a result to the file (the last {@link KEEP} stay); written to a temporary name and renamed, so a crash never
 * leaves half a file.
 *
 * @param file - The results file.
 * @param r - The new result.
 * @returns The results now saved.
 */
export async function saveMeasure(file: string, r: MeasureResult): Promise<MeasureResult[]> {
  const all = [...(await loadMeasures(file)), r].slice(-KEEP);
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify(all), "utf8");
  await rename(tmp, file);
  return all;
}

/** The state of the one measurement that may run at a time. */
export type MeasureJobView = { state: "idle" } | { state: "running"; phase: "native" | "jpeg" | "starting"; startedAt: number; seconds: number } | { state: "failed"; error: string };

/** Runs one measurement at a time and tells how it is going. */
export class MeasureJob {
  private view: MeasureJobView = { state: "idle" };

  /** The state now. */
  get(): MeasureJobView {
    return this.view;
  }

  /** Whether one is running. */
  get running(): boolean {
    return this.view.state === "running";
  }

  /**
   * Starts a run in the background.
   *
   * @param seconds - Seconds each path runs.
   * @param run - Does the run, reporting its phase; its result is passed to `done`.
   * @param done - Gets the finished result (saves it).
   * @returns false when one is already running.
   */
  start(seconds: number, run: (onPhase: (p: "native" | "jpeg") => void) => Promise<MeasureResult>, done: (r: MeasureResult) => Promise<void>, now: () => number = Date.now): boolean {
    if (this.running) return false;
    this.view = { state: "running", phase: "starting", startedAt: now(), seconds };
    const started = this.view.startedAt;
    void run((phase) => {
      if (this.view.state === "running") this.view = { state: "running", phase, startedAt: started, seconds };
    })
      .then(done)
      .then(() => {
        this.view = { state: "idle" };
      })
      .catch((err: unknown) => {
        this.view = { state: "failed", error: String((err as Error)?.message ?? err).slice(0, 160) };
      });
    return true;
  }
}

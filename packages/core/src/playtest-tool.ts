/**
 * The chat tool `playtest_receipts` (WORK_LIST GE-1, part E2): feeds the playtest detectors (STUCK, FALL_THROUGH, CLIP,
 * SHADER_ERROR, FPS_DROP) from a play run given as input (a position stream and engine log lines, as arrays or as a
 * JSON file inside the chat's folder), saves one receipt per anomaly and returns the receipt cards.
 *
 * It never starts an engine or a game: the run is data that a Unity or Unreal run wrote earlier.
 */
import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import type { AgentTool, ToolOutput } from "@kesher/agent";
import type { TestLine } from "./blueprint-test.js";
import {
  buildReceipt,
  detectAnomalies,
  receiptToolOutput,
  saveReceipt,
  type PositionSample,
} from "./playtest-receipt.js";

/** What the tool needs from its surroundings. */
export interface PlaytestToolDeps {
  /** Root data folder; receipts go to `<data>/playtest-receipts/...`. */
  dataDir: string;
  /** The chat's working folder, where a run file given by path must be. */
  workDir: () => string;
}

/** A play run: the stream and the log lines. */
export interface PlaytestRun {
  samples: PositionSample[];
  logs: TestLine[];
}

/** True for a plain object. */
function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** True for a finite number. */
function num(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

/**
 * Checks and cleans position samples from untrusted input.
 *
 * @param raw - Anything.
 * @returns The valid samples, in time order.
 * @throws When `raw` is not an array.
 */
export function parseSamples(raw: unknown): PositionSample[] {
  if (!Array.isArray(raw)) throw new Error("samples must be an array");
  const out: PositionSample[] = [];
  for (const s of raw) {
    if (!isObject(s) || !num(s.t_ms) || !isObject(s.position)) continue;
    const p = s.position;
    if (!num(p.x) || !num(p.y) || !num(p.z)) continue;
    const sample: PositionSample = { t_ms: s.t_ms, position: { x: p.x, y: p.y, z: p.z } };
    const v = s.velocity;
    if (isObject(v) && num(v.x) && num(v.y) && num(v.z)) sample.velocity = { x: v.x, y: v.y, z: v.z };
    if (num(s.fps)) sample.fps = s.fps;
    out.push(sample);
  }
  return out.sort((a, b) => a.t_ms - b.t_ms);
}

/**
 * Checks and cleans log lines from untrusted input. Unknown kinds count as `log`.
 *
 * @param raw - Anything (missing means no logs).
 * @returns The valid log lines.
 */
export function parseLogs(raw: unknown): TestLine[] {
  if (!Array.isArray(raw)) return [];
  const out: TestLine[] = [];
  for (const l of raw) {
    if (!isObject(l) || typeof l.text !== "string") continue;
    const kind = l.kind === "warning" || l.kind === "error" ? l.kind : "log";
    out.push({ kind, category: typeof l.category === "string" ? l.category : "", text: l.text });
  }
  return out;
}

/**
 * Reads a run file (`{ samples, logs }`) from inside the chat's folder.
 *
 * @param workDir - The chat's folder.
 * @param file - Path relative to it.
 * @throws When the path leaves the folder or the JSON is bad.
 */
export async function readRunFile(workDir: string, file: string): Promise<PlaytestRun> {
  const full = resolve(workDir, file);
  const rel = relative(resolve(workDir), full);
  if (rel.startsWith("..") || isAbsolute(rel)) throw new Error("run_file must be inside the chat's folder");
  const data: unknown = JSON.parse(await readFile(full, "utf-8"));
  if (!isObject(data)) throw new Error("run file must be a JSON object with samples and logs");
  return { samples: parseSamples(data.samples), logs: parseLogs(data.logs) };
}

/**
 * Runs the detectors over a run and saves a receipt for each anomaly.
 *
 * @param deps - Data folder.
 * @param run - The play run.
 * @param meta - Engine, project and scene names.
 * @returns One chat output per saved receipt, and the file paths written.
 */
export async function saveRunReceipts(
  deps: Pick<PlaytestToolDeps, "dataDir">,
  run: PlaytestRun,
  meta: { engine: "unity" | "unreal"; project: string; scene: string },
): Promise<{ outputs: ToolOutput[]; files: string[] }> {
  const { anomalies } = detectAnomalies(run.samples, run.logs);
  const last = run.samples[run.samples.length - 1];
  const totalSeconds = last ? last.t_ms / 1000 : 0;
  const outputs: ToolOutput[] = [];
  const files: string[] = [];
  for (const a of anomalies) {
    const sample = run.samples[a.sampleIndex];
    if (!sample) continue;
    const receipt = buildReceipt(a, sample, meta.engine, meta.project, meta.scene, run.logs, "", totalSeconds, "imported-run");
    files.push(await saveReceipt(deps.dataDir, meta.project, receipt));
    outputs.push(receiptToolOutput(receipt));
  }
  return { outputs, files };
}

/**
 * The chat tool.
 *
 * @param deps - Data folder and chat folder.
 */
export function playtestTools(deps: PlaytestToolDeps): AgentTool[] {
  return [
    {
      risk: "write",
      spec: {
        name: "playtest_receipts",
        description:
          "Finds bugs in a finished play run (Unity or Unreal) and saves a bug receipt for each: STUCK, FALL_THROUGH, CLIP, SHADER_ERROR, FPS_DROP. " +
          "Give the run as `samples` (t_ms, position {x,y,z}, optional velocity and fps) and `logs` (kind, category, text), or as `run_file`: a JSON file with both, inside the chat's folder. It does not start the engine or the game.",
        inputSchema: {
          type: "object",
          properties: {
            project: { type: "string", description: "Project name (no path)." },
            scene: { type: "string", description: "Scene or level name." },
            engine: { type: "string", enum: ["unity", "unreal"] },
            samples: { type: "array", items: { type: "object" }, description: "The position stream." },
            logs: { type: "array", items: { type: "object" }, description: "Engine log lines." },
            run_file: { type: "string", description: "JSON file `{ samples, logs }`, relative to the chat's folder." },
          },
          required: ["project"],
        },
      },
      async run(input) {
        const project = typeof input.project === "string" ? input.project : "";
        if (!project) return { output: "Error: project is required." };
        const scene = typeof input.scene === "string" ? input.scene : "unknown";
        const engine = input.engine === "unreal" ? "unreal" : "unity";
        try {
          const run =
            typeof input.run_file === "string"
              ? await readRunFile(deps.workDir(), input.run_file)
              : { samples: parseSamples(input.samples), logs: parseLogs(input.logs) };
          const { outputs } = await saveRunReceipts(deps, run, { engine, project, scene });
          if (outputs.length === 0) return { output: "No anomalies found in the run. לא נמצאו תקלות בריצה." };
          return {
            output: `${outputs.length} receipt(s) saved. נשמרו ${outputs.length} קבלות.\n\n${outputs.map((o) => o.output).join("\n\n")}`,
          };
        } catch (e) {
          return { output: `Error: ${e instanceof Error ? e.message : String(e)}` };
        }
      },
    },
  ];
}

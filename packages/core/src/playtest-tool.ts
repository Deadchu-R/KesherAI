/**
 * The chat's `playtest_receipts` tool (WORK_LIST GE-1, part E2): takes the position samples and log lines of a play
 * run (given as input, no engine is started), runs the detectors of playtest-receipt.ts, saves one receipt per
 * anomaly and returns the receipt cards as tool output.
 *
 * Not registered anywhere: the merger adds the line shown at the end of `playtestReceiptsTools`.
 */
import type { AgentTool } from "@kesher/agent";
import type { TestLine } from "./blueprint-test.js";
import {
  buildReceipt,
  detectAnomalies,
  receiptToolOutput,
  saveReceipt,
  type PositionSample,
} from "./playtest-receipt.js";

/** What the tool needs from a play run. */
export interface PlaytestRunInput {
  engine: "unity" | "unreal";
  project: string;
  scene: string;
  samples: PositionSample[];
  logs: TestLine[];
}

/** What a run produced. */
export interface PlaytestRunResult {
  /** The text for the chat (one block per receipt, or a "nothing found" line). */
  output: string;
  /** Files written. */
  files: string[];
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Checks the raw tool input; throws a short message for the model when it is wrong. */
function parseInput(input: Record<string, unknown>): PlaytestRunInput {
  const { engine, project, scene, samples, logs } = input;
  if (engine !== "unity" && engine !== "unreal") throw new Error('engine must be "unity" or "unreal"');
  if (typeof project !== "string" || !project) throw new Error("project is required");
  if (!Array.isArray(samples)) throw new Error("samples must be a list of { t_ms, position }");
  for (const s of samples) {
    const p = isObj(s) && isObj(s.position) ? s.position : undefined;
    if (!isObj(s) || !isNum(s.t_ms) || !p || !isNum(p.x) || !isNum(p.y) || !isNum(p.z)) {
      throw new Error("every sample needs t_ms and position { x, y, z } (numbers)");
    }
  }
  const lines = Array.isArray(logs) ? logs : [];
  for (const l of lines) {
    if (!isObj(l) || !["log", "warning", "error"].includes(String(l.kind)) || typeof l.category !== "string" || typeof l.text !== "string") {
      throw new Error("every log line needs kind (log|warning|error), category and text");
    }
  }
  return {
    engine,
    project,
    scene: typeof scene === "string" && scene ? scene : "unknown",
    samples: samples as PositionSample[],
    logs: lines as TestLine[],
  };
}

/**
 * Runs the detectors over a run and saves a receipt for each anomaly.
 *
 * @param dataDir - Root data directory the receipts are saved under.
 * @param run - The run: samples and log lines.
 * @returns The chat text and the files written.
 */
export async function recordPlaytestRun(dataDir: string, run: PlaytestRunInput): Promise<PlaytestRunResult> {
  const { anomalies } = detectAnomalies(run.samples, run.logs);
  if (!anomalies.length) return { output: "No anomalies found in this run.", files: [] };
  const last = run.samples[run.samples.length - 1];
  const totalSeconds = last ? last.t_ms / 1000 : 0;
  const blocks: string[] = [];
  const files: string[] = [];
  for (const a of anomalies) {
    const sample = run.samples[a.sampleIndex] ?? { t_ms: a.t_ms, position: { x: 0, y: 0, z: 0 } };
    // Shader errors come from the log: keep the log trace to the errors that caused it.
    const trace = a.kind === "SHADER_ERROR" ? run.logs.filter((l) => l.kind === "error") : run.logs.slice(0, 20);
    const receipt = buildReceipt(a, sample, run.engine, run.project, run.scene, trace, "", totalSeconds, "given-run");
    files.push(await saveReceipt(dataDir, run.project, receipt));
    blocks.push(receiptToolOutput(receipt).output);
  }
  return { output: blocks.join("\n\n"), files };
}

/**
 * The tool.
 *
 * @param dataDir - Root data directory for the receipts.
 * @returns `playtest_receipts` (writes receipt files only).
 *
 * To register it, the merger adds this line to the tool list: `...playtestReceiptsTools(dataDir),`
 */
export function playtestReceiptsTools(dataDir: string): AgentTool[] {
  return [
    {
      risk: "write",
      spec: {
        name: "playtest_receipts",
        description:
          "Finds bugs in a play run you already have (stuck player, fall through the floor, clip through a wall, shader errors, low FPS) from its position samples and log lines, saves a bug receipt for each and shows them. Does not start the game.",
        inputSchema: {
          type: "object",
          properties: {
            engine: { type: "string", enum: ["unity", "unreal"] },
            project: { type: "string", description: "Project name (no path)" },
            scene: { type: "string", description: "Scene or level name" },
            samples: {
              type: "array",
              description: "Position samples in time order",
              items: {
                type: "object",
                properties: {
                  t_ms: { type: "number" },
                  position: { type: "object", properties: { x: { type: "number" }, y: { type: "number" }, z: { type: "number" } }, required: ["x", "y", "z"] },
                  velocity: { type: "object", properties: { x: { type: "number" }, y: { type: "number" }, z: { type: "number" } } },
                  fps: { type: "number" },
                },
                required: ["t_ms", "position"],
              },
            },
            logs: {
              type: "array",
              items: {
                type: "object",
                properties: { kind: { type: "string", enum: ["log", "warning", "error"] }, category: { type: "string" }, text: { type: "string" } },
                required: ["kind", "category", "text"],
              },
            },
          },
          required: ["engine", "project", "samples"],
        },
      },
      async run(input) {
        try {
          return { output: (await recordPlaytestRun(dataDir, parseInput(input))).output };
        } catch (e) {
          return { output: (e as Error).message, isError: true };
        }
      },
    },
  ];
}

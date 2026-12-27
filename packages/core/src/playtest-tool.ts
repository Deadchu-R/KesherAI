/**
 * The chat's `playtest_receipts` tool (WORK_LIST GE-1): takes a play run's position samples and log lines (passed in,
 * or read from a JSON file inside the project), runs the anomaly detectors, saves one receipt per anomaly under the
 * data folder and answers with the Hebrew and English card text. Never starts an engine.
 */
import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import type { AgentTool } from "@kesher/agent";
import type { TestLine } from "./blueprint-test.js";
import {
  buildReceipt,
  detectAnomalies,
  receiptToolOutput,
  saveReceipt,
  type PositionSample,
} from "./playtest-receipt.js";

/** The run as the tool takes it. */
interface RunData {
  samples: PositionSample[];
  logs: TestLine[];
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

function isSample(v: unknown): v is PositionSample {
  if (!isObj(v) || typeof v.t_ms !== "number" || !isObj(v.position)) return false;
  const p = v.position;
  return typeof p.x === "number" && typeof p.y === "number" && typeof p.z === "number";
}

function isLine(v: unknown): v is TestLine {
  return isObj(v) && (v.kind === "log" || v.kind === "warning" || v.kind === "error") && typeof v.category === "string" && typeof v.text === "string";
}

/** Checks a samples array and a logs array; throws a plain message on a bad entry. */
function parseRun(samples: unknown, logs: unknown): RunData {
  const s = samples === undefined ? [] : samples;
  const l = logs === undefined ? [] : logs;
  if (!Array.isArray(s) || !s.every(isSample)) throw new Error("samples must be a list of { t_ms, position: {x,y,z}, velocity?, fps? }.");
  if (!Array.isArray(l) || !l.every(isLine)) throw new Error('logs must be a list of { kind: "log"|"warning"|"error", category, text }.');
  return { samples: [...s].sort((a, b) => a.t_ms - b.t_ms), logs: l };
}

/** Reads `{ samples, logs }` from a JSON file that must lie inside the workspace. */
async function readRunFile(file: string, workspace: string | undefined): Promise<RunData> {
  if (!workspace) throw new Error("No project folder is open, so a file cannot be read. Pass samples and logs directly.");
  const full = isAbsolute(file) ? resolve(file) : resolve(workspace, file);
  const rel = relative(resolve(workspace), full);
  if (rel.startsWith("..") || isAbsolute(rel)) throw new Error("The file must be inside the project folder.");
  let data: unknown;
  try {
    data = JSON.parse(await readFile(full, "utf-8"));
  } catch {
    throw new Error(`Could not read ${rel} as JSON.`);
  }
  if (!isObj(data)) throw new Error("The file must hold a JSON object { samples, logs }.");
  return parseRun(data.samples, data.logs);
}

const str = (v: unknown, fallback: string): string => (typeof v === "string" && v.trim() ? v.trim() : fallback);

/**
 * The tool.
 *
 * @param dataDir - Root data folder; receipts go to `<dataDir>/playtest-receipts/...`.
 * @returns `playtest_receipts` (writes only under the data folder).
 */
export function playtestTools(dataDir: string): AgentTool[] {
  return [
    {
      risk: "read",
      spec: {
        name: "playtest_receipts",
        description:
          "Finds bugs in a finished play run (stuck player, fall through the floor, clipping through walls, shader errors, FPS drops) from its position samples and engine log lines, saves one bug receipt per finding and answers with a short Hebrew and English summary. Give `file` (a JSON file in the project holding { samples, logs }) or `samples` and `logs` directly. Does not start the game.",
        inputSchema: {
          type: "object",
          properties: {
            project: { type: "string", description: "Project name (no path)." },
            engine: { type: "string", enum: ["unity", "unreal"] },
            scene: { type: "string", description: "Scene or level that was played." },
            file: { type: "string", description: "JSON file inside the project: { samples: [...], logs: [...] }." },
            samples: { type: "array", items: { type: "object" }, description: "Position samples: { t_ms, position: {x,y,z}, velocity?: {x,y,z}, fps? }." },
            logs: { type: "array", items: { type: "object" }, description: 'Engine log lines: { kind: "log"|"warning"|"error", category, text }.' },
          },
          required: ["project"],
        },
      },
      async run(input, ctx) {
        try {
          const project = str(input.project, "");
          if (!project) throw new Error("project is required.");
          const engine = input.engine === "unreal" ? "unreal" : "unity";
          const scene = str(input.scene, "unknown");
          const run = typeof input.file === "string" && input.file
            ? await readRunFile(input.file, ctx.workspace)
            : parseRun(input.samples, input.logs);
          const { anomalies } = detectAnomalies(run.samples, run.logs);
          if (!anomalies.length) {
            return { output: "✅ לא נמצאו באגים בריצה · No bugs found in this run." };
          }
          const total = run.samples.length ? run.samples[run.samples.length - 1]!.t_ms / 1000 : 0;
          const parts: string[] = [`נמצאו ${anomalies.length} באגים · ${anomalies.length} bug(s) found`];
          for (const a of anomalies) {
            const sample = run.samples[a.sampleIndex] ?? { t_ms: a.t_ms, position: { x: 0, y: 0, z: 0 } };
            const receipt = buildReceipt(a, sample, engine, project, scene, run.logs.slice(0, 20), "", total, "playtest_receipts");
            await saveReceipt(dataDir, project, receipt);
            parts.push(receiptToolOutput(receipt).output);
          }
          return { output: parts.join("\n\n") };
        } catch (e) {
          return { output: (e as Error).message, isError: true };
        }
      },
    },
  ];
}

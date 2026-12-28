/**
 * Chat tool `playtest_receipts`: turns a play run's position samples and log lines into saved bug receipts.
 *
 * The run comes either inline (`samples`, `logs`, as the run hands them over) or from a saved run file
 * (`run_file`, JSON `{ samples, logs }`) inside the project folder. The tool runs the detectors of
 * playtest-receipt.ts, saves one receipt per anomaly and returns `receiptToolOutput` for each.
 * It never starts an engine or a game.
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
  type BugReceipt,
  type PositionSample,
} from "./playtest-receipt.js";

/** What the tool needs from the outside: where receipts go and which folder run files may come from. */
export interface PlaytestToolDeps {
  /** Root data directory (receipts go to `<dataDir>/playtest-receipts/...`). */
  dataDir: string;
  /** The project folder: a `run_file` must be inside it. */
  projectRoot: string;
}

/** A play run as the engine hands it over. */
export interface PlaytestRun {
  samples: PositionSample[];
  logs: TestLine[];
}

/** Largest run file the tool reads (bytes). */
const MAX_RUN_FILE = 20 * 1024 * 1024;

/** Reads a run file, only from inside the project folder. */
async function readRunFile(projectRoot: string, file: string): Promise<PlaytestRun> {
  const full = resolve(projectRoot, file);
  const rel = relative(resolve(projectRoot), full);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) throw new Error("run_file must be inside the project folder.");
  const text = await readFile(full, "utf-8");
  if (text.length > MAX_RUN_FILE) throw new Error("run_file is too large.");
  const data = JSON.parse(text) as Partial<PlaytestRun>;
  return { samples: Array.isArray(data.samples) ? data.samples : [], logs: Array.isArray(data.logs) ? data.logs : [] };
}

/** Whether a value looks like a position sample (finite time and position). */
function validSample(s: unknown): s is PositionSample {
  const p = (s as PositionSample | undefined)?.position;
  return typeof (s as PositionSample | undefined)?.t_ms === "number" && !!p && [p.x, p.y, p.z].every((n) => Number.isFinite(n));
}

/** Whether a value looks like an engine log line. */
function validLog(l: unknown): l is TestLine {
  const t = l as TestLine | undefined;
  return !!t && typeof t.category === "string" && typeof t.text === "string" && ["log", "warning", "error"].includes(t.kind);
}

/**
 * Detects anomalies in a run, saves a receipt for each and returns the receipts.
 *
 * @param deps - Data dir for the receipts.
 * @param run - The run's samples and log lines.
 * @param meta - Project, scene and engine names for the receipts.
 * @returns The saved receipts, in detection order.
 */
export async function saveRunReceipts(
  deps: Pick<PlaytestToolDeps, "dataDir">,
  run: PlaytestRun,
  meta: { project: string; scene: string; engine: "unity" | "unreal" },
): Promise<BugReceipt[]> {
  const { anomalies } = detectAnomalies(run.samples, run.logs);
  const last = run.samples[run.samples.length - 1];
  const totalSeconds = last ? last.t_ms / 1000 : 0;
  const receipts: BugReceipt[] = [];
  for (const a of anomalies) {
    const sample = run.samples[a.sampleIndex] ?? { t_ms: a.t_ms, position: { x: 0, y: 0, z: 0 } };
    const r = buildReceipt(a, sample, meta.engine, meta.project, meta.scene, run.logs.slice(0, 20), "", totalSeconds, "exploration");
    await saveReceipt(deps.dataDir, meta.project, r);
    receipts.push(r);
  }
  return receipts;
}

/**
 * Builds the `playtest_receipts` tool.
 *
 * @param deps - Data dir and project folder.
 * @returns The agent tool (to be added to a registry by the caller).
 */
export function createPlaytestTool(deps: PlaytestToolDeps): AgentTool {
  return {
    risk: "write",
    spec: {
      name: "playtest_receipts",
      description:
        "Find bugs in a finished play run (player stuck, fell through the floor, jumped through a wall faster than 50 m/s, shader errors, FPS drops) and save one bug receipt for each. Give the run as samples (t_ms, position, velocity, fps) and logs (kind, category, text), or as run_file: a JSON file { samples, logs } inside the project. Does not start a game.",
      inputSchema: {
        type: "object",
        properties: {
          project: { type: "string" },
          scene: { type: "string" },
          engine: { type: "string", enum: ["unity", "unreal"] },
          samples: { type: "array", items: { type: "object" } },
          logs: { type: "array", items: { type: "object" } },
          run_file: { type: "string", description: "Saved run file, relative to the project folder" },
        },
        required: ["project"],
      },
    },
    run: async (input) => {
      try {
        const project = String(input.project ?? "").trim();
        const run =
          typeof input.run_file === "string" && input.run_file
            ? await readRunFile(deps.projectRoot, input.run_file)
            : {
                samples: Array.isArray(input.samples) ? input.samples.filter(validSample) : [],
                logs: Array.isArray(input.logs) ? input.logs.filter(validLog) : [],
              };
        if (run.samples.length === 0 && run.logs.length === 0) return { output: "The run has no samples and no log lines.", isError: true };
        run.samples = run.samples.filter(validSample);
        run.logs = run.logs.filter(validLog);
        const engine = input.engine === "unreal" ? "unreal" : "unity";
        const receipts = await saveRunReceipts(deps, run, { project, scene: String(input.scene ?? "unknown"), engine });
        if (receipts.length === 0) return { output: "No anomalies found in the run · לא נמצאו תקלות בריצה." };
        return { output: receipts.map((r) => receiptToolOutput(r).output).join("\n\n") };
      } catch (e) {
        return { output: e instanceof Error ? e.message : String(e), isError: true };
      }
    },
  };
}

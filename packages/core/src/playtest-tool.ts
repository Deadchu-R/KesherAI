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

/** A play run as the tool takes it (inline or from a JSON file inside the project). */
export interface PlaytestRun {
  samples: PositionSample[];
  logs: TestLine[];
}

/** What the tool needs from its surroundings. */
export interface PlaytestToolContext {
  /** Root data directory: receipts go to `<dataDir>/playtest-receipts/`. */
  dataDir: string;
  /** The chat's project folder: `run_file` must stay inside it. */
  projectRoot: string;
}

/** Hard cap on a run file, so a wrong path cannot fill memory. */
const MAX_RUN_BYTES = 20 * 1024 * 1024;

/**
 * Reads a run file (`{ "samples": [...], "logs": [...] }`) from inside the project.
 *
 * @param projectRoot - The project folder.
 * @param file - Path of the file, relative to the project or absolute inside it.
 * @returns The parsed run.
 */
async function readRunFile(projectRoot: string, file: string): Promise<unknown> {
  const full = resolve(projectRoot, file);
  const rel = relative(resolve(projectRoot), full);
  if (rel.startsWith("..") || isAbsolute(rel)) throw new Error("run_file must be inside the project folder");
  const text = await readFile(full, "utf-8");
  if (text.length > MAX_RUN_BYTES) throw new Error("run_file is too large");
  return JSON.parse(text);
}

/** Checks the shape of a run; throws a short message on the first problem. */
function parseRun(raw: unknown): PlaytestRun {
  const r = (raw ?? {}) as { samples?: unknown; logs?: unknown };
  const samples = Array.isArray(r.samples) ? r.samples : [];
  const logs = Array.isArray(r.logs) ? r.logs : [];
  for (const s of samples as Array<Partial<PositionSample>>) {
    const p = s?.position;
    if (typeof s?.t_ms !== "number" || !p || typeof p.x !== "number" || typeof p.y !== "number" || typeof p.z !== "number") {
      throw new Error("each sample needs t_ms and position {x, y, z} (numbers)");
    }
  }
  for (const l of logs as Array<Partial<TestLine>>) {
    if (typeof l?.text !== "string") throw new Error("each log line needs text (and kind, category)");
  }
  return {
    samples: samples as PositionSample[],
    logs: (logs as Array<Partial<TestLine>>).map((l) => ({ kind: l.kind ?? "log", category: l.category ?? "", text: l.text as string })),
  };
}

/**
 * The playtest receipts tool: runs the anomaly detectors over a play run and saves one receipt per anomaly.
 *
 * @param ctx - Data dir and project folder.
 * @returns One tool (`playtest_receipts`).
 */
export function playtestTools(ctx: PlaytestToolContext): AgentTool[] {
  return [
    {
      risk: "write",
      spec: {
        name: "playtest_receipts",
        description:
          "Find bugs in a play run (stuck player, fall through the floor, clipping, shader errors, FPS drops) from its position samples and log lines, and save a bug receipt for each. Give the run inline (samples, logs) or as run_file, a JSON file in the project with {samples, logs}. Does not start any engine.",
        inputSchema: {
          type: "object",
          properties: {
            project: { type: "string", description: "Project name (no paths)." },
            scene: { type: "string", description: "Scene or level that was playing." },
            engine: { type: "string", enum: ["unity", "unreal"] },
            samples: { type: "array", description: "Position samples: {t_ms, position:{x,y,z}, velocity?, fps?}.", items: { type: "object" } },
            logs: { type: "array", description: "Log lines: {kind: log|warning|error, category, text}.", items: { type: "object" } },
            run_file: { type: "string", description: "A JSON file inside the project with {samples, logs}, instead of inline." },
          },
          required: ["project"],
        },
      },
      preview: async (input) => `Check the play run of ${String(input.project)} for bugs and save receipts.`,
      run: async (input) => {
        try {
          const project = String(input.project ?? "");
          const run = parseRun(typeof input.run_file === "string" && input.run_file ? await readRunFile(ctx.projectRoot, input.run_file) : { samples: input.samples, logs: input.logs });
          const engine = input.engine === "unreal" ? "unreal" : "unity";
          const scene = typeof input.scene === "string" && input.scene ? input.scene : "unknown";
          const found = detectAnomalies(run.samples, run.logs).anomalies;
          if (found.length === 0) return { output: `No anomalies found in ${run.samples.length} samples and ${run.logs.length} log lines.` };
          const total = run.samples.length ? run.samples[run.samples.length - 1]!.t_ms / 1000 : 0;
          const receipts: BugReceipt[] = [];
          const parts: string[] = [];
          for (const a of found) {
            const sample = run.samples[a.sampleIndex] ?? run.samples[run.samples.length - 1];
            if (!sample) continue;
            const receipt = buildReceipt(a, sample, engine, project, scene, run.logs.slice(0, 20), "", total, "playtest");
            await saveReceipt(ctx.dataDir, project, receipt);
            receipts.push(receipt);
            parts.push(receiptToolOutput(receipt).output);
          }
          return { output: `${receipts.length} receipt(s) saved.\n\n${parts.join("\n\n")}` };
        } catch (e) {
          return { output: `playtest_receipts failed: ${e instanceof Error ? e.message : String(e)}` };
        }
      },
    },
  ];
}

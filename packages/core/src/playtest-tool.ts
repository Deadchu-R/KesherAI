/**
 * The chat's `playtest_receipts` tool: runs the playtest detectors (stuck, fall through the floor, clip, shader error,
 * fps drop) over a position stream and log lines, saves one receipt per anomaly under `<data>/playtest-receipts/` and
 * returns the receipts' text. The run comes as arguments or as a saved run file (JSON) inside the data folder.
 * It never starts an engine.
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

/** The one line the model gets when the tool is offered. */
export const PLAYTEST_RECEIPTS_NOTE =
  "playtest_receipts turns a play run (position samples and engine log lines, or a saved run file) into bug receipts: stuck, fall through the floor, clip, shader error, fps drop.";

/** What the tool needs. */
export interface PlaytestToolDeps {
  /** The data folder: receipts are saved here and run files are read from here. */
  dataDir: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Keeps the samples that have a time and a position. */
function cleanSamples(v: unknown): PositionSample[] {
  if (!Array.isArray(v)) return [];
  return v.filter(
    (s): s is PositionSample =>
      isObj(s) && typeof s.t_ms === "number" && isObj(s.position) && ["x", "y", "z"].every((k) => typeof (s.position as Record<string, unknown>)[k] === "number"),
  );
}

/** Keeps the log lines that have a kind, a category and a text. */
function cleanLogs(v: unknown): TestLine[] {
  if (!Array.isArray(v)) return [];
  return v.filter(
    (l): l is TestLine => isObj(l) && (l.kind === "log" || l.kind === "warning" || l.kind === "error") && typeof l.category === "string" && typeof l.text === "string",
  );
}

/**
 * The tool.
 *
 * @param d - The data folder.
 * @returns `playtest_receipts`.
 */
export function playtestReceiptsTool(d: PlaytestToolDeps): AgentTool {
  return {
    risk: "write",
    spec: {
      name: "playtest_receipts",
      description:
        "Turn a play run into bug receipts. Give `project`, and either `samples` (position stream: t_ms, position {x,y,z}, optional velocity and fps) with `logs` (kind log|warning|error, category, text), or `runFile`: a saved run JSON ({samples, logs, engine?, scene?}) inside the data folder. Detects stuck player, fall through the floor, clip through geometry, shader errors and fps drops, saves a receipt for each and lists them.",
      inputSchema: {
        type: "object",
        properties: {
          project: { type: "string", description: "The project name (no paths)." },
          samples: { type: "array", items: { type: "object" }, description: "Position samples of the run." },
          logs: { type: "array", items: { type: "object" }, description: "Engine log lines of the run." },
          runFile: { type: "string", description: "A saved run file inside the data folder (instead of samples and logs)." },
          engine: { type: "string", enum: ["unity", "unreal"] },
          scene: { type: "string", description: "The scene or level that was playing." },
        },
        required: ["project"],
      },
    },
    preview: async (input) => `Find bugs in a play run of ${String(input.project ?? "a project")} and save receipts.`,
    async run(input) {
      const project = typeof input.project === "string" ? input.project.trim() : "";
      if (!project) return { output: "project is required." };
      let samples = cleanSamples(input.samples);
      let logs = cleanLogs(input.logs);
      let engine: "unity" | "unreal" = input.engine === "unreal" ? "unreal" : "unity";
      let scene = typeof input.scene === "string" && input.scene ? input.scene : "unknown";
      if (typeof input.runFile === "string" && input.runFile) {
        const full = isAbsolute(input.runFile) ? resolve(input.runFile) : resolve(d.dataDir, input.runFile);
        const rel = relative(resolve(d.dataDir), full);
        if (!rel || rel.startsWith("..") || isAbsolute(rel)) return { output: "runFile must be inside the data folder." };
        let run: unknown;
        try {
          run = JSON.parse(await readFile(full, "utf-8"));
        } catch {
          return { output: "Could not read that run file as JSON." };
        }
        if (!isObj(run)) return { output: "The run file must hold a JSON object." };
        samples = cleanSamples(run.samples);
        logs = cleanLogs(run.logs);
        if (!input.engine && run.engine === "unreal") engine = "unreal";
        if (!input.scene && typeof run.scene === "string" && run.scene) scene = run.scene;
      }
      if (!samples.length && !logs.length) return { output: "No samples or log lines to check." };
      const total = samples.length ? samples[samples.length - 1]!.t_ms / 1000 : 0;
      const { anomalies } = detectAnomalies(samples, logs);
      if (!anomalies.length) return { output: `No anomalies found in ${samples.length} samples and ${logs.length} log lines.` };
      const parts: string[] = [];
      const saved: string[] = [];
      for (const a of anomalies) {
        const sample = samples[a.sampleIndex] ?? { t_ms: a.t_ms, position: { x: 0, y: 0, z: 0 } };
        const receipt = buildReceipt(a, sample, engine, project, scene, logs, "", total, "playtest_receipts");
        const file = await saveReceipt(d.dataDir, project, receipt);
        saved.push(relative(resolve(d.dataDir), file).split("\\").join("/"));
        parts.push(receiptToolOutput(receipt).output);
      }
      return { output: `${anomalies.length} receipt${anomalies.length === 1 ? "" : "s"} saved:\n${parts.join("\n\n")}\n\nFiles: ${saved.join(", ")}` };
    },
  };
}

/**
 * The chat's `playtest_receipts` tool (GE-1, step 1 of 2): turns a playtest run
 * (position samples + engine log lines) into bug receipts. Read only from the
 * model's side: it never starts Unity, Unreal or any real program; the run's
 * data comes in the call, the receipts are saved under the data dir.
 */
import { stat } from "node:fs/promises";
import type { AgentTool } from "@kesher/agent";
import type { TestLine } from "./blueprint-test.js";
import { buildReceipt, detectAnomalies, receiptToolOutput, saveReceipt, type PositionSample } from "./playtest-receipt.js";

/** Detector thresholds the caller may override (see `detectAnomalies`). */
interface DetectorConfigInput {
  stuckThreshold?: number;
  stuckDuration?: number;
  fallThreshold?: number;
  fpsThreshold?: number;
  fpsSampleCount?: number;
  clipSpeed?: number;
  shaderCategories?: string[];
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function num(v: unknown, key: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`Bad "${key}" (expected a finite number).`);
  return v;
}

function str(v: unknown, key: string): string {
  if (typeof v !== "string" || !v.trim()) throw new Error(`Missing or invalid "${key}" (expected a non-empty string).`);
  return v;
}

function parseSample(v: unknown): PositionSample {
  if (!isRecord(v)) throw new Error("Bad sample (expected an object).");
  const pos = isRecord(v.position) ? v.position : undefined;
  if (!pos) throw new Error("Bad sample (missing position).");
  const sample: PositionSample = {
    t_ms: num(v.t_ms, "sample.t_ms"),
    position: { x: num(pos.x, "sample.position.x"), y: num(pos.y, "sample.position.y"), z: num(pos.z, "sample.position.z") },
  };
  if (v.velocity !== undefined) {
    if (!isRecord(v.velocity)) throw new Error('Bad "velocity" (expected an object).');
    sample.velocity = { x: num(v.velocity.x, "velocity.x"), y: num(v.velocity.y, "velocity.y"), z: num(v.velocity.z, "velocity.z") };
  }
  if (v.fps !== undefined) sample.fps = num(v.fps, "sample.fps");
  return sample;
}

function parseLog(v: unknown): TestLine {
  if (!isRecord(v)) throw new Error("Bad log line (expected an object).");
  if (v.kind !== "log" && v.kind !== "warning" && v.kind !== "error") throw new Error('Bad log line "kind" (expected log, warning or error).');
  return { kind: v.kind, category: str(v.category, "log.category"), text: str(v.text, "log.text") };
}

function parseConfig(v: unknown): DetectorConfigInput {
  if (v === undefined) return {};
  if (!isRecord(v)) throw new Error('Bad "config" (expected an object).');
  const out: DetectorConfigInput = {};
  for (const key of ["stuckThreshold", "stuckDuration", "fallThreshold", "fpsThreshold", "fpsSampleCount", "clipSpeed"] as const) {
    if (v[key] !== undefined) out[key] = num(v[key], `config.${key}`);
  }
  if (v.shaderCategories !== undefined) {
    if (!Array.isArray(v.shaderCategories) || v.shaderCategories.some((c) => typeof c !== "string")) {
      throw new Error('Bad "config.shaderCategories" (expected an array of strings).');
    }
    out.shaderCategories = v.shaderCategories;
  }
  return out;
}

/**
 * The tool.
 *
 * @param dataDir - KesherAI's data folder; receipts are saved under
 *   `receiptDir(dataDir, project, date)`.
 * @returns `playtest_receipts`.
 */
export function playtestReceiptTools(dataDir: string): AgentTool[] {
  return [
    {
      risk: "write",
      spec: {
        name: "playtest_receipts",
        description:
          "Turn a playtest run into bug receipts (קבלה של באגים מריצת משחק): detect anomalies (stuck player, fall through the floor, clip through geometry, shader errors, FPS drop) from position samples and engine log lines, save one JSON receipt per anomaly, and return a short Hebrew and English summary of each. Does not start Unity or Unreal: pass the run's data. Use it after a playtest run to file the bugs found.",
        inputSchema: {
          type: "object",
          properties: {
            engine: { type: "string", enum: ["unity", "unreal"], description: "Engine that ran the test." },
            project: { type: "string", description: "Project name (no paths)." },
            scene: { type: "string", description: "Scene or level that was playing." },
            samples: {
              type: "array",
              description: "Position samples from the run, in order.",
              items: {
                type: "object",
                properties: {
                  t_ms: { type: "number", description: "Milliseconds since the run started." },
                  position: { type: "object", properties: { x: { type: "number" }, y: { type: "number" }, z: { type: "number" } }, required: ["x", "y", "z"] },
                  velocity: { type: "object", properties: { x: { type: "number" }, y: { type: "number" }, z: { type: "number" } }, required: ["x", "y", "z"] },
                  fps: { type: "number" },
                },
                required: ["t_ms", "position"],
              },
            },
            logs: {
              type: "array",
              description: "Engine log lines (warnings and errors) from the run.",
              items: {
                type: "object",
                properties: { kind: { type: "string", enum: ["log", "warning", "error"] }, category: { type: "string" }, text: { type: "string" } },
                required: ["kind", "category", "text"],
              },
            },
            config: {
              type: "object",
              description: "Optional detector thresholds (defaults used for missing fields).",
              properties: {
                stuckThreshold: { type: "number" },
                stuckDuration: { type: "number" },
                fallThreshold: { type: "number" },
                fpsThreshold: { type: "number" },
                fpsSampleCount: { type: "number" },
                clipSpeed: { type: "number" },
                shaderCategories: { type: "array", items: { type: "string" } },
              },
            },
            screenshot: { type: "string", description: "Optional path to a screenshot of the run (shown as a card when it exists)." },
          },
          required: ["engine", "project", "scene", "samples", "logs"],
        },
      },
      async run(input) {
        const engine = input.engine;
        if (engine !== "unity" && engine !== "unreal") throw new Error('Bad "engine" (expected "unity" or "unreal").');
        const project = str(input.project, "project");
        const scene = str(input.scene, "scene");
        if (!Array.isArray(input.samples)) throw new Error('Bad "samples" (expected an array).');
        if (!Array.isArray(input.logs)) throw new Error('Bad "logs" (expected an array).');
        const samples = input.samples.map(parseSample);
        const logs = input.logs.map(parseLog);
        const config = parseConfig(input.config);
        const screenshotPath = input.screenshot === undefined ? "" : str(input.screenshot, "screenshot");

        const { anomalies } = detectAnomalies(samples, logs, config);
        if (!anomalies.length) return { output: "No anomalies found in this run. Nothing was saved." };

        const totalSeconds = samples.length ? Math.max(0, samples[samples.length - 1]!.t_ms) / 1000 : 0;
        let screenshot: { path: string; size: number } | undefined;
        if (screenshotPath) {
          const info = await stat(screenshotPath).catch(() => undefined);
          if (info) screenshot = { path: screenshotPath.replace(/\\/g, "/"), size: info.size };
        }

        const outputs: string[] = [];
        const cards: NonNullable<ReturnType<typeof receiptToolOutput>["cards"]> = [];
        for (const anomaly of anomalies) {
          const sample = samples[anomaly.sampleIndex]!;
          const receipt = buildReceipt(anomaly, sample, engine, project, scene, logs, screenshotPath, totalSeconds, "playtest");
          await saveReceipt(dataDir, project, receipt);
          const out = receiptToolOutput(receipt, screenshot);
          outputs.push(out.output);
          if (out.cards) cards.push(...out.cards);
        }
        return cards.length ? { output: outputs.join("\n\n"), cards } : { output: outputs.join("\n\n") };
      },
    },
  ];
}

/**
 * `playtest_receipts` (Game engines, GE-1): turns a play run (positions with times plus engine log lines) into bug
 * receipts. Runs the detectors of playtest-receipt.ts, saves one receipt per anomaly and answers with the chat card
 * text. It starts no engine and no game: the run's data comes in as the tool's input.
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

/** Most position samples one call takes. */
export const MAX_SAMPLES = 5000;
/** Most log lines one call takes. */
export const MAX_LOG_LINES = 500;
/** Longest log text kept, in characters. */
const MAX_LINE_CHARS = 500;

/** What the tool needs from the server. */
export interface PlaytestToolDeps {
  /** The data folder receipts are saved under. */
  dataDir: () => string;
}

/** A checked play run. */
export interface PlaytestPlan {
  engine: "unity" | "unreal";
  project: string;
  scene: string;
  samples: PositionSample[];
  logs: TestLine[];
}

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/**
 * Checks the tool's input.
 *
 * @param input - What the model sent.
 * @returns The plan, or a plain-words reason when the input is not usable.
 */
export function parsePlaytest(input: Record<string, unknown>): PlaytestPlan | string {
  const engine = input.engine === "unreal" ? "unreal" : input.engine === "unity" ? "unity" : undefined;
  if (!engine) return "engine is unity or unreal.";
  const project = typeof input.project === "string" ? input.project.trim() : "";
  if (!project) return "give project (the project's name, no path).";
  const scene = typeof input.scene === "string" && input.scene.trim() ? input.scene.trim().slice(0, 200) : "unknown";
  const rawSamples = input.positions ?? [];
  const rawLogs = input.logs ?? [];
  if (!Array.isArray(rawSamples)) return "positions is a list of { t_ms, x, y, z }.";
  if (!Array.isArray(rawLogs)) return "logs is a list of { kind, category, text }.";
  if (rawSamples.length > MAX_SAMPLES) return `At most ${MAX_SAMPLES} positions per call (got ${rawSamples.length}).`;
  if (rawLogs.length > MAX_LOG_LINES) return `At most ${MAX_LOG_LINES} log lines per call (got ${rawLogs.length}).`;
  const samples: PositionSample[] = [];
  for (const [i, r] of rawSamples.entries()) {
    const s = (r ?? {}) as Record<string, unknown>;
    if (!num(s.t_ms) || !num(s.x) || !num(s.y) || !num(s.z)) return `positions[${i}] needs numbers t_ms, x, y, z.`;
    const sample: PositionSample = { t_ms: s.t_ms, position: { x: s.x, y: s.y, z: s.z } };
    if (num(s.fps)) sample.fps = s.fps;
    if (num(s.vx) && num(s.vy) && num(s.vz)) sample.velocity = { x: s.vx, y: s.vy, z: s.vz };
    samples.push(sample);
  }
  samples.sort((a, b) => a.t_ms - b.t_ms);
  const logs: TestLine[] = [];
  for (const [i, r] of rawLogs.entries()) {
    const l = (r ?? {}) as Record<string, unknown>;
    if (l.kind !== "log" && l.kind !== "warning" && l.kind !== "error") return `logs[${i}].kind is log, warning or error.`;
    if (typeof l.text !== "string") return `logs[${i}] needs text.`;
    logs.push({ kind: l.kind, category: typeof l.category === "string" ? l.category : "", text: l.text.slice(0, MAX_LINE_CHARS) });
  }
  return { engine, project, scene, samples, logs };
}

/**
 * The `playtest_receipts` tool.
 *
 * @param d - Where receipts are saved.
 */
export function playtestTools(d: PlaytestToolDeps): AgentTool[] {
  return [
    {
      risk: "write",
      spec: {
        name: "playtest_receipts",
        description: `Turns a play run into bug receipts. Give the engine, the project name, the scene and the run's data: positions (t_ms, x, y, z, optional fps and vx, vy, vz; up to ${MAX_SAMPLES}) and engine log lines (kind log, warning or error, category, text; up to ${MAX_LOG_LINES}). It looks for a stuck player, a fall through the floor, a clip through a wall, an FPS drop and shader errors, saves one receipt per finding and answers with a short Hebrew and English summary of each. A clean run gives no receipts. It does not start the engine or the game.`,
        inputSchema: {
          type: "object",
          properties: {
            engine: { type: "string", enum: ["unity", "unreal"] },
            project: { type: "string", description: "The project's name (no path)." },
            scene: { type: "string", description: "The scene or level that was playing." },
            positions: {
              type: "array",
              items: { type: "object", properties: { t_ms: { type: "number" }, x: { type: "number" }, y: { type: "number" }, z: { type: "number" }, fps: { type: "number" }, vx: { type: "number" }, vy: { type: "number" }, vz: { type: "number" } }, required: ["t_ms", "x", "y", "z"] },
            },
            logs: {
              type: "array",
              items: { type: "object", properties: { kind: { type: "string", enum: ["log", "warning", "error"] }, category: { type: "string" }, text: { type: "string" } }, required: ["kind", "text"] },
            },
          },
          required: ["engine", "project"],
        },
      },
      askFirst: () => "Saves bug receipts in KesherAI's data folder.",
      preview: async (input) => {
        const plan = parsePlaytest(input);
        return typeof plan === "string" ? plan : `Looks for bugs in ${plan.samples.length} positions and ${plan.logs.length} log lines of ${plan.project}, and saves a receipt for each.`;
      },
      run: async (input) => {
        const plan = parsePlaytest(input);
        if (typeof plan === "string") return { output: plan };
        const { anomalies } = detectAnomalies(plan.samples, plan.logs);
        if (anomalies.length === 0) return { output: "אין באגים בריצה · No bugs found in this run." };
        const total = plan.samples.length ? (plan.samples[plan.samples.length - 1]!.t_ms - plan.samples[0]!.t_ms) / 1000 : 0;
        const parts: string[] = [];
        for (const a of anomalies) {
          const sample = plan.samples[a.sampleIndex] ?? { t_ms: a.t_ms, position: { x: 0, y: 0, z: 0 } };
          const receipt = buildReceipt(a, sample, plan.engine, plan.project, plan.scene, plan.logs.slice(0, 20), "", total, "report");
          await saveReceipt(d.dataDir(), plan.project, receipt);
          parts.push(receiptToolOutput(receipt).output);
        }
        return { output: `${anomalies.length} receipt(s):\n\n${parts.join("\n\n")}` };
      },
    },
  ];
}

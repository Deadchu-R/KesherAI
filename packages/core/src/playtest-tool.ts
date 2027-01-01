/**
 * Chat-tool library: runs the playtest detectors over a recorded run and returns bug receipts.
 *
 * It only reads data the caller hands in (position samples, input events, frame times, shader log lines);
 * it never starts an engine or a game and does not save files. Not registered in a chat tool registry here.
 */
import type { TestLine } from "./blueprint-test.js";
import {
  buildReceipt,
  detectAnomalies,
  type BugReceipt,
  type InputEvent,
  type PositionSample,
  type RunSummary,
} from "./playtest-receipt.js";

/** One frame time measured during the run. */
export interface FrameTime {
  /** Milliseconds since the run started. */
  t_ms: number;
  /** How long the frame took, in milliseconds. */
  frame_ms: number;
}

/** Input of the playtest_detect tool: one recorded run. */
export interface PlaytestToolInput {
  engine: "unity" | "unreal";
  project: string;
  scene_or_level: string;
  samples: PositionSample[];
  inputs?: InputEvent[];
  frame_times?: FrameTime[];
  shader_log?: string[];
  /** Total run length in seconds (default: the last sample time). */
  total_seconds?: number;
  screenshot_path?: string;
}

/** What the tool returns. */
export interface PlaytestToolResult {
  receipts: BugReceipt[];
  summary: RunSummary;
  /** Short text for the chat. */
  output: string;
}

/** The shape of a chat tool: name, description, JSON input schema and handler. */
export interface ChatToolDef<I, O> {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (input: I) => Promise<O>;
}

const VEC3_SCHEMA = { type: "object", properties: { x: { type: "number" }, y: { type: "number" }, z: { type: "number" } }, required: ["x", "y", "z"] };

const SAMPLE_SCHEMA = {
  type: "object",
  properties: { t_ms: { type: "number" }, position: VEC3_SCHEMA, velocity: VEC3_SCHEMA, fps: { type: "number" } },
  required: ["t_ms", "position"],
};

/** Copies fps onto samples that lack it, from the latest frame time at or before the sample. */
function withFrameFps(samples: PositionSample[], frames: FrameTime[]): PositionSample[] {
  if (frames.length === 0) return samples;
  const sorted = [...frames].sort((a, b) => a.t_ms - b.t_ms);
  let j = -1;
  return samples.map((s) => {
    while (j + 1 < sorted.length && sorted[j + 1]!.t_ms <= s.t_ms) j++;
    const f = j >= 0 ? sorted[j]! : undefined;
    if (s.fps !== undefined || !f || f.frame_ms <= 0) return s;
    return { ...s, fps: 1000 / f.frame_ms };
  });
}

/** Turns raw shader log lines into engine log lines; a line with "error" is an error, others a warning. */
function shaderLines(lines: string[]): TestLine[] {
  return lines.map((text) => ({ kind: /error/i.test(text) ? "error" : "warning", category: "Shader", text }));
}

/** One short reproduction step for an input event. */
function inputStep(e: InputEvent): string {
  const parts = [e.device, e.key, e.action].filter((p): p is string => p !== undefined);
  return `Input at ${(e.t_ms / 1000).toFixed(1)} s: ${parts.join(" ")}`;
}

/**
 * Runs the detectors on a recorded run.
 *
 * @param input - The recorded run.
 * @returns One receipt per anomaly found, and a run summary.
 */
export function analyzePlaytestRun(input: PlaytestToolInput): PlaytestToolResult {
  const samples = withFrameFps(input.samples, input.frame_times ?? []);
  const logs = shaderLines(input.shader_log ?? []);
  const inputs = input.inputs ?? [];
  const last = samples.length > 0 ? samples[samples.length - 1]!.t_ms : 0;
  const totalSeconds = input.total_seconds ?? last / 1000;
  const receipts: BugReceipt[] = [];
  for (const a of detectAnomalies(samples, logs).anomalies) {
    const sample = samples[a.sampleIndex];
    if (!sample) continue;
    const trace = a.kind === "SHADER_ERROR" ? logs.filter((l) => l.kind === "error") : [];
    const receipt = buildReceipt(a, sample, input.engine, input.project, input.scene_or_level, trace, input.screenshot_path ?? "", totalSeconds, "playtest-tool");
    const steps = inputs.filter((e) => e.t_ms <= a.t_ms).slice(-5).map(inputStep);
    receipt.reproduction_steps.splice(1, 0, ...steps);
    receipts.push(receipt);
  }
  const summary: RunSummary = {
    project: input.project,
    timestamp_utc: new Date().toISOString(),
    total_seconds: totalSeconds,
    anomalies_count: receipts.length,
    receipt_ids: receipts.map((r) => r.receipt_id),
    has_critical: receipts.some((r) => r.severity === "critical"),
  };
  const where = `${input.project} / ${input.scene_or_level}`;
  const output =
    receipts.length === 0
      ? `No anomalies found in ${where}.`
      : [`${receipts.length} anomalies in ${where}:`, ...receipts.map((r) => `- ${r.anomaly_type} (${r.severity}) at ${r.exploration_seconds_elapsed.toFixed(1)} s`)].join("\n");
  return { receipts, summary, output };
}

/** The chat tool `playtest_detect`. Register it in the tool registry (not done here). */
export const playtestDetectTool: ChatToolDef<PlaytestToolInput, PlaytestToolResult> = {
  name: "playtest_detect",
  description:
    "Runs the playtest detectors (STUCK, FALL_THROUGH, CLIP, SHADER_ERROR, FPS_DROP) over a recorded run and returns bug receipts and a run summary. Reads data only; does not start a game. הרצת גלאי באגים על הקלטת משחק.",
  inputSchema: {
    type: "object",
    properties: {
      engine: { type: "string", enum: ["unity", "unreal"] },
      project: { type: "string" },
      scene_or_level: { type: "string" },
      samples: { type: "array", items: SAMPLE_SCHEMA },
      inputs: { type: "array", items: { type: "object" } },
      frame_times: {
        type: "array",
        items: { type: "object", properties: { t_ms: { type: "number" }, frame_ms: { type: "number" } }, required: ["t_ms", "frame_ms"] },
      },
      shader_log: { type: "array", items: { type: "string" } },
      total_seconds: { type: "number" },
      screenshot_path: { type: "string" },
    },
    required: ["engine", "project", "scene_or_level", "samples"],
  },
  handler: async (input) => analyzePlaytestRun(input),
};

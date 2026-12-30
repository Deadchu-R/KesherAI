/**
 * The chat's `playtest_receipts` tool (WORK_LIST 11, E2): takes a play run — a position sample stream plus
 * engine log lines — runs the anomaly detectors, and saves one bug receipt per anomaly under the data dir.
 */
import type { AgentTool } from "@kesher/agent";
import type { TestLine } from "./blueprint-test.js";
import { buildReceipt, detectAnomalies, receiptDir, receiptToolOutput, saveReceipt, type InputEvent, type PositionSample } from "./playtest-receipt.js";

/** Where the tool saves receipts. */
export interface PlaytestToolDeps {
  /** Root data directory (e.g. `~/.kesher`); receipts go under `<dataDir>/playtest-receipts/<project>/<date>/`. */
  dataDir: string;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

/** Reads one position sample from the model's input, or undefined when it is not shaped like one. */
function parseSample(v: unknown): PositionSample | undefined {
  if (!isRecord(v)) return undefined;
  const t = num(v.t_ms);
  const p = isRecord(v.position) ? { x: num(v.position.x), y: num(v.position.y), z: num(v.position.z) } : undefined;
  if (t === undefined || !p || p.x === undefined || p.y === undefined || p.z === undefined) return undefined;
  const sample: PositionSample = { t_ms: t, position: { x: p.x, y: p.y, z: p.z } };
  if (isRecord(v.velocity)) {
    const vx = num(v.velocity.x);
    const vy = num(v.velocity.y);
    const vz = num(v.velocity.z);
    if (vx !== undefined && vy !== undefined && vz !== undefined) sample.velocity = { x: vx, y: vy, z: vz };
  }
  const fps = num(v.fps);
  if (fps !== undefined) sample.fps = fps;
  return sample;
}

/** Reads one input event from the model's input, or undefined when it is not shaped like one. */
function parseInput(v: unknown): InputEvent | undefined {
  if (!isRecord(v)) return undefined;
  const t = num(v.t_ms);
  if (t === undefined || (v.device !== "keyboard" && v.device !== "gamepad" && v.device !== "touch")) return undefined;
  const ev: InputEvent = { t_ms: t, device: v.device };
  if (typeof v.key === "string") ev.key = v.key;
  if (v.action === "press" || v.action === "release" || v.action === "move") ev.action = v.action;
  if (isRecord(v.axis)) {
    const ax = num(v.axis.x);
    const ay = num(v.axis.y);
    if (ax !== undefined && ay !== undefined) ev.axis = { x: ax, y: ay };
  }
  return ev;
}

/** Reads one engine log line from the model's input, or undefined when it is not shaped like one. */
function parseLog(v: unknown): TestLine | undefined {
  if (!isRecord(v)) return undefined;
  if ((v.kind !== "log" && v.kind !== "warning" && v.kind !== "error") || typeof v.category !== "string" || typeof v.text !== "string") return undefined;
  return { kind: v.kind, category: v.category, text: v.text };
}

/**
 * The tool.
 *
 * @param d - Where receipts are saved.
 * @returns `playtest_receipts` (writes receipt files).
 */
export function playtestTools(d: PlaytestToolDeps): AgentTool[] {
  return [
    {
      risk: "write",
      spec: {
        name: "playtest_receipts",
        description:
          "Turns a playtest run (position samples plus engine log lines) into saved bug receipts: detects stuck, fall-through, clip, shader errors and FPS drops, writes one receipt per anomaly under the data dir, and returns a short summary with one card per receipt. Use it after a play run to report what went wrong.",
        inputSchema: {
          type: "object",
          properties: {
            engine: { type: "string", enum: ["unity", "unreal"], description: "Engine that ran the playtest." },
            project: { type: "string", description: "Project name (no paths, no separators)." },
            scene: { type: "string", description: "Scene or level that was playing." },
            samples: {
              type: "array",
              description: "Position samples from the run, in time order: { t_ms, position: {x,y,z}, velocity?: {x,y,z}, fps? }.",
              items: { type: "object", properties: { t_ms: { type: "number" }, position: { type: "object" }, velocity: { type: "object" }, fps: { type: "number" } }, required: ["t_ms", "position"] },
            },
            logs: {
              type: "array",
              description: "Engine log lines from the run: { kind: log|warning|error, category, text }.",
              items: { type: "object", properties: { kind: { type: "string" }, category: { type: "string" }, text: { type: "string" } }, required: ["kind", "category", "text"] },
            },
            inputs: {
              type: "array",
              description: "Input events during the run (optional): { t_ms, device: keyboard|gamepad|touch, key?, action?, axis? }.",
              items: { type: "object", properties: { t_ms: { type: "number" }, device: { type: "string" } }, required: ["t_ms", "device"] },
            },
            screenshotPath: { type: "string", description: "Path to a screenshot of the run, when one was taken (optional)." },
            agentPhase: { type: "string", description: "Phase of the exploration agent when the run happened (optional)." },
          },
          required: ["engine", "project", "scene", "samples", "logs"],
        },
      },
      async run(input) {
        try {
          const engine = input.engine === "unity" || input.engine === "unreal" ? input.engine : undefined;
          const project = typeof input.project === "string" ? input.project : "";
          const scene = typeof input.scene === "string" ? input.scene : "";
          if (!engine) return { output: 'Bad engine: expected "unity" or "unreal".', isError: true };
          if (!project || !scene) return { output: "Bad input: project and scene are required.", isError: true };
          // Reject a bad project name up front (the same safe-folder rule saveReceipt uses), even with no anomalies.
          try {
            receiptDir(d.dataDir, project, "2000-01-01");
          } catch (e) {
            return { output: (e as Error).message, isError: true };
          }
          const samples = Array.isArray(input.samples) ? input.samples.map(parseSample).filter((s): s is PositionSample => s !== undefined) : [];
          const logs = Array.isArray(input.logs) ? input.logs.map(parseLog).filter((l): l is TestLine => l !== undefined) : [];
          const inputs = Array.isArray(input.inputs) ? input.inputs.map(parseInput).filter((e): e is InputEvent => e !== undefined) : [];
          void inputs; // Kept for the run record; the detectors work on samples and logs.
          const totalSeconds = samples.length ? Math.max(0, samples[samples.length - 1]!.t_ms) / 1000 : 0;
          const screenshotPath = typeof input.screenshotPath === "string" ? input.screenshotPath : "";
          const agentPhase = typeof input.agentPhase === "string" && input.agentPhase ? input.agentPhase : "playtest";
          const { anomalies } = detectAnomalies(samples, logs);
          const parts: string[] = [];
          const cards: NonNullable<ReturnType<typeof receiptToolOutput>["cards"]> = [];
          for (const anomaly of anomalies) {
            const sample = samples[anomaly.sampleIndex] ?? samples[samples.length - 1];
            if (!sample) continue;
            const receipt = buildReceipt(anomaly, sample, engine, project, scene, logs, screenshotPath, totalSeconds, agentPhase);
            await saveReceipt(d.dataDir, project, receipt);
            const out = receiptToolOutput(receipt);
            parts.push(out.output);
            if (out.cards) cards.push(...out.cards);
          }
          const header = anomalies.length
            ? `${anomalies.length} anomal${anomalies.length === 1 ? "y" : "ies"} found in ${project} / ${scene} (${engine}, ${totalSeconds.toFixed(1)} s): receipts saved.`
            : `No anomalies in ${project} / ${scene} (${engine}, ${totalSeconds.toFixed(1)} s): no receipts saved.`;
          return { output: [header, ...parts].join("\n"), ...(cards.length ? { cards } : {}) };
        } catch (e) {
          return { output: (e as Error).message, isError: true };
        }
      },
    },
  ];
}

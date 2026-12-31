/**
 * `playtest_receipts`: a chat tool that turns one playtest run into saved bug receipts.
 *
 * The run comes as position samples and engine log lines, either inline in the call or in a JSON file inside the
 * chat folder (`{ "samples": [...], "logs": [...] }`, plus optional `engine`, `project`, `scene`, `totalSeconds`,
 * `agentPhase`, `screenshotPath`). The detectors, receipt building and storage all live in `playtest-receipt.ts`;
 * this file only validates the input, calls them, and joins the per-receipt card text into one tool result.
 * No engine or game is started: the tool only reads the given data and writes receipt files.
 */
import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { AgentTool, ToolContext } from "@kesher/agent";
import type { TestLine } from "./blueprint-test.js";
import { buildReceipt, detectAnomalies, receiptToolOutput, saveReceipt, type PositionSample } from "./playtest-receipt.js";

/** A plain object (not an array, not null). */
function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

/**
 * Validates one raw position sample.
 *
 * @param v - The raw value from the call or the JSON file.
 * @returns The sample, or undefined when it is not a usable one.
 */
function asSample(v: unknown): PositionSample | undefined {
  if (!isRecord(v) || !isNum(v.t_ms) || !isRecord(v.position)) return undefined;
  const p = v.position;
  if (!isNum(p.x) || !isNum(p.y) || !isNum(p.z)) return undefined;
  const out: PositionSample = { t_ms: v.t_ms, position: { x: p.x, y: p.y, z: p.z } };
  if (isRecord(v.velocity) && isNum(v.velocity.x) && isNum(v.velocity.y) && isNum(v.velocity.z)) out.velocity = { x: v.velocity.x, y: v.velocity.y, z: v.velocity.z };
  if (isNum(v.fps)) out.fps = v.fps;
  return out;
}

/**
 * Validates one raw engine log line.
 *
 * @param v - The raw value from the call or the JSON file.
 * @returns The log line, or undefined when it is not a usable one.
 */
function asLogLine(v: unknown): TestLine | undefined {
  if (!isRecord(v) || typeof v.category !== "string" || typeof v.text !== "string") return undefined;
  const kind = v.kind === "warning" || v.kind === "error" ? v.kind : "log";
  return { kind, category: v.category, text: v.text };
}

/**
 * Reads a run's JSON file from the chat folder.
 *
 * @param file - The file name, relative to the chat folder (or an absolute path).
 * @param ctx - The tool context (its workspace is the chat folder).
 * @returns The parsed JSON object.
 */
async function readRunFile(file: string, ctx: ToolContext): Promise<Record<string, unknown>> {
  const path = isAbsolute(file) ? file : ctx.workspace ? join(ctx.workspace, file) : file;
  const parsed: unknown = JSON.parse(await readFile(path, "utf-8"));
  if (!isRecord(parsed)) throw new Error(`The run file ${file} does not hold a JSON object.`);
  return parsed;
}

/**
 * The `playtest_receipts` tool: detect anomalies in a playtest run and save one receipt per anomaly.
 *
 * @param dataDir - The data folder receipts are saved under (`<data>/playtest-receipts/<project>/<date>/`).
 */
export function playtestReceiptsTool(dataDir: string): AgentTool {
  return {
    risk: "write",
    spec: {
      name: "playtest_receipts",
      description:
        "Turn a playtest run into saved bug receipts: detect stuck, fall-through, clip, shader-error and fps-drop anomalies from position samples and engine log lines, save one receipt per anomaly, and return the receipt card text. Give the samples and logs inline, or a JSON file inside the chat folder with { samples, logs } (plus optional engine, project, scene, totalSeconds, agentPhase, screenshotPath). No engine or game is started.",
      inputSchema: {
        type: "object",
        properties: {
          engine: { type: "string", enum: ["unity", "unreal"], description: "The engine that ran the test (default unity)." },
          project: { type: "string", description: "Project name (no paths)." },
          scene: { type: "string", description: "Scene or level that was playing." },
          samples: {
            type: "array",
            description: "Position samples: { t_ms, position: { x, y, z }, velocity?: { x, y, z }, fps?: number }.",
            items: { type: "object" },
          },
          logs: {
            type: "array",
            description: "Engine log lines: { kind: 'log' | 'warning' | 'error', category, text }.",
            items: { type: "object" },
          },
          file: { type: "string", description: "JSON file inside the chat folder holding the run ({ samples, logs, ... }); inline fields override it." },
          totalSeconds: { type: "number", description: "Total run duration in seconds (default: the last sample's time)." },
          agentPhase: { type: "string", description: "Phase of the exploration agent (default 'playtest')." },
          screenshotPath: { type: "string", description: "Screenshot path to record on each receipt (default none)." },
        },
      },
    },
    async run(input, ctx) {
      try {
        const fromFile = typeof input.file === "string" && input.file.trim() ? await readRunFile(input.file.trim(), ctx) : {};
        const engine = input.engine === "unreal" || fromFile.engine === "unreal" ? "unreal" : "unity";
        const project = (typeof input.project === "string" && input.project.trim() ? input.project.trim() : typeof fromFile.project === "string" ? fromFile.project.trim() : "") || "";
        const scene = (typeof input.scene === "string" && input.scene.trim() ? input.scene.trim() : typeof fromFile.scene === "string" ? fromFile.scene.trim() : "") || "";
        if (!project) return { output: "Give the project name (or a run file that holds one).", isError: true };
        const rawSamples = Array.isArray(input.samples) ? input.samples : Array.isArray(fromFile.samples) ? fromFile.samples : undefined;
        if (!rawSamples) return { output: "Give the position samples (inline, or in the run file).", isError: true };
        const samples = rawSamples.flatMap((s) => {
          const ok = asSample(s);
          if (!ok) throw new Error("A position sample is missing t_ms or a numeric position { x, y, z }.");
          return [ok];
        });
        const rawLogs = Array.isArray(input.logs) ? input.logs : Array.isArray(fromFile.logs) ? fromFile.logs : Array.isArray(fromFile.log) ? fromFile.log : [];
        const logs = rawLogs.flatMap((l) => {
          const ok = asLogLine(l);
          if (!ok) throw new Error("A log line is missing a string category and text.");
          return [ok];
        });
        const totalSeconds =
          isNum(input.totalSeconds) ? input.totalSeconds : isNum(fromFile.totalSeconds) ? fromFile.totalSeconds : samples.length ? samples[samples.length - 1]!.t_ms / 1000 : 0;
        const agentPhase = (typeof input.agentPhase === "string" && input.agentPhase.trim() ? input.agentPhase.trim() : typeof fromFile.agentPhase === "string" ? fromFile.agentPhase.trim() : "") || "playtest";
        const screenshotPath = (typeof input.screenshotPath === "string" && input.screenshotPath.trim() ? input.screenshotPath.trim() : typeof fromFile.screenshotPath === "string" ? fromFile.screenshotPath.trim() : "") || "";
        const { anomalies } = detectAnomalies(samples, logs);
        if (!anomalies.length) return { output: `No anomalies in the ${project} run (${samples.length} samples, ${logs.length} log lines).` };
        const parts: string[] = [];
        for (const anomaly of anomalies) {
          const sample = samples[anomaly.sampleIndex] ?? samples[samples.length - 1]!;
          const receipt = buildReceipt(anomaly, sample, engine, project, scene, logs, screenshotPath, totalSeconds, agentPhase);
          await saveReceipt(dataDir, project, receipt);
          parts.push(receiptToolOutput(receipt).output);
        }
        return { output: `${anomalies.length} receipt(s) saved for ${project}:\n\n${parts.join("\n\n")}` };
      } catch (e) {
        return { output: e instanceof Error ? e.message : "The playtest receipts failed.", isError: true };
      }
    },
  };
}

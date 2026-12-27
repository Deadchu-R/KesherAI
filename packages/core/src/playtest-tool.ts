/**
 * Chat tool "playtest_receipts": takes a play run's position samples and log lines (a JSON file in the chat
 * folder, or inline), runs the detectors of playtest-receipt.ts, saves one receipt per anomaly and returns
 * the Hebrew and English card text plus a short run summary.
 *
 * Registering the tool in the chat tool registries is done elsewhere; this module only depends on the
 * `PlaytestToolContext` below, never on the registries.
 */
import { readFile, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import type { TestLine } from "./blueprint-test.js";
import {
  buildReceipt,
  detectAnomalies,
  receiptToolOutput,
  saveReceipt,
  type PositionSample,
  type ReceiptToolOutput,
} from "./playtest-receipt.js";

/** Largest run file or inline payload accepted, in bytes. */
export const PLAYTEST_MAX_BYTES = 2_000_000;
/** Most samples and log lines taken from one run. */
const MAX_SAMPLES = 50_000;
const MAX_LOGS = 2_000;
/** Log lines kept in one receipt. */
const LOGS_PER_RECEIPT = 20;

/** The tool's name for the registry. */
export const PLAYTEST_TOOL_NAME = "playtest_receipts";

/** What the model passes in. */
export interface PlaytestToolInput {
  /** Project name (no paths). */
  project: string;
  engine?: "unity" | "unreal";
  scene?: string;
  /** A JSON file inside the chat folder: `{ "samples": [...], "logs": [...] }`. */
  file?: string;
  /** Inline alternative to `file`. */
  samples?: PositionSample[];
  logs?: TestLine[];
}

/** What the tool needs from its host. */
export interface PlaytestToolContext {
  /** Root data directory (receipts go under `<data>/playtest-receipts`). */
  dataDir: string;
  /** The chat's folder; `file` is resolved inside it. */
  chatDir: string;
}

/** The tool result: the card text and the run summary. */
export interface PlaytestToolResult extends ReceiptToolOutput {
  /** Short run summary (bilingual). */
  summary: string;
  receiptIds: string[];
}

/** JSON schema of the tool's input, for the registry. */
export const PLAYTEST_TOOL_SCHEMA = {
  type: "object",
  properties: {
    project: { type: "string", description: "Project name (no paths)" },
    engine: { type: "string", enum: ["unity", "unreal"] },
    scene: { type: "string", description: "Scene or level name" },
    file: { type: "string", description: "JSON file in the chat folder with samples and logs" },
    samples: { type: "array", description: "Inline position samples: { t_ms, position:{x,y,z}, velocity?, fps? }" },
    logs: { type: "array", description: "Inline log lines: { kind, category, text }" },
  },
  required: ["project"],
} as const;

function isSample(v: unknown): v is PositionSample {
  if (typeof v !== "object" || v === null) return false;
  const s = v as Record<string, unknown>;
  const p = s.position as Record<string, unknown> | undefined;
  return (
    typeof s.t_ms === "number" &&
    !!p &&
    typeof p.x === "number" &&
    typeof p.y === "number" &&
    typeof p.z === "number"
  );
}

function isLine(v: unknown): v is TestLine {
  if (typeof v !== "object" || v === null) return false;
  const l = v as Record<string, unknown>;
  return (l.kind === "log" || l.kind === "warning" || l.kind === "error") && typeof l.category === "string" && typeof l.text === "string";
}

/** Reads the run from the file (inside the chat folder, size-capped) or the inline fields. */
async function loadRun(input: PlaytestToolInput, ctx: PlaytestToolContext): Promise<{ samples: PositionSample[]; logs: TestLine[] }> {
  let rawSamples: unknown = input.samples;
  let rawLogs: unknown = input.logs;
  if (input.file) {
    const path = resolve(ctx.chatDir, input.file);
    const rel = relative(resolve(ctx.chatDir), path);
    if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) throw new Error("The file must be inside the chat folder");
    const info = await stat(path);
    if (info.size > PLAYTEST_MAX_BYTES) throw new Error(`Run file too big (${info.size} bytes, max ${PLAYTEST_MAX_BYTES})`);
    const data = JSON.parse(await readFile(path, "utf8")) as { samples?: unknown; logs?: unknown };
    rawSamples = data.samples;
    rawLogs = data.logs;
  } else if (JSON.stringify([rawSamples, rawLogs]).length > PLAYTEST_MAX_BYTES) {
    throw new Error(`Inline run too big (max ${PLAYTEST_MAX_BYTES} bytes); put it in a file in the chat folder`);
  }
  const samples = (Array.isArray(rawSamples) ? rawSamples : []).filter(isSample).slice(0, MAX_SAMPLES);
  const logs = (Array.isArray(rawLogs) ? rawLogs : []).filter(isLine).slice(0, MAX_LOGS);
  if (samples.length === 0 && logs.length === 0) throw new Error("No valid samples or log lines in the run");
  return { samples, logs };
}

/**
 * Runs the detectors over a play run and saves one receipt per anomaly.
 *
 * @param input - The tool input.
 * @param ctx - Data and chat folders.
 * @returns Card text (one block per receipt), the run summary and the receipt ids.
 */
export async function runPlaytestTool(input: PlaytestToolInput, ctx: PlaytestToolContext): Promise<PlaytestToolResult> {
  if (!input.project) throw new Error("project is required");
  const { samples, logs } = await loadRun(input, ctx);
  const { anomalies } = detectAnomalies(samples, logs);
  const totalSeconds = samples.length > 0 ? samples[samples.length - 1]!.t_ms / 1000 : 0;
  const fallback: PositionSample = { t_ms: 0, position: { x: 0, y: 0, z: 0 } };
  const blocks: string[] = [];
  const receiptIds: string[] = [];
  for (const a of anomalies) {
    const sample = samples[a.sampleIndex] ?? samples[0] ?? fallback;
    const receipt = buildReceipt(
      a,
      sample,
      input.engine ?? "unity",
      input.project,
      input.scene ?? "unknown",
      logs.slice(0, LOGS_PER_RECEIPT),
      "",
      totalSeconds,
      "playtest",
    );
    await saveReceipt(ctx.dataDir, input.project, receipt);
    receiptIds.push(receipt.receipt_id);
    blocks.push(receiptToolOutput(receipt).output);
  }
  const summary =
    anomalies.length === 0
      ? `ריצה נקייה · Clean run — ${samples.length} samples, ${logs.length} log lines, ${totalSeconds.toFixed(1)} s`
      : `נמצאו ${anomalies.length} באגים · ${anomalies.length} bug(s) found — ${samples.length} samples, ${logs.length} log lines, ${totalSeconds.toFixed(1)} s`;
  return { output: [summary, ...blocks].join("\n\n"), summary, receiptIds };
}

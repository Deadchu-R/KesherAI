/**
 * Chat tool `playtest_receipts`: runs the playtest detectors over a play run's position stream and log lines,
 * saves one receipt per anomaly and answers with the receipt text.
 *
 * Input comes from files inside the chat's folder or from the lines given in the call. Feeding it from a real
 * Unity or Unreal run stays for later.
 */
import { readFile, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import type { TestLine } from "./blueprint-test.js";
import { isInside } from "./log-reader.js";
import {
  buildReceipt,
  detectAnomalies,
  receiptToolOutput,
  saveReceipt,
  type BugReceipt,
  type PositionSample,
} from "./playtest-receipt.js";

/** What the model passes to the tool. */
export interface PlaytestToolInput {
  /** Project name (no paths). */
  project: string;
  /** Scene or level that was playing. */
  scene?: string;
  /** Engine that ran the test (default unity). */
  engine?: "unity" | "unreal";
  /** A JSON file in the chat's folder: an array of position samples. */
  samples_file?: string;
  /** The position samples themselves. */
  samples?: PositionSample[];
  /** A text file in the chat's folder: one log line per line. */
  log_file?: string;
  /** Log lines (`error LogShaderCompilers: text`) or ready line objects. */
  log_lines?: Array<string | TestLine>;
}

/** Where the tool works. */
export interface PlaytestToolContext {
  /** The chat's folder: input files must be inside it. */
  folder: string;
  /** The data folder that holds `playtest-receipts/`. */
  dataDir: string;
}

/** The tool's answer. */
export interface PlaytestToolResult {
  /** Text the model sees. */
  output: string;
  /** Receipt files written. */
  files: string[];
  /** The receipts. */
  receipts: BugReceipt[];
  /** True when the call was refused or failed. */
  isError?: boolean;
}

const LINE_RE = /^\[?(log|warning|error)\]?[\s:]+([^:\s][^:]*):\s*(.*)$/i;

/**
 * Parses one log line (`error LogShaderCompilers: text`); a line without a kind is a `log` line.
 *
 * @param line - The raw line.
 * @returns The structured line.
 */
export function parseLogLine(line: string): TestLine {
  const m = LINE_RE.exec(line.trim());
  if (m) return { kind: m[1]!.toLowerCase() as TestLine["kind"], category: m[2]!.trim(), text: m[3]! };
  const c = /^([^:\s]+):\s*(.*)$/.exec(line.trim());
  if (c) return { kind: "log", category: c[1]!, text: c[2]! };
  return { kind: "log", category: "Log", text: line.trim() };
}

/** Reads a file only when it is inside the folder (links resolved); throws a short message otherwise. */
async function readInside(folder: string, name: string): Promise<string> {
  const full = resolve(folder, name);
  if (!isInside(folder, full)) throw new Error(`Path outside the chat's folder: ${name}`);
  let real: string;
  try {
    real = await realpath(full);
  } catch {
    throw new Error(`File not found: ${name}`);
  }
  if (!isInside(await realpath(folder), real)) throw new Error(`Path outside the chat's folder: ${name}`);
  return readFile(real, "utf-8");
}

/**
 * Runs the tool.
 *
 * @param input - The call's input.
 * @param ctx - The chat's folder and the data folder.
 * @returns The receipts saved and the text to answer with.
 */
export async function runPlaytestTool(input: PlaytestToolInput, ctx: PlaytestToolContext): Promise<PlaytestToolResult> {
  const fail = (output: string): PlaytestToolResult => ({ output, files: [], receipts: [], isError: true });
  try {
    if (!input.project) return fail("project is required");
    let samples = input.samples ?? [];
    if (input.samples_file) {
      const parsed: unknown = JSON.parse(await readInside(ctx.folder, input.samples_file));
      if (!Array.isArray(parsed)) return fail("samples_file must hold a JSON array of samples");
      samples = parsed as PositionSample[];
    }
    const logs: TestLine[] = (input.log_lines ?? []).map((l) => (typeof l === "string" ? parseLogLine(l) : l));
    if (input.log_file) {
      const text = await readInside(ctx.folder, input.log_file);
      for (const l of text.split(/\r?\n/)) if (l.trim()) logs.push(parseLogLine(l));
    }
    const total = samples.length > 0 ? samples[samples.length - 1]!.t_ms / 1000 : 0;
    const { anomalies } = detectAnomalies(samples, logs);
    if (anomalies.length === 0) return { output: "No anomalies found · לא נמצאו תקלות", files: [], receipts: [] };
    const receipts: BugReceipt[] = [];
    const files: string[] = [];
    const texts: string[] = [];
    for (const a of anomalies) {
      const sample = samples[a.sampleIndex] ?? { t_ms: a.t_ms, position: { x: 0, y: 0, z: 0 } };
      const receipt = buildReceipt(a, sample, input.engine ?? "unity", input.project, input.scene ?? "", logs, "", total, "playtest");
      files.push(await saveReceipt(ctx.dataDir, input.project, receipt));
      receipts.push(receipt);
      texts.push(receiptToolOutput(receipt).output);
    }
    return { output: texts.join("\n\n"), files, receipts };
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
}

/** The tool's name and JSON schema, for whoever registers it. */
export const PLAYTEST_TOOL_DEFINITION = {
  name: "playtest_receipts",
  description:
    "Run the playtest detectors (stuck, fall-through, clip, shader error, FPS drop) over a play run's position stream and log lines; saves a bug receipt for each anomaly.",
  input_schema: {
    type: "object",
    properties: {
      project: { type: "string" },
      scene: { type: "string" },
      engine: { type: "string", enum: ["unity", "unreal"] },
      samples_file: { type: "string", description: "JSON array of {t_ms, position, velocity?, fps?} in the chat's folder" },
      samples: { type: "array", items: { type: "object" } },
      log_file: { type: "string", description: "Text file in the chat's folder, one log line per line" },
      log_lines: { type: "array", items: { type: "string" } },
    },
    required: ["project"],
  },
} as const;

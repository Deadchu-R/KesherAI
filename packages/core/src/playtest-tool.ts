/**
 * Chat tool `playtest_receipts`: takes a play run's position samples and log lines (inline or as a JSON file in
 * the chat folder), runs the detectors of playtest-receipt.ts, saves one receipt per anomaly and returns the
 * receipt cards. It never starts an engine or a game: the run data comes from the caller.
 */
import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import type { TestLine } from "./blueprint-test.js";
import {
  buildReceipt,
  detectAnomalies,
  receiptToolOutput,
  saveReceipt,
  type BugReceipt,
  type PositionSample,
  type ReceiptToolOutput,
} from "./playtest-receipt.js";

/** The data of one play run. */
export interface PlaytestRunData {
  samples: PositionSample[];
  logs: TestLine[];
}

/** Arguments of the tool call. Give `run` inline, or `runFile` (a JSON file `{samples, logs}` in the chat folder). */
export interface PlaytestToolArgs {
  engine: "unity" | "unreal";
  project: string;
  scene: string;
  run?: Partial<PlaytestRunData>;
  /** Path inside the chat folder. */
  runFile?: string;
  /** Screenshot path inside the chat folder (with `/`), shown on each card when given. */
  screenshot?: { path: string; size: number };
  agentPhase?: string;
}

/** What the tool needs from outside (small interface: easy to replace in tests). */
export interface PlaytestToolDeps {
  /** Root data folder; receipts go under `<data>/playtest-receipts/`. */
  dataDir: string;
  /** The chat's folder, the base of `runFile`. */
  chatDir: string;
  /** Reads a text file; defaults to node:fs. */
  readText?: (path: string) => Promise<string>;
}

/** Result of the tool: one output per saved receipt, plus the joined text. */
export interface PlaytestToolResult extends ReceiptToolOutput {
  receipts: BugReceipt[];
  files: string[];
}

/** The tool as a chat registry would list it. */
export const PLAYTEST_TOOL_SPEC = {
  name: "playtest_receipts",
  description:
    "Check a play run (position samples and engine log lines) for stuck player, fall through floor, clipping, shader errors and FPS drops, and save a bug receipt for each. Give the run inline or as a JSON file {samples, logs} in the chat folder.",
  parameters: {
    type: "object",
    properties: {
      engine: { type: "string", enum: ["unity", "unreal"] },
      project: { type: "string" },
      scene: { type: "string" },
      run: { type: "object", description: "{samples: [{t_ms, position:{x,y,z}, velocity?, fps?}], logs: [{kind, category, text}]}" },
      runFile: { type: "string", description: "Path of a JSON run file inside the chat folder" },
      screenshot: { type: "object", description: "{path, size}: screenshot inside the chat folder" },
      agentPhase: { type: "string" },
    },
    required: ["engine", "project", "scene"],
  },
} as const;

/** Reads the run from the inline data or the file; the file must stay inside the chat folder. */
async function loadRun(args: PlaytestToolArgs, deps: PlaytestToolDeps): Promise<PlaytestRunData> {
  let raw: Partial<PlaytestRunData> | undefined = args.run;
  if (!raw) {
    if (!args.runFile) throw new Error("Give `run` or `runFile`.");
    const full = resolve(deps.chatDir, args.runFile);
    const rel = relative(resolve(deps.chatDir), full);
    if (rel.startsWith("..") || isAbsolute(rel)) throw new Error("runFile must be inside the chat folder.");
    const read = deps.readText ?? ((p: string) => readFile(p, "utf-8"));
    raw = JSON.parse(await read(full)) as Partial<PlaytestRunData>;
  }
  if (!Array.isArray(raw.samples ?? [])) throw new Error("run.samples must be a list.");
  if (!Array.isArray(raw.logs ?? [])) throw new Error("run.logs must be a list.");
  return { samples: raw.samples ?? [], logs: raw.logs ?? [] };
}

/**
 * Runs the detectors over a play run, saves a receipt for each anomaly and returns the receipt text and cards.
 *
 * @param args - The tool call arguments.
 * @param deps - Folders (and an optional file reader).
 * @returns The receipts, their files, and the joined `output` and `cards`.
 */
export async function runPlaytestReceipts(args: PlaytestToolArgs, deps: PlaytestToolDeps): Promise<PlaytestToolResult> {
  const { samples, logs } = await loadRun(args, deps);
  const { anomalies } = detectAnomalies(samples, logs);
  const total = samples.length > 0 ? samples[samples.length - 1]!.t_ms / 1000 : 0;
  const receipts: BugReceipt[] = [];
  const files: string[] = [];
  const outputs: ReceiptToolOutput[] = [];
  for (const a of anomalies) {
    const sample = samples[a.sampleIndex] ?? { t_ms: a.t_ms, position: { x: 0, y: 0, z: 0 } };
    const receipt = buildReceipt(a, sample, args.engine, args.project, args.scene, logs, args.screenshot?.path ?? "", total, args.agentPhase ?? "explore");
    files.push(await saveReceipt(deps.dataDir, args.project, receipt));
    receipts.push(receipt);
    outputs.push(receiptToolOutput(receipt, args.screenshot));
  }
  if (outputs.length === 0) {
    return { output: `✅ לא נמצאו תקלות · No anomalies found (${samples.length} samples, ${logs.length} log lines)`, receipts, files };
  }
  const cards = outputs.flatMap((o) => o.cards ?? []);
  const result: PlaytestToolResult = { output: outputs.map((o) => o.output).join("\n\n"), receipts, files };
  if (cards.length > 0) result.cards = cards;
  return result;
}

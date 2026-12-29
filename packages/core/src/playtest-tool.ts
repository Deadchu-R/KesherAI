/**
 * Chat tool for playtest receipts (GE-1): takes a play run's samples and log lines,
 * runs the detectors, saves one receipt per anomaly and returns their text.
 *
 * It does not start an engine or a program; the run is plain input.
 */
import type { TestLine } from "./blueprint-test.js";
import {
  buildReceipt,
  detectAnomalies,
  receiptToolOutput,
  saveReceipt,
  type BugReceipt,
  type PositionSample,
} from "./playtest-receipt.js";

/** Input of the playtest receipts tool. */
export interface PlaytestToolInput {
  /** Project name (no paths). */
  project: string;
  /** Scene or level that was playing. */
  scene: string;
  /** Engine that ran the test. */
  engine: "unity" | "unreal";
  /** Position samples of the run, in time order. */
  samples: PositionSample[];
  /** Engine log lines of the run. */
  logs?: TestLine[];
  /** Detector thresholds to override. */
  config?: Parameters<typeof detectAnomalies>[2];
  /** Phase of the exploration agent (default "exploration"). */
  agentPhase?: string;
}

/** Result of the playtest receipts tool. */
export interface PlaytestToolResult {
  /** Text for the chat: one block per receipt, or a short "no anomalies" line. */
  output: string;
  /** The receipts that were saved. */
  receipts: BugReceipt[];
  /** The files written, in the same order. */
  files: string[];
}

/**
 * Runs the detectors over a play run and saves a receipt for each anomaly.
 *
 * @param dataDir - Root data directory.
 * @param input - The run: samples, log lines, and where it played.
 * @returns The receipts, their files, and the text for the chat.
 */
export async function runPlaytestTool(dataDir: string, input: PlaytestToolInput): Promise<PlaytestToolResult> {
  const logs = input.logs ?? [];
  const { anomalies } = detectAnomalies(input.samples, logs, input.config);
  const last = input.samples[input.samples.length - 1];
  const totalSeconds = last ? last.t_ms / 1000 : 0;
  const receipts: BugReceipt[] = [];
  const files: string[] = [];
  const blocks: string[] = [];
  for (const anomaly of anomalies) {
    const sample = input.samples[anomaly.sampleIndex] ?? last;
    if (!sample) continue;
    const receipt = buildReceipt(
      anomaly,
      sample,
      input.engine,
      input.project,
      input.scene,
      logs,
      "",
      totalSeconds,
      input.agentPhase ?? "exploration",
    );
    files.push(await saveReceipt(dataDir, input.project, receipt));
    receipts.push(receipt);
    blocks.push(receiptToolOutput(receipt).output);
  }
  const output = blocks.length > 0 ? blocks.join("\n\n") : "No anomalies found in this run · לא נמצאו תקלות בריצה";
  return { output, receipts, files };
}

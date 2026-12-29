/**
 * Playtest run to bug receipts tool module.
 *
 * Pure transformation from a playtest run's position samples and engine log
 * lines to structured bug receipts and a short chat-ready summary.
 * No tool registration, engine calls, disk writes, or network access.
 */
import type { FileCardInfo } from "@kesher/shared";
import type { TestLine } from "./blueprint-test.js";
import {
  buildReceipt,
  detectAnomalies,
  receiptToolOutput,
  type BugReceipt,
  type PositionSample,
} from "./playtest-receipt.js";

/** Input describing one playtest run to analyze. */
export interface PlaytestRunInput {
  /** Position samples collected during the run. */
  samples: PositionSample[];
  /** Engine log lines collected during the run. */
  logs: TestLine[];
  /** Engine that ran the test. Defaults to `"unreal"`. */
  engine?: "unity" | "unreal";
  /** Project name (no paths). Defaults to `"unknown"`. */
  project?: string;
  /** Scene or level name. Defaults to `"unknown"`. */
  scene?: string;
  /** Screenshot metadata for receipts and chat preview cards. */
  screenshot?: { path: string; size: number };
  /** Total run duration in seconds. Defaults to the max sample `t_ms / 1000`. */
  totalSeconds?: number;
  /** Phase of the exploration agent. Defaults to `"explore"`. */
  agentPhase?: string;
  /** Optional detector threshold overrides passed to `detectAnomalies`. */
  config?: Parameters<typeof detectAnomalies>[2];
}

/** Output produced from analyzing a playtest run. */
export interface PlaytestRunResult {
  /** Structured bug receipts, one per detected anomaly. */
  receipts: BugReceipt[];
  /** Short bilingual text summary suitable for tool/chat output. */
  output: string;
  /** Image preview cards for detected anomalies, when an image screenshot was given. */
  cards?: FileCardInfo[];
}

/**
 * Analyzes a playtest run's position samples and log lines, returning bug
 * receipts for every detected anomaly and a short summary text.
 *
 * @param input - Playtest run samples, logs, and optional metadata.
 * @returns Detected bug receipts, short output text, and optional image cards.
 */
export function playtestRunToReceipts(input: PlaytestRunInput): PlaytestRunResult {
  const engine = input.engine ?? "unreal";
  const project = input.project ?? "unknown";
  const scene = input.scene ?? "unknown";
  const agentPhase = input.agentPhase ?? "explore";
  const screenshotPath = input.screenshot?.path ?? "";
  const totalSeconds =
    input.totalSeconds ??
    (input.samples.length > 0 ? Math.max(0, ...input.samples.map((s) => s.t_ms)) / 1000 : 0);

  const { anomalies } = detectAnomalies(input.samples, input.logs, input.config);
  if (anomalies.length === 0) {
    return {
      receipts: [],
      output: `✅ לא נמצאו תקלות · No anomalies found (${project} / ${scene} · ${totalSeconds.toFixed(1)} s)`,
    };
  }

  const receipts: BugReceipt[] = [];
  const texts: string[] = [];
  const cards: FileCardInfo[] = [];

  for (const anomaly of anomalies) {
    const sample: PositionSample = input.samples[anomaly.sampleIndex] ?? {
      t_ms: anomaly.t_ms,
      position: { x: 0, y: 0, z: 0 },
    };
    const receipt = buildReceipt(
      anomaly,
      sample,
      engine,
      project,
      scene,
      input.logs,
      screenshotPath,
      totalSeconds,
      agentPhase,
    );
    const toolOut = receiptToolOutput(receipt, input.screenshot);
    receipts.push(receipt);
    texts.push(toolOut.output);
    if (toolOut.cards) cards.push(...toolOut.cards);
  }

  const output =
    receipts.length === 1
      ? texts[0]!
      : [`נמצאו ${receipts.length} תקלות · ${receipts.length} anomalies found`, ...texts].join("\n\n");

  const result: PlaytestRunResult = { receipts, output };
  if (cards.length > 0) result.cards = cards;
  return result;
}

/**
 * Chat tool `playtest_receipts`: turns a playtest run (position samples and engine log lines) into bug receipts.
 * Receipts are written only inside the data folder; a screenshot path from the model must be inside the project.
 */
import type { AgentTool } from "@kesher/agent";
import { isAbsolute, relative, resolve } from "node:path";
import { playtestRunToReceipts, type PlaytestRunInput } from "../playtest-tool.js";
import { saveReceipt } from "../playtest-receipt.js";

/** What the tool needs from the app. */
export interface PlaytestReceiptsDeps {
  /** The data folder (receipts are written under it). */
  dataDir: string;
  /** The project folder in use; screenshot paths must be inside it. */
  projectDir: () => string | undefined;
}

const inside = (root: string, p: string): boolean => {
  const rel = relative(resolve(root), resolve(root, p));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
};

/**
 * Builds the `playtest_receipts` tool.
 *
 * @param deps - Data folder and the project folder in use.
 */
export function playtestReceiptsTool(deps: PlaytestReceiptsDeps): AgentTool {
  return {
    risk: "read",
    spec: {
      name: "playtest_receipts",
      description:
        "Finds bugs in a playtest run (fall through the world, stuck, teleport, FPS drops, log errors) from position samples and log lines, and returns bug receipts. Receipts are kept in KesherAI's data folder. A screenshot path must be inside the project.",
      inputSchema: {
        type: "object",
        properties: {
          samples: { type: "array", description: "Position samples: {t_ms, position:{x,y,z}, velocity?, fps?}." },
          logs: { type: "array", description: "Engine log lines: {kind, category, text}." },
          engine: { type: "string", enum: ["unity", "unreal"] },
          project: { type: "string", description: "Project name (no path)." },
          scene: { type: "string", description: "Scene or level name." },
          screenshot: { type: "object", description: "{path, size}: a picture inside the project." },
          totalSeconds: { type: "number" },
          agentPhase: { type: "string" },
        },
        required: ["samples"],
      },
    },
    run: async (input) => {
      const run: PlaytestRunInput = {
        samples: Array.isArray(input.samples) ? (input.samples as PlaytestRunInput["samples"]) : [],
        logs: Array.isArray(input.logs) ? (input.logs as PlaytestRunInput["logs"]) : [],
      };
      if (input.engine === "unity" || input.engine === "unreal") run.engine = input.engine;
      if (typeof input.project === "string") run.project = input.project;
      if (typeof input.scene === "string") run.scene = input.scene;
      if (typeof input.totalSeconds === "number") run.totalSeconds = input.totalSeconds;
      if (typeof input.agentPhase === "string") run.agentPhase = input.agentPhase;
      const shot = input.screenshot as { path?: unknown; size?: unknown } | undefined;
      if (shot && typeof shot.path === "string") {
        const root = deps.projectDir();
        if (!root || !inside(root, shot.path)) throw new Error("The screenshot path must be inside the project folder.");
        run.screenshot = { path: shot.path, size: typeof shot.size === "number" ? shot.size : 0 };
      }
      const result = playtestRunToReceipts(run);
      const name = run.project ?? "unknown";
      for (const r of result.receipts) await saveReceipt(deps.dataDir, name, r);
      return { output: result.output, ...(result.cards ? { cards: result.cards } : {}) };
    },
  };
}

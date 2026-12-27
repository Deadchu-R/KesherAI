/**
 * The chat's `playtest_receipts` tool: takes the position samples and log lines of a play run (as a run gives them),
 * runs the playtest detectors (stuck, fall-through, clip, shader error, fps drop), saves one receipt per anomaly under
 * the data folder and returns each receipt's card text. It never starts a game or an engine.
 */
import type { AgentTool } from "@kesher/agent";
import type { TestLine } from "./blueprint-test.js";
import { buildReceipt, detectAnomalies, receiptToolOutput, saveReceipt, type PositionSample } from "./playtest-receipt.js";

/** The one line the model gets when the tool is offered. */
export const PLAYTEST_NOTE = "playtest_receipts turns the position samples and log lines of a play run into bug receipts (STUCK, FALL_THROUGH, CLIP, SHADER_ERROR, FPS_DROP), saves them and shows a card for each; it does not run the game.";

/** What the tool needs. */
export interface PlaytestToolDeps {
  /** Root data folder (receipts go to `<data>/playtest-receipts/...`). */
  dataDir: string;
}

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Reads the samples the model passed; entries that are not well formed are skipped. */
function readSamples(raw: unknown): PositionSample[] {
  if (!Array.isArray(raw)) return [];
  const out: PositionSample[] = [];
  for (const r of raw) {
    const s = r as Record<string, unknown> | null;
    const p = s?.position as Record<string, unknown> | undefined;
    if (!s || !p || !num(s.t_ms) || !num(p.x) || !num(p.y) || !num(p.z)) continue;
    const v = s.velocity as Record<string, unknown> | undefined;
    out.push({
      t_ms: s.t_ms,
      position: { x: p.x, y: p.y, z: p.z },
      ...(v && num(v.x) && num(v.y) && num(v.z) ? { velocity: { x: v.x, y: v.y, z: v.z } } : {}),
      ...(num(s.fps) ? { fps: s.fps } : {}),
    });
  }
  return out.sort((a, b) => a.t_ms - b.t_ms);
}

/** Reads the log lines the model passed. */
function readLogs(raw: unknown): TestLine[] {
  if (!Array.isArray(raw)) return [];
  const out: TestLine[] = [];
  for (const r of raw) {
    const l = r as Record<string, unknown> | null;
    if (!l || typeof l.text !== "string") continue;
    const kind = l.kind === "error" || l.kind === "warning" ? l.kind : "log";
    out.push({ kind, category: typeof l.category === "string" ? l.category : "", text: l.text });
  }
  return out;
}

/** A safe folder name for the project (falls back to `project`). */
function projectName(v: unknown): string {
  const s = typeof v === "string" ? v.trim() : "";
  return s && /^(?!\.{1,2}$)[^/\\:*?"<>|]{1,120}$/.test(s) ? s : "project";
}

/**
 * The tool.
 *
 * @param d - Where receipts are saved.
 * @returns `playtest_receipts`.
 */
export function playtestTool(d: PlaytestToolDeps): AgentTool {
  return {
    risk: "write",
    spec: {
      name: "playtest_receipts",
      description: "Find bugs in a play run and save a receipt for each. Give the run's `samples` (position over time: t_ms, position {x,y,z}, optional velocity {x,y,z} and fps) and its engine `log` lines (kind log/warning/error, category, text). Detects STUCK (not moving), FALL_THROUGH (below the floor), CLIP (jumped too fast between samples, through a wall), SHADER_ERROR (shader errors in the log) and FPS_DROP; saves a receipt for each under the data folder and returns a card text per receipt.",
      inputSchema: {
        type: "object",
        properties: {
          project: { type: "string", description: "Project name (no path)." },
          scene: { type: "string", description: "Scene or level that was playing." },
          engine: { type: "string", enum: ["unity", "unreal"] },
          samples: { type: "array", items: { type: "object" }, description: "Position samples: { t_ms, position: {x,y,z}, velocity?: {x,y,z}, fps? }." },
          log: { type: "array", items: { type: "object" }, description: "Engine log lines: { kind: log|warning|error, category, text }." },
        },
        required: ["samples"],
      },
    },
    preview: async (input) => `Check a play run of ${String(input.project ?? "the project")} for bugs and save receipts.`,
    async run(input) {
      const samples = readSamples(input.samples), logs = readLogs(input.log);
      if (!samples.length && !logs.length) return { output: "playtest_receipts needs samples or log lines from a play run." };
      const project = projectName(input.project), scene = typeof input.scene === "string" && input.scene ? input.scene : "unknown";
      const engine = input.engine === "unreal" ? "unreal" : "unity";
      const { anomalies } = detectAnomalies(samples, logs);
      if (!anomalies.length) return { output: `No bugs found in ${samples.length} samples and ${logs.length} log lines.` };
      const total = samples.length ? samples[samples.length - 1]!.t_ms / 1000 : 0;
      const trace = logs.filter((l) => l.kind !== "log").slice(0, 20);
      const parts: string[] = [], cards: NonNullable<Awaited<ReturnType<AgentTool["run"]>>["cards"]> = [];
      for (const a of anomalies) {
        const sample = samples[a.sampleIndex] ?? samples[0] ?? { t_ms: 0, position: { x: 0, y: 0, z: 0 } };
        const receipt = buildReceipt(a, sample, engine, project, scene, trace, "", total, "replay");
        await saveReceipt(d.dataDir, project, receipt);
        const card = receiptToolOutput(receipt);
        parts.push(card.output);
        if (card.cards) cards.push(...card.cards);
      }
      return { output: `${anomalies.length} bug receipt${anomalies.length === 1 ? "" : "s"} saved.\n\n${parts.join("\n\n")}`, ...(cards.length ? { cards } : {}) };
    },
  };
}

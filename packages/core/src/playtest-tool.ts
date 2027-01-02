/**
 * The chat tool `playtest_detect` (GE-1): reads the samples of a recorded playtest run from a file in the chat's
 * folder, runs the detectors of playtest-receipt.ts (STUCK, FALL_THROUGH, CLIP, SHADER_ERROR, FPS_DROP) and writes
 * one receipt per finding. It never starts an engine or a program; it only reads the file.
 *
 * Not registered here: `playtestToolGroup` gives the tools and the prompt lines, and the merger adds them to the
 * chat's tool list.
 */
import { readFile, stat } from "node:fs/promises";
import { resolveInWorkspace, type AgentTool, type ToolOutput } from "@kesher/agent";
import type { TestLine } from "./blueprint-test.js";
import {
  buildReceipt,
  detectAnomalies,
  receiptToolOutput,
  saveReceipt,
  type PositionSample,
} from "./playtest-receipt.js";

/** Biggest run file the tool reads. */
const MAX_RUN_BYTES = 5_000_000;
/** Log lines kept in a receipt. */
const TRACE_LINES = 10;

/** A recorded run, as the file holds it. */
export interface RecordedRun {
  project: string;
  scene?: string;
  engine?: "unity" | "unreal";
  /** Positions over time (and FPS, and velocity when the game recorded it). */
  samples: PositionSample[];
  /** Engine log lines. */
  logs?: TestLine[];
  /** Total seconds of the run; the last sample's time when missing. */
  total_seconds?: number;
}

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/**
 * Checks and cleans a parsed run file.
 *
 * @param raw - The parsed JSON.
 * @returns The run.
 * @throws When the file is not a run: no project, or samples that are not `{t_ms, position}`.
 */
export function parseRun(raw: unknown): RecordedRun {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== "object") throw new Error("The run file must be a JSON object.");
  if (typeof r["project"] !== "string" || !r["project"]) throw new Error('The run file needs a "project" name.');
  if (!Array.isArray(r["samples"])) throw new Error('The run file needs a "samples" list.');
  const samples: PositionSample[] = [];
  for (const s of r["samples"] as Record<string, unknown>[]) {
    const p = s?.["position"] as Record<string, unknown> | undefined;
    if (!s || !num(s["t_ms"]) || !p || !num(p["x"]) || !num(p["y"]) || !num(p["z"])) throw new Error("Every sample needs t_ms and position {x, y, z} (numbers).");
    const sample: PositionSample = { t_ms: s["t_ms"], position: { x: p["x"], y: p["y"], z: p["z"] } };
    if (num(s["fps"])) sample.fps = s["fps"];
    const v = s["velocity"] as Record<string, unknown> | undefined;
    if (v && num(v["x"]) && num(v["y"]) && num(v["z"])) sample.velocity = { x: v["x"], y: v["y"], z: v["z"] };
    samples.push(sample);
  }
  samples.sort((a, b) => a.t_ms - b.t_ms);
  const logs: TestLine[] = [];
  for (const l of Array.isArray(r["logs"]) ? (r["logs"] as Record<string, unknown>[]) : []) {
    if (!l || typeof l["text"] !== "string") continue;
    const kind = l["kind"] === "error" || l["kind"] === "warning" ? l["kind"] : "log";
    logs.push({ kind, category: typeof l["category"] === "string" ? l["category"] : "", text: l["text"] });
  }
  return {
    project: r["project"],
    scene: typeof r["scene"] === "string" ? r["scene"] : undefined,
    engine: r["engine"] === "unreal" ? "unreal" : "unity",
    samples,
    logs,
    total_seconds: num(r["total_seconds"]) ? r["total_seconds"] : undefined,
  };
}

/** Fills in the velocity of samples that have none, from the distance to the sample before (m/s). */
function withVelocity(samples: PositionSample[]): PositionSample[] {
  return samples.map((s, i) => {
    if (s.velocity || i === 0) return s;
    const a = samples[i - 1]!;
    const dt = (s.t_ms - a.t_ms) / 1000;
    if (dt <= 0) return s;
    return { ...s, velocity: { x: (s.position.x - a.position.x) / dt, y: (s.position.y - a.position.y) / dt, z: (s.position.z - a.position.z) / dt } };
  });
}

/**
 * Runs the detectors over a run and saves one receipt per finding.
 *
 * @param dataDir - Root data directory (receipts go under `playtest-receipts/`).
 * @param run - The recorded run.
 * @returns The tool result: one card text per receipt.
 */
export async function detectAndSave(dataDir: string, run: RecordedRun): Promise<ToolOutput> {
  const samples = withVelocity(run.samples);
  const logs = run.logs ?? [];
  const { anomalies } = detectAnomalies(samples, logs);
  if (!anomalies.length) return { output: `No problems found in ${samples.length} samples and ${logs.length} log lines. / לא נמצאו בעיות.` };
  const total = run.total_seconds ?? (samples.length ? samples[samples.length - 1]!.t_ms / 1000 : 0);
  const blank: PositionSample = { t_ms: 0, position: { x: 0, y: 0, z: 0 } };
  const parts: string[] = [];
  for (const a of anomalies) {
    const trace = a.kind === "SHADER_ERROR" ? logs.filter((l) => l.kind === "error" && /shader/i.test(l.category)) : logs;
    const receipt = buildReceipt(a, samples[a.sampleIndex] ?? samples[0] ?? blank, run.engine ?? "unity", run.project, run.scene ?? "unknown", trace.slice(0, TRACE_LINES), "", total, "recorded-run");
    await saveReceipt(dataDir, run.project, receipt);
    parts.push(receiptToolOutput(receipt).output);
  }
  return { output: `${anomalies.length} receipt(s) written:\n\n${parts.join("\n\n")}` };
}

/**
 * Makes the `playtest_detect` tool.
 *
 * @param dataDir - Root data directory for the receipts.
 * @returns The tool.
 */
export function makePlaytestDetectTool(dataDir: string): AgentTool {
  return {
    spec: {
      name: "playtest_detect",
      description:
        'Finds bugs in a recorded playtest run and writes a bug receipt for each: STUCK (no movement for 5 s), FALL_THROUGH (below the kill height), CLIP (moved faster than possible between two samples), SHADER_ERROR (shader error lines in the log), FPS_DROP (FPS under 15 for several samples). Reads a JSON file in the chat folder: {"project", "scene", "engine", "samples": [{"t_ms", "position": {x,y,z}, "fps"?}], "logs": [{"kind","category","text"}]}. It does not start the game.',
      inputSchema: {
        type: "object",
        properties: { path: { type: "string", description: "The run file, relative to the chat folder." } },
        required: ["path"],
      },
    },
    risk: "write",
    async run(input, ctx) {
      if (!ctx.workspace) throw new Error("This chat has no folder to read the run from.");
      const path = typeof input["path"] === "string" ? input["path"] : "";
      if (!path) throw new Error("path is required.");
      const full = await resolveInWorkspace(ctx.workspace, path);
      const st = await stat(full).catch(() => undefined);
      if (!st?.isFile()) throw new Error(`${path} is not a file.`);
      if (st.size > MAX_RUN_BYTES) throw new Error(`${path} is too big (over ${MAX_RUN_BYTES / 1_000_000} MB).`);
      let raw: unknown;
      try {
        raw = JSON.parse(await readFile(full, "utf-8"));
      } catch {
        throw new Error(`${path} is not valid JSON.`);
      }
      return detectAndSave(dataDir, parseRun(raw));
    },
  };
}

/**
 * The tools and prompt lines for the merger to add to the chat (structurally a `ToolGroup` of chat-tool-groups.ts).
 *
 * @param dataDir - Root data directory for the receipts.
 * @returns The group.
 */
export function playtestToolGroup(dataDir: string): { tools: AgentTool[]; notes: string[] } {
  return {
    tools: [makePlaytestDetectTool(dataDir)],
    notes: ["After a playtest run was recorded to a JSON file in the chat folder, playtest_detect finds stuck, fall-through, clipping, shader and FPS problems in it and writes a receipt for each."],
  };
}

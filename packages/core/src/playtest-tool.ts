/**
 * The chat's `playtest_receipts` tool: takes the position samples and engine log lines of a play run (as JSON input, or a
 * JSON file in the chat's folder), runs the playtest detectors (stuck, fall through, clip, FPS drop, shader error), saves one
 * receipt per anomaly and returns their text. It never starts an engine: the run was recorded elsewhere.
 */
import { readFile, stat } from "node:fs/promises";
import { resolveInWorkspace, type AgentTool } from "@kesher/agent";
import type { TestLine } from "./blueprint-test.js";
import { buildReceipt, detectAnomalies, receiptToolOutput, saveReceipt, type PositionSample } from "./playtest-receipt.js";

/** Biggest run file read (bytes). */
const MAX_RUN_BYTES = 8 * 1024 * 1024;

/** What the tool needs. */
export interface PlaytestToolDeps {
  /** Root data directory the receipts are saved under. */
  dataDir: string;
}

/** A play run as the tool reads it. */
interface RunData { samples: PositionSample[]; logs: TestLine[] }

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Keeps the samples that have the needed fields. */
function cleanSamples(raw: unknown): PositionSample[] {
  if (!Array.isArray(raw)) return [];
  const out: PositionSample[] = [];
  type Vec = Partial<Record<"x" | "y" | "z", unknown>> | undefined;
  for (const s of raw as ({ t_ms?: unknown; position?: Vec; velocity?: Vec; fps?: unknown } | null)[]) {
    const p = s?.position;
    if (!s || !isNum(s.t_ms) || !p || !isNum(p.x) || !isNum(p.y) || !isNum(p.z)) continue;
    const v = s.velocity;
    out.push({
      t_ms: s.t_ms,
      position: { x: p.x, y: p.y, z: p.z },
      ...(v && isNum(v.x) && isNum(v.y) && isNum(v.z) ? { velocity: { x: v.x, y: v.y, z: v.z } } : {}),
      ...(isNum(s.fps) ? { fps: s.fps } : {}),
    });
  }
  return out.sort((a, b) => a.t_ms - b.t_ms);
}

/** Keeps the log lines that have the needed fields. */
function cleanLogs(raw: unknown): TestLine[] {
  if (!Array.isArray(raw)) return [];
  const out: TestLine[] = [];
  for (const l of raw as Record<string, unknown>[]) {
    if (!l || typeof l.text !== "string") continue;
    const kind = l.kind === "error" || l.kind === "warning" ? l.kind : "log";
    out.push({ kind, category: typeof l.category === "string" ? l.category : "", text: l.text });
  }
  return out;
}

/**
 * Reads a run from the tool's input.
 *
 * @param input - The tool input: `samples` and `logs`, or `file`.
 * @param workspace - The chat's folder (for `file`).
 * @returns The run, or a message for the model.
 */
async function readRun(input: Record<string, unknown>, workspace: string | undefined): Promise<RunData | { output: string }> {
  let src: Record<string, unknown> = input;
  if (typeof input.file === "string" && input.file) {
    if (!workspace || !/\.json$/i.test(input.file)) return { output: "playtest_receipts needs a .json file in this chat's folder." };
    const path = await resolveInWorkspace(workspace, input.file).catch(() => undefined);
    const info = path ? await stat(path).catch(() => undefined) : undefined;
    if (!path || !info?.isFile()) return { output: `Could not find ${input.file} in this chat's folder.` };
    if (info.size > MAX_RUN_BYTES) return { output: "That run file is too big to read here." };
    try {
      const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { output: "The run file must be a JSON object with samples and logs." };
      src = parsed as Record<string, unknown>;
    } catch {
      return { output: "The run file is not valid JSON." };
    }
  }
  const samples = cleanSamples(src.samples), logs = cleanLogs(src.logs);
  if (!samples.length && !logs.length) return { output: "playtest_receipts needs the run's `samples` (t_ms, position) or `logs`, or a `file` with them." };
  return { samples, logs };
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
      description: "Turn a recorded play run of a game into bug receipts. Give the run's `samples` (position samples: t_ms, position {x,y,z}, optional velocity and fps) and `logs` (engine lines: kind log|warning|error, category, text), or a `file` (.json with both) in this chat's folder. Finds a stuck player, falling through the floor, clipping through a wall, FPS drops and shader errors, saves one receipt for each and returns their text. It does not start an engine.",
      inputSchema: {
        type: "object",
        properties: {
          samples: { type: "array", items: { type: "object" }, description: "Position samples of the run." },
          logs: { type: "array", items: { type: "object" }, description: "Engine log lines of the run." },
          file: { type: "string", description: "A .json file in this chat's folder with `samples` and `logs`." },
          project: { type: "string", description: "Project name (letters, digits, - and _; default \"game\")." },
          scene: { type: "string", description: "Scene or level that was playing." },
          engine: { type: "string", enum: ["unity", "unreal"] },
        },
      },
    },
    preview: async (input) => `Find bugs in a play run${typeof input.file === "string" ? ` (${input.file})` : ""} and save receipts for them.`,
    async run(input, ctx) {
      const run = await readRun(input, ctx.workspace);
      if ("output" in run) return run;
      const project = typeof input.project === "string" && input.project ? input.project : "game";
      const scene = typeof input.scene === "string" && input.scene ? input.scene : "unknown";
      const engine = input.engine === "unreal" ? "unreal" : "unity";
      const { anomalies } = detectAnomalies(run.samples, run.logs);
      if (!anomalies.length) return { output: "No bug found in this run (no stuck stretch, fall, clip, FPS drop or shader error)." };
      const totalSeconds = run.samples.length ? run.samples[run.samples.length - 1]!.t_ms / 1000 : 0;
      const texts: string[] = [];
      try {
        for (const a of anomalies) {
          const sample = run.samples[a.sampleIndex] ?? { t_ms: a.t_ms, position: { x: 0, y: 0, z: 0 } };
          const trace = a.kind === "SHADER_ERROR" ? run.logs.filter((l) => l.kind === "error") : run.logs.slice(-5);
          const receipt = buildReceipt(a, sample, engine, project, scene, trace, "", totalSeconds, "recorded run");
          await saveReceipt(d.dataDir, project, receipt);
          texts.push(receiptToolOutput(receipt).output);
        }
      } catch (e) {
        return { output: `Could not save the receipts: ${e instanceof Error ? e.message : "unknown error"}` };
      }
      return { output: `${anomalies.length} bug${anomalies.length === 1 ? "" : "s"} found, receipts saved.\n\n${texts.join("\n\n")}` };
    },
  };
}

/**
 * The chat's `playtest_receipts` tool: feeds a recorded playtest (a JSONL position stream and an optional engine log, both
 * files in the chat's folder) to the anomaly detectors of playtest-receipt.ts and saves one bug receipt per anomaly found.
 * It only reads the two files; it never starts an engine or a program. Receipts go under the data folder (see
 * `receiptDir`), and the answer is the receipts' chat text in Hebrew and English.
 */
import { readFile, stat } from "node:fs/promises";
import type { AgentTool } from "@kesher/agent";
import { resolveInWorkspace } from "@kesher/agent";
import type { TestLine } from "./blueprint-test.js";
import { buildReceipt, detectAnomalies, receiptToolOutput, saveReceipt, type PositionSample } from "./playtest-receipt.js";

/** The one line the model gets when the tool is offered. */
export const PLAYTEST_RECEIPTS_NOTE = "playtest_receipts reads a recorded playtest from this chat's folder (a JSONL position stream, and optionally an engine log) and saves one bug receipt for each problem it finds (stuck player, falling through the floor, clipping through a wall, low FPS, shader errors); it never starts the game.";

/** The biggest file the tool reads (bytes). */
const MAX_BYTES = 20 * 1024 * 1024;

/** What the tool needs. */
export interface PlaytestToolDeps {
  /** Root data folder where the receipts are saved. */
  dataDir: string;
}

type ToolCtx = Parameters<AgentTool["run"]>[1];

/**
 * Reads the position stream: one JSON object per line (`t_ms`, `position`, optional `velocity` and `fps`). Lines that are
 * not valid samples are skipped.
 *
 * @param text - The file's text.
 * @returns The samples in file order.
 */
export function parsePositionStream(text: string): PositionSample[] {
  const out: PositionSample[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let v: unknown;
    try { v = JSON.parse(line); } catch { continue; }
    const s = v as Partial<PositionSample> | null;
    const p = s?.position;
    if (!s || typeof s.t_ms !== "number" || !p || ![p.x, p.y, p.z].every(Number.isFinite)) continue;
    out.push(s as PositionSample);
  }
  return out;
}

/**
 * Reads the engine log: a line is either a JSON `{kind, category, text}` or plain text (an "error" or "warn" in it sets the
 * kind, and a leading `[Category]` or `Category:` sets the category).
 *
 * @param text - The file's text.
 * @returns The log lines.
 */
export function parseLogLines(text: string): TestLine[] {
  const out: TestLine[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const v = JSON.parse(line) as Partial<TestLine> | null;
      if (v && typeof v === "object" && typeof v.text === "string") {
        out.push({ kind: v.kind === "error" || v.kind === "warning" ? v.kind : "log", category: String(v.category ?? "Log"), text: v.text });
        continue;
      }
    } catch { /* plain text */ }
    const m = /^\s*(?:\[([^\]]+)\]|([A-Za-z][\w.]*):)\s*(.*)$/.exec(line);
    out.push({ kind: /error/i.test(line) ? "error" : /warn/i.test(line) ? "warning" : "log", category: m?.[1] ?? m?.[2] ?? "Log", text: m?.[3] ?? line.trim() });
  }
  return out;
}

/**
 * Reads a text file inside the chat's folder, or says why it could not.
 *
 * @param ctx - The tool's context (its `workspace` is set).
 * @param rel - The path the model gave.
 * @returns The text, or a message for the model.
 */
async function readInside(ctx: ToolCtx, rel: string): Promise<{ text: string } | { error: string }> {
  const path = await resolveInWorkspace(ctx.workspace!, rel).catch(() => undefined);
  if (!path) return { error: `${rel} is outside this chat's folder.` };
  const info = await stat(path).catch(() => undefined);
  if (!info?.isFile()) return { error: `Could not find ${rel} in this chat's folder.` };
  if (info.size > MAX_BYTES) return { error: `${rel} is too big to read here.` };
  return { text: await readFile(path, "utf8") };
}

/**
 * The tool.
 *
 * @param d - Where receipts are saved.
 * @returns `playtest_receipts`.
 */
export function playtestReceiptsTool(d: PlaytestToolDeps): AgentTool {
  return {
    risk: "write",
    spec: {
      name: "playtest_receipts",
      description: "Find bugs in a recorded playtest and save a bug receipt for each. Reads a JSONL position stream (one object per line: t_ms, position {x,y,z}, optional velocity {x,y,z} and fps) and an optional engine log (JSONL {kind,category,text} or plain lines), both in this chat's folder. Runs the detectors (stuck, fall through the floor, clip through a wall, FPS drop, shader error) and returns one short Hebrew and English card per anomaly.",
      inputSchema: {
        type: "object",
        properties: {
          project: { type: "string", description: "The game project's name (letters, digits, - _ .)." },
          stream: { type: "string", description: "A .jsonl position stream in this chat's folder." },
          log: { type: "string", description: "Optional engine log file in this chat's folder." },
          engine: { type: "string", enum: ["unity", "unreal"], description: "The engine that ran the test (default unity)." },
          scene: { type: "string", description: "Scene or level name (optional)." },
        },
        required: ["project", "stream"],
      },
    },
    preview: async (input) => `Check ${String(input.stream ?? "a playtest stream")} for bugs and save receipts.`,
    async run(input, ctx) {
      if (!ctx.workspace) return { output: "playtest_receipts needs a chat folder." };
      if (typeof input.project !== "string" || !/^[\w.-]+$/.test(input.project)) return { output: "playtest_receipts needs a project name (letters, digits, - _ .)." };
      if (typeof input.stream !== "string" || !input.stream) return { output: "playtest_receipts needs a position stream file in this chat's folder." };
      const stream = await readInside(ctx, input.stream);
      if ("error" in stream) return { output: stream.error };
      let logs: TestLine[] = [];
      if (typeof input.log === "string" && input.log) {
        const log = await readInside(ctx, input.log);
        if ("error" in log) return { output: log.error };
        logs = parseLogLines(log.text);
      }
      const samples = parsePositionStream(stream.text);
      if (!samples.length) return { output: "No position samples in that stream, so no receipt was made. / לא נמצאו דגימות מיקום, לא נוצרה קבלה." };
      const { anomalies } = detectAnomalies(samples, logs);
      if (!anomalies.length) return { output: `No problems found in ${samples.length} samples. / לא נמצאו בעיות ב-${samples.length} דגימות.` };
      const engine = input.engine === "unreal" ? "unreal" : "unity";
      const scene = typeof input.scene === "string" && input.scene ? input.scene : "unknown";
      const total = (samples[samples.length - 1]!.t_ms - samples[0]!.t_ms) / 1000;
      const parts: string[] = [];
      for (const a of anomalies) {
        const receipt = buildReceipt(a, samples[a.sampleIndex] ?? samples[0]!, engine, input.project, scene, logs.slice(0, 20), "", total, "recorded");
        const file = await saveReceipt(d.dataDir, input.project, receipt);
        parts.push(`${receiptToolOutput(receipt).output}\nfile: ${file}`);
      }
      return { output: parts.join("\n\n") };
    },
  };
}

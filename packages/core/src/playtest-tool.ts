/**
 * Chat tools for playtest receipts (GE-1): `playtest_receipts_make` runs the detectors of playtest-receipt.ts over a
 * run (position samples and log lines the engine tool gave) and saves one receipt per anomaly; `playtest_receipts_list`
 * lists the saved receipts of a project, optionally for one date.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentTool } from "@kesher/agent";
import type { TestLine } from "./blueprint-test.js";
import {
  buildReceipt,
  detectAnomalies,
  findReceiptFiles,
  receiptToolOutput,
  saveReceipt,
  type BugReceipt,
  type PositionSample,
} from "./playtest-receipt.js";

/** One line for the system prompt. */
export const PLAYTEST_NOTE = "Playtest receipts: playtest_receipts_make turns a run (position samples + log lines) into saved bug receipts; playtest_receipts_list lists them for a project and date.";

const KINDS = ["log", "warning", "error"];

/** Keeps the log lines that have the right shape. */
function cleanLogs(raw: unknown): TestLine[] {
  if (!Array.isArray(raw)) return [];
  const out: TestLine[] = [];
  for (const l of raw as Record<string, unknown>[]) {
    if (l && typeof l.text === "string") out.push({ kind: KINDS.includes(String(l.kind)) ? (l.kind as TestLine["kind"]) : "log", category: String(l.category ?? ""), text: l.text });
  }
  return out;
}

/** Keeps the samples that have a time and a position. */
function cleanSamples(raw: unknown): PositionSample[] {
  if (!Array.isArray(raw)) return [];
  return (raw as PositionSample[]).filter((s) => s && typeof s.t_ms === "number" && s.position && typeof s.position.x === "number");
}

/**
 * The playtest receipt tools.
 *
 * @param dataDir - Root data directory (receipts go under its playtest-receipts folder).
 * @returns The make tool and the list tool.
 */
export function playtestTools(dataDir: string): AgentTool[] {
  return [
    {
      risk: "write",
      spec: {
        name: "playtest_receipts_make",
        description: "Find bugs in a playtest run (player stuck, fell through the floor, clipped through geometry, shader errors, FPS drops) and save one bug receipt for each. Give the position samples and the engine log lines the engine tool returned.",
        inputSchema: {
          type: "object",
          properties: {
            project: { type: "string", description: "Project name (letters, digits, - and _)." },
            engine: { type: "string", enum: ["unity", "unreal"] },
            scene: { type: "string", description: "Scene or level that was playing." },
            samples: { type: "array", description: "Position samples: { t_ms, position: {x,y,z}, velocity?: {x,y,z}, fps? }.", items: { type: "object" } },
            logs: { type: "array", description: "Engine log lines: { kind: log|warning|error, category, text }.", items: { type: "object" } },
            screenshot: { type: "string", description: "Screenshot path relative to the data dir, if any." },
          },
          required: ["project", "samples"],
        },
      },
      preview: async (input) => `Check the playtest run of ${String(input.project)} and save a receipt for each bug found.`,
      run: async (input) => {
        const project = String(input.project ?? "");
        const samples = cleanSamples(input.samples);
        const logs = cleanLogs(input.logs);
        if (!samples.length && !logs.length) return { output: "The run has no position samples and no log lines: nothing to check.", isError: true };
        const total = samples.length ? samples[samples.length - 1]!.t_ms / 1000 : 0;
        const engine = input.engine === "unreal" ? "unreal" : "unity";
        const found = detectAnomalies(samples, logs).anomalies;
        if (!found.length) return { output: `No bugs found in the run (${samples.length} samples, ${logs.length} log lines).` };
        const parts: string[] = [];
        try {
          for (const a of found) {
            const s = samples[a.sampleIndex] ?? samples[samples.length - 1] ?? { t_ms: a.t_ms, position: { x: 0, y: 0, z: 0 } };
            const r = buildReceipt(a, s, engine, project, String(input.scene ?? ""), logs, String(input.screenshot ?? ""), total, "exploring");
            await saveReceipt(dataDir, project, r);
            parts.push(receiptToolOutput(r).output);
          }
        } catch (e) {
          return { output: (e as Error).message, isError: true };
        }
        return { output: `${found.length} receipt(s) saved.\n\n${parts.join("\n\n")}` };
      },
    },
    {
      risk: "read",
      spec: {
        name: "playtest_receipts_list",
        description: "List the saved playtest bug receipts of a project, newest first; give a date (YYYY-MM-DD) for one day only.",
        inputSchema: { type: "object", properties: { project: { type: "string" }, date: { type: "string", description: "YYYY-MM-DD, optional." } }, required: ["project"] },
      },
      run: async (input) => {
        const project = String(input.project ?? "");
        const date = input.date ? String(input.date) : "";
        const files = (await findReceiptFiles(dataDir, project)).filter((f) => !date || f.startsWith(`${date}/`) || f.startsWith(`${date}\\`));
        const receipts: BugReceipt[] = [];
        for (const f of files) {
          try {
            receipts.push(JSON.parse(await readFile(join(dataDir, "playtest-receipts", project, f), "utf-8")) as BugReceipt);
          } catch { /* skip an unreadable file */ }
        }
        if (!receipts.length) return { output: `No receipts for ${project}${date ? ` on ${date}` : ""}.` };
        receipts.sort((a, b) => b.timestamp_utc.localeCompare(a.timestamp_utc));
        return { output: receipts.map((r) => `${r.timestamp_utc.slice(0, 19)} ${r.anomaly_type} (${r.severity}) ${r.scene_or_level} · id: ${r.receipt_id}`).join("\n") };
      },
    },
  ];
}

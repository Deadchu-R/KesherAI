import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentTool, FanoutHop, ModelTurn } from "@kesher/agent";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { companionStatusText, companionStatusTools } from "./companion-status-tool.js";
import { devicesStatusTools, pairedDevicesText } from "./devices-status-tool.js";
import { fanoutTool, fanoutTrace, hopLine, hopsSummary } from "./fanout-tool.js";
import { figmaCommentsTools } from "./figma-comments-tool.js";
import { gameWorkspaceTool, pickProject, WORKSPACE_KIND, WORKSPACE_NOTE } from "./game-workspace-tool.js";
import type { GameProject } from "./game-projects.js";

const name = "companion_status_tool";
const status = {
  companion: { version: "0.1.2" },
  app: { running: true, apiAnswering: true, version: "0.6.570" },
  disk: { drive: "C:", freeBytes: 12 * 1024 ** 3 },
  watchdog: { used: 1, max: 3 },
  update: { phase: "idle", available: true, latest: "0.6.571" },
};
const devices = {
  devices: [
    { name: "טלפון", createdAt: "2026-12-01T08:00:00Z", lastSeen: "2026-12-20T09:00:00Z", lastAddress: "192.0.2.9" },
    { name: "Tablet", createdAt: "2026-12-02T08:00:00Z", scope: "connector" },
  ],
  blocked: [{ name: "ישן", address: "192.0.2.7", at: "2026-12-10T10:00:00Z" }],
  devicesOnly: false,
};
const projects: GameProject[] = [
  { kind: "unity", name: "DungeonKeep", path: "D:/Games/DungeonKeep" },
  { kind: "godot", name: "Platformer", path: "D:/Games/Platformer" },
  { kind: "unreal", name: "משחק", path: "D:/Games/משחק" },
];
const failed = { role: "worker", index: 2, subtask: "שאלה", text: "", failed: true } as const;
const ctx = { signal: new AbortController().signal, recordChange: () => undefined };
const at = 5;

/** Capture the tool's thrown error as well as its returned data. */
async function capture(run: () => unknown): Promise<unknown> {
  try {
    return (await run()) ?? null;
  } catch (error) {
    return { thrown: (error as Error).message };
  }
}

/** Record the descriptor with the tool result. */
async function call(tool: AgentTool, args = {}) {
  return { descriptor: { risk: tool.risk, spec: tool.spec }, result: await capture(() => tool.run(args, ctx)) };
}

test("Companion status and related Rust tools match the TypeScript golden cases", async (t) => {
  const cases: { kind: string; input: unknown; output: unknown }[] = [];
  const add = (kind: string, input: unknown, output: unknown) => cases.push({ kind, input, output });

  for (const input of [status, null, {}, { app: "x", disk: null }, "wrong status type",
    { disk: { drive: "כונן", freeBytes: "1610612736" }, companion: { version: "גרסה".repeat(14) }, update: { available: "true", latest: 12 } },
    { disk: { freeBytes: null } }, { disk: { freeBytes: ["-1610612736"] } }]) {
    add("companionStatusText", input, companionStatusText(input as never));
  }
  for (const input of [{ status }, { status: null }, { status: { app: "x", disk: null } }, { status: null, reject: true }]) {
    const [tool] = companionStatusTools({ now: () => at, status: async () => {
      if (input.reject) throw new Error("offline");
      return input.status ?? undefined;
    } });
    add("companionStatusTools", { ...input, at }, await call(tool!));
  }

  for (const input of [devices, null, { devices: [], blocked: [], devicesOnly: true }, { devices: {} },
    { devices: [{ name: "שגיאה", createdAt: 12 }], blocked: [] }]) {
    const view = (input ?? undefined) as never;
    add("pairedDevicesText", input, await capture(() => pairedDevicesText(view)));
    add("devicesStatusTools", input, await call(devicesStatusTools(() => view)[0]!));
  }

  for (const link of [undefined, null, "", 42, {}, "לא קישור", "https://figma.com.example.test/design/abcdefghij",
    "http://figma.com/design/abcdefghij", "https://figma.com/design/short", "https://figma.com/Design/abcdefghij",
    "  https://www.figma.com/design/abcdefghij/לוח?node-id=1-3  ", "HTTPS://FIGMA.COM/file/abcdefghij/branch/ABCDEFGHIJ",
    "https://figma.com/proto/abcdefghij", "https://figma.com/board/abcdefghij",
    "https://figma.com/skip/../design/abcdefghij", "https://%66igma.com:443/design/abcdefghij",
    ["https://figma.com/design/abcdefghij"], `https://figma.com/design/abcdefghij/${"א".repeat(550)}`]) {
    const args = link === undefined ? {} : { link };
    add("figmaCommentsTools", { args, at }, await call(figmaCommentsTools({ now: () => at })[0]!, args));
  }

  add("workspaceConstants", {}, { kind: WORKSPACE_KIND, note: WORKSPACE_NOTE });
  for (const [all, want, current] of [
    [projects.slice(0, 2), "platformer"], [projects, "d:/games/dungeonkeep"],
    [projects, "", "D:/Games/DungeonKeep/Assets"], [[projects[1]!], ""], [projects.slice(0, 2), ""],
    [projects.slice(0, 2), "nope"], [[], ""], [projects, "  משחק "], [projects, "", "PLATFORMER"],
    [projects, "א".repeat(90)],
  ] as [GameProject[], string, string?][]) {
    add("pickProject", { all, want, current }, pickProject(all, want, current));
  }
  for (const [args, current] of [[{ project: "DungeonKeep" }], [{}], [{ project: false }, "משחק"], [{ project: "משחק" }]] as const) {
    add("gameWorkspaceTool", { all: projects, args, current }, await call(gameWorkspaceTool(async () => projects, () => current), args));
  }
  add("gameWorkspaceTool", { all: [], args: {}, reject: true }, await call(gameWorkspaceTool(
    async () => { throw new Error("discovery failed"); },
    () => undefined,
  )));

  const hops = [
    failed,
    { role: "planner", failed: true },
    { role: "planner" },
    { role: "synthesizer", text: "תשובה", failed: true },
    { role: "synthesizer", text: "תשובה" },
    { role: "worker", subtask: "א".repeat(135) },
    { role: "worker", index: "1", subtask: 42 },
    { role: "worker", index: "1", subtask: ["א", "ב"] },
    {},
  ];
  for (const hop of hops) add("hopLine", hop, await capture(() => hopLine(hop as FanoutHop)));
  for (const input of [[], hops.slice(0, 6), [hops[6]], [hops[7]]]) {
    add("hopsSummary", input, await capture(() => hopsSummary(input as FanoutHop[])));
  }
  const timed = { hop: failed, model: "m", ms: 5 };
  const rich = {
    hop: { role: "worker", index: 200, subtask: ` ${"א".repeat(310)} `, text: "hidden",
      report: { findings: [12, " ", " ממצא ", "א".repeat(410)], confidence: 2, openQuestions: [" למה? "] } },
    model: 42,
    ms: 1.5,
  };
  for (const input of [
    { question: "q", hops: [timed], ms: 9, at: 1000 },
    { question: "q", hops: [], ms: 1, at: 1000 },
    { question: 34, hops: [timed], ms: 1, at: 1000 },
    { question: "q", hops: [timed], ms: 1, at: 0 },
    { question: ` ${"א".repeat(1210)} `, hops: [{ ...timed, hop: { role: "other" } }, ...Array.from({ length: 9 }, () => rich)], ms: -1, at: 1000.5 },
  ]) {
    add("fanoutTrace", input, fanoutTrace(input.question as string, input.hops as never, input.ms, input.at) ?? null);
  }

  for (const input of [
    { args: { question: "why?" }, lead: "m" },
    { args: { question: "  למה?\t\n עכשיו  ", workers: 5 }, lead: "lead-m", worker: "worker-m", failFirst: true },
    { args: { question: "q", workers: "5" }, lead: "m", failAll: true },
    { args: { question: "  " }, lead: "m" },
    { args: { question: 42 }, lead: "m" },
    { args: { question: "q" } },
    { args: { question: "q" }, lead: "m", stopped: true },
  ]) {
    const subtasks = ["a?", "b?", "c?"];
    const report = { findings: ["f"], fileRefs: [], confidence: 0.8, openQuestions: [] };
    const answer = "The final answer.";
    const turns: string[] = [];
    const tool = fanoutTool({
      currentModel: () => input.lead,
      ...(input.worker ? { modelFor: async () => ({ modelId: input.worker }) as never } : {}),
      turnFor: (model): ModelTurn => async (req) => {
        turns.push(model);
        const sys = String(req.messages[0]?.content ?? "");
        if (sys.includes("planner")) return { text: JSON.stringify({ subtasks }) } as never;
        if (sys.includes("synthesizer")) return { text: answer } as never;
        if (input.failAll || (input.failFirst && String(req.messages[1]?.content).endsWith(subtasks[0]!))) throw new Error("worker failed");
        return { text: JSON.stringify(report) } as never;
      },
    });
    let clock = 1000;
    const mock = t.mock.method(Date, "now", () => clock++);
    const progress: string[] = [];
    const controller = new AbortController();
    if (input.stopped) controller.abort();
    const result = await capture(() => tool.run(input.args, {
      ...ctx, signal: controller.signal, progress: (line) => void progress.push(line),
    }));
    mock.mock.restore();
    add("fanoutTool", { ...input, subtasks, report, answer }, {
      descriptor: { risk: tool.risk, spec: tool.spec }, result, progress, turns,
    });
  }

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden(name, cases);
  assert.deepEqual(readGolden(name).map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});

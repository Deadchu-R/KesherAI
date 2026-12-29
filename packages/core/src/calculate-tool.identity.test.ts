import assert from "node:assert/strict";
import { test } from "node:test";
import { calculate, solve } from "@kesher/shared";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { calculateTools, type AdvancedSolver } from "./calculate-tool.js";
import { CLOUD_TOOL_BUDGET, cloudNeedsToolSearch, toolSpecChars } from "./cloud-tool-search.js";
import { exposureDirectory, exposureMcpTools } from "./mcp-exposure-tools.js";
import type { MemoryStore } from "./memory-store.js";
import { memoryTools } from "./memory-tools.js";
import { SITES_TEXT_MAX, sitesText, sitesTools, type SitesToolDeps } from "./sites-tools.js";
import { parseProblem } from "./sympy-parse.js";
import type { SympyAnswer } from "./sympy.js";
import type { ToolExposure } from "./tool-exposure.js";

const ctx = { signal: new AbortController().signal } as never;
const message = (error: unknown) => (error as Error).message;
const metadata = <T extends { run: unknown }>({ run: _run, ...fields }: T) => fields;

async function capture(run: () => Promise<unknown>) {
  try {
    return { result: await run() };
  } catch (error) {
    return { error: message(error) };
  }
}

function backend(run: () => unknown) {
  try {
    return { result: run() };
  } catch (error) {
    return { error: message(error) };
  }
}

test("calculate_tool: TypeScript and Rust identity cases", async () => {
  const cases: unknown[] = [];
  const add = (kind: string, input: unknown, expected: unknown) => cases.push({ kind, input, expected });

  const arithmetic = ["0.1+0.2", "6*7", "2/3", "sqrt(2)", "1/0", "250!", "gcd(42, 21)", "", "שלום"];
  const equations = ["x^2 - 5x + 6 = 0", "3x = 1", "x^2 = 2", "x^2 = -1", "x=x", "x=1=2"];
  const plainInputs = [...arithmetic, ...equations].map((expression): Record<string, unknown> => ({ expression }));
  plainInputs.push({}, { expression: 2 }, { expression: null });
  const plainTools = calculateTools();
  add("calculateTools", {}, plainTools.map(metadata));
  for (const input of plainInputs) {
    const text = typeof input.expression === "string" ? input.expression : "";
    const method = text.includes("=") ? "solve" : "calculate";
    const reply = backend(() => method === "solve" ? solve(text) : calculate(text));
    add("calculateRun", { input, exact: { method, text, reply } }, {
      result: await plainTools[0]!.run(input, ctx),
      calls: [[method, text]],
    });
  }

  const advancedCases: Array<{ text: string; installed: boolean; answer: SympyAnswer; methods: string[] }> = [
    { text: "x=1", installed: true, answer: {}, methods: ["solve"] },
    { text: "x^3=8", installed: false, answer: {}, methods: ["solve", "parse", "installed"] },
    { text: "x^3=8", installed: true, answer: { all: true }, methods: ["solve", "parse", "installed", "advanced"] },
    { text: "x+y=2; x-y=0", installed: true, answer: { solutions: [{ y: { exact: "1" }, x: { exact: "sqrt(2)", approx: "1.414" } }, {}] }, methods: ["parse", "installed", "advanced"] },
    { text: "x+y=2\nx-y=0", installed: true, answer: { solutions: [] }, methods: ["parse", "installed", "advanced"] },
    { text: "x^3=8", installed: true, answer: { error: "שגיאה", all: true }, methods: ["solve", "parse", "installed", "advanced"] },
    { text: "x^3=8; שלום=2", installed: true, answer: {}, methods: ["parse"] },
    { text: "x=שלום", installed: true, answer: {}, methods: ["solve", "parse"] },
    { text: "x=2\n", installed: true, answer: {}, methods: ["solve"] },
  ];
  for (const { text, installed, answer, methods } of advancedCases) {
    const calls: unknown[][] = [];
    const advanced: AdvancedSolver = {
      installed: () => { calls.push(["installed"]); return installed; },
      solve: async (problem, signal) => { calls.push(["advanced", problem, signal === (ctx as { signal: AbortSignal }).signal]); return answer; },
    };
    const tools = calculateTools(advanced);
    const exact = { method: "solve", text, reply: backend(() => solve(text)) };
    const parse = backend(() => parseProblem(text));
    const run = await tools[0]!.run({ expression: text }, ctx);
    const exactCall = methods.includes("solve") ? [["solve", text]] : [];
    const parseCall = methods.includes("parse") ? [["parse", text]] : [];
    assert.deepEqual(calls.map(([method]) => method), methods.filter((method) => method === "installed" || method === "advanced"));
    add("calculateRun", { input: { expression: text }, exact, advanced: { parse, installed, answer } }, {
      result: run, calls: [...exactCall, ...parseCall, ...calls],
    });
  }
  add("calculateTools", { advanced: true }, calculateTools({
    installed: () => false,
    solve: async () => ({}),
  }).map(metadata));

  add("CLOUD_TOOL_BUDGET", {}, CLOUD_TOOL_BUDGET);
  const sizes = [
    { tools: [], padding: 0 },
    { tools: [{ spec: { name: "read", description: "שלום 😀\n" } }], padding: 0 },
    { tools: [{ spec: { name: "engine", description: "", inputSchema: { type: "object", properties: {} } } }], padding: CLOUD_TOOL_BUDGET },
    { tools: [{ spec: null }, { spec: false }], padding: 0 },
  ];
  for (const { tools, padding } of sizes) {
    const specs = tools.map((tool) => padding && tool.spec
      ? { spec: { ...tool.spec, description: "a".repeat(padding) } }
      : tool) as Parameters<typeof toolSpecChars>[0];
    const chars = toolSpecChars(specs);
    add("toolSpecChars", { tools, padding }, chars);
    for (const [setting, budget] of [[undefined, undefined], [false, undefined], [true, 10], [undefined, chars], [undefined, chars - 1]] as const) {
      add("cloudNeedsToolSearch", { tools, padding, setting, budget }, cloudNeedsToolSearch(specs, setting, budget));
    }
  }

  const allowed: ReturnType<SitesToolDeps["allowed"]> = [
    { site: "example.com", level: "act", source: "always" },
    { site: "*.docs.dev", level: "open", source: "always" },
    { site: "דוגמה.test", level: "open", source: "always" },
  ];
  add("SITES_TEXT_MAX", {}, SITES_TEXT_MAX);
  for (const input of [
    { allowed: [], blocked: [] },
    { allowed, blocked: ["bad.example"] },
    { allowed: [], blocked: Array.from({ length: SITES_TEXT_MAX + 3 }, (_, i) => `s${i}.com`) },
    { allowed: [{ site: "hidden", level: 7 }, { level: "open" }], blocked: [null, false, "שלום"] },
  ]) {
    const d = { allowed: () => input.allowed, blocked: () => input.blocked, now: () => 7 } as SitesToolDeps;
    add("sitesText", input, sitesText(d.allowed(), d.blocked()));
    const tools = sitesTools(d);
    add("sitesTools", { ...input, at: 7 }, { tools: tools.map(metadata), result: await tools[0]!.run({ extra: false }, ctx) });
  }

  for (const chat of [undefined, { projectId: "" }, { projectId: "פרויקט" }, { projectId: null, incognito: true }]) {
    for (const scenario of [
      { input: { note: "Makes games in Unreal", topic: "Work" } },
      { input: { note: "makes games in unreal", topic: "work" }, title: "Work" },
      { input: { note: "מנוע", topic: "עבודה", project: true } },
      { input: { note: [1, null, "שלום"], topic: false, project: "true" } },
      { input: {}, error: "Nothing to remember." },
      { input: { note: "blocked specimen" }, error: "Refused by memory." },
      { input: { note: "kept?" }, paused: true },
      { input: { about: "unreal" }, count: 1 },
      { input: { about: {} }, count: 0 },
    ]) {
      const calls: unknown[][] = [];
      const memory = {
        data: async () => { calls.push(["data"]); return { paused: scenario.paused ?? false }; },
        add: async (fact: Parameters<MemoryStore["add"]>[0]) => {
          calls.push(["add", fact]);
          if (scenario.error) throw new Error(scenario.error);
          return { title: scenario.title ?? fact.topic, project: fact.project };
        },
        forget: async (about: string) => { calls.push(["forget", about]); return scenario.count ?? 0; },
      } as MemoryStore;
      const tools = memoryTools(memory, () => chat);
      const tool = tools[scenario.count === undefined ? 0 : 1];
      const run = tool && await capture(() => tool.run(scenario.input, ctx));
      add("memoryTools", { chat, scenario }, { tools: tools.map(metadata), run, calls });
    }
  }

  const areas = [
    { id: "design", about: "עיצוב", on: true, tools: 1 },
    { id: "3d", about: "תלת־ממד", on: false, tools: 0 },
  ];
  for (const [name, args, state] of [
    ["directory", {}, ""],
    ["directory", { name: "design_read" }, ""],
    ["directory", { area: "other" }, ""],
    ["directory", { area: "3d", query: "שלום" }, ""],
    ["kesher_tools", { area: false, query: "שלום", name: 7 }, ""],
    ["kesher_tools", { area: "design", name: "" }, ""],
    ["kesher_tools", { area: 5, query: 6 }, ""],
    ["kesher_call", { tool: "design_read", arguments: { text: "שלום" }, wait_seconds: 100 }, "done"],
    ["kesher_call", { tool: 7, arguments: null, wait_seconds: -20 }, "awaiting_approval"],
    ["kesher_call", { tool: null, arguments: false, wait_seconds: "2" }, "error"],
    ["kesher_call", { tool: "design_read", wait_seconds: 0.125 }, "running"],
    ["kesher_job", { jobId: "a" }, "denied"],
    ["kesher_job", { jobId: "a", action: 7 }, "expired"],
    ["kesher_job", { jobId: 7, action: "cancel" }, "cancelled"],
    ["kesher_job", { jobId: "a" }, "failed"],
    ["kesher_job", { action: "cancel" }, ""],
  ] as const) {
    const calls: unknown[][] = [];
    const job = { jobId: "a", state, text: "שלום", assetIds: [] };
    const exposure = {
      areas: () => { calls.push(["areas"]); return areas; },
      list: (filters: unknown) => { calls.push(["list", filters]); return [{ name: "design_read", area: "design", title: "עיצוב" }]; },
      call: async (tool: string, args: unknown, options: unknown) => {
        calls.push(["call", tool, args, options]);
        return state === "error" ? { ok: false, error: "Denied by registry." } : { ok: true, job };
      },
      job: (id: string) => { calls.push(["job", id]); return state ? job : undefined; },
      cancel: (id: string) => { calls.push(["cancel", id]); return state ? job : undefined; },
    } as unknown as ToolExposure;
    if (name === "directory") {
      add("exposureDirectory", { args, areas }, { result: exposureDirectory(exposure, args), calls });
    } else {
      const tools = exposureMcpTools(exposure);
      const run = await capture(() => tools.find((tool) => tool.name === name)!.run(args, (ctx as { signal: AbortSignal }).signal));
      add("exposureMcpTools", { name, args, areas, state }, { tools: tools.map(metadata), run, calls });
    }
  }
  add("exposureMcpTools", {}, { tools: exposureMcpTools(undefined).map(metadata), calls: [] });

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("calculate_tool", cases);
  assert.deepEqual(readGolden("calculate_tool").map((value: unknown) => JSON.stringify(value)), cases.map((value) => JSON.stringify(value)));
});

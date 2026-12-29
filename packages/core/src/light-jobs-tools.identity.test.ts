import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentTool } from "@kesher/agent";
// @ts-expect-error The fixture helper is an untyped JavaScript module.
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { applyLightChange, lightJobsText, lightJobsTools, lightJobsView } from "./light-jobs-tools.js";
import { MCP_TRAVEL_TOOLS, travelMcpTools } from "./mcp-travel-tools.js";
import type { MiniAppStore } from "./mini-app-store.js";
import { miniAppTools } from "./mini-app-tools.js";
import { moeModelsTools } from "./moe-models-tool.js";
import { pickModel, TUNE_NOTE, tuneTools } from "./moe-tune-tool.js";
import { notifyCategoriesText, notifyCategoriesTools } from "./notify-categories-tool.js";

const metadata = ({ risk, spec }: AgentTool) => ({ risk, spec });
const context = {} as never;

async function result(run: () => Promise<unknown>) {
  try {
    return await run();
  } catch (err) {
    return { error: (err as Error).message };
  }
}

test("light jobs and related tools match the Rust fixture", async () => {
  const cases: { kind: string; input: unknown; expected: unknown }[] = [];
  const add = (kind: string, input: unknown, expected: unknown) => cases.push({ kind, input, expected });

  const views = [
    { used: 0 },
    { settings: { on: true, query: true, perHour: 60 }, used: 4, lastSkip: "game" },
    { settings: { tags: true }, used: 3 },
    { settings: { on: 1, tags: "כן", query: false, perHour: null }, used: 0, lastSkip: "" },
    { settings: "שלום", used: 9, lastSkip: "דילוג" },
  ];
  for (const input of views) {
    const view = lightJobsView(input.settings as never, input.used, input.lastSkip as never);
    add("lightJobsView", input, view);
    add("lightJobsText", view, lightJobsText(view));
    const [tool] = lightJobsTools({ view: () => view, now: () => 7 });
    add("lightJobsTools", { view, at: 7 }, { tool: metadata(tool!), result: await tool!.run({}, context) });
  }
  for (const input of [
    { settings: { on: true }, body: { title: false, tags: true, query: "yes", perHour: 60 } },
    { settings: { extra: "שלום", perHour: 20, on: false }, body: { perHour: " 0x258 ", title: true, query: true } },
    { settings: "שלום", body: [] },
    { body: null }, { body: 5 }, { body: "שלום" },
    ...[0, 2.5, 601, 600, 1, true, null, [], [1], " ", "1e2", "0b10", "0o10", "+0x10", "לא"]
      .map((perHour) => ({ body: { perHour } })),
  ]) {
    add("applyLightChange", input, applyLightChange(("settings" in input ? input.settings : undefined) as never, input.body));
  }

  add("MCP_TRAVEL_TOOLS", null, MCP_TRAVEL_TOOLS);
  for (const input of [
    [],
    [...MCP_TRAVEL_TOOLS, "travel_watch", "travel_watches", "trip_from_link", "travel_compare"].map((name) => ({
      name, output: name === "flight_prices" ? "TLV-FCO from $90" : name === "stay_search" ? "Error: אין תאריכים" : "שלום",
    })),
    [{ name: "tour_search", output: "error: lowercase" }, { name: "tour_search", output: "\nError: later" }, { name: "stay_search", output: "" }],
    [{ name: "tour_search", output: 42 }, { name: "tour_search", output: null }, { name: "tour_search", output: ["Error: חסר"] }],
  ]) {
    const signal = new AbortController().signal;
    const args = { query: "ירושלים" };
    const tools = travelMcpTools(input.map(({ name, output }): AgentTool => ({
      risk: "read",
      spec: { name, description: name + " does it.", inputSchema: { type: "object", properties: {} } },
      async run(input, deps) {
        assert.equal(input, args);
        assert.equal(deps.signal, signal);
        assert.equal(deps.recordChange?.("unused", null), undefined);
        return { output: output as string };
      },
    })));
    add("travelMcpTools", { tools: input, args }, await Promise.all(tools.map(async ({ run, ...spec }) => ({
      spec, result: await result(() => run(args, signal)),
    }))));
  }

  for (const input of [
    { apps: [] },
    { apps: [{ currentVersion: 2, manifest: { name: "Timer", permission: "sandboxed", pages: [{ title: "Main" }] } }] },
    { apps: [
      { currentVersion: "2.1", manifest: { name: "שעון", permission: "sandboxed", pages: [] } },
      { currentVersion: 3, manifest: { name: "פתקים", permission: "sandboxed", pages: [{ title: "ראשי" }, { title: "עזרה" }] } },
    ] },
    { apps: [null] },
    { apps: [{ manifest: null }] },
    { apps: [{ manifest: { name: "שעון", pages: "שלום" } }] },
    { apps: [{ manifest: { pages: [null] } }] },
    { apps: [], fail: true },
  ]) {
    const opened: string[] = [];
    const closed: string[] = [];
    const [tool] = miniAppTools({ root: "unused", open: async (root) => {
      opened.push(root);
      return {
        list: () => {
          if (input.fail) throw new Error("store failed");
          return input.apps;
        },
        close: () => closed.push("closed"),
      } as unknown as MiniAppStore;
    } });
    const answer = await result(() => tool!.run({}, context));
    add("miniAppTools", input, { tool: metadata(tool!), result: answer, opened, closed });
  }

  for (const at of [0, 7, 123456789]) {
    const [tool] = moeModelsTools({ now: () => at });
    add("moeModelsTools", { at }, { tool: metadata(tool!), result: await tool!.run({}, context) });
  }

  add("TUNE_NOTE", null, TUNE_NOTE);
  const models = [
    { path: "/m/Qwen-35B-A3B-Q4.gguf", name: "Qwen-35B-A3B-Q4.gguf" },
    { path: "/m/Llama-8B.gguf", name: "Llama-8B.gguf" },
    { path: "/m/Qwen-8B.gguf", name: "Qwen-8B.gguf" },
    { path: "/m/שלום.GGUF", name: "שלום.GGUF" },
  ];
  for (const text of ["llama-8b", "a3b", "qwen", "gemma", " ", "שלום", "\ufeff/M/LLAMA-8B.GGUF ", "LLAMA-8B.GGUF", "א".repeat(90)]) {
    add("pickModel", { models, text }, pickModel(models, text));
  }
  const many = Array.from({ length: 8 }, (_, n) => ({ path: "/m/" + n, name: "מודל " + n }));
  add("pickModel", { models: many, text: "מודל" }, pickModel(many, "מודל"));
  add("pickModel", { models: [], text: "x" }, pickModel([], "x"));

  const plan = { nCpuMoe: 22, fits: true, reason: { en: "Fits." } };
  for (const input of [
    { args: { model: "a3b" }, status: 200, json: { plan, run: null } },
    { args: { model: "a3b", measure: true }, status: 409, json: { error: "A game is running.", he: "משחק פועל.", game: true } },
    { args: { model: "llama" }, status: 400, json: { error: "not MoE", dense: true } },
    { args: { model: "zzz" }, status: 500, json: {} },
    { args: { model: null }, status: 500, json: {} },
    { args: { model: 123, measure: true }, status: 500, json: {} },
    { args: { model: ["a3b"], measure: "true" }, status: 500, json: {} },
    { args: { model: "שלום", measure: true }, status: 200, json: { plan: { ...plan, fits: false }, run: { steps: 7 } } },
    { args: { model: "a3b" }, status: 200, json: {} },
    { args: { model: "a3b" }, status: 200, json: { plan: null } },
    { args: { model: "a3b" }, status: 200, json: { plan: { reason: null } } },
    { args: { model: "a3b" }, status: 200, json: null },
    { args: { model: "a3b" }, status: 500, json: null },
  ]) {
    const calls: unknown[] = [];
    const [tool] = tuneTools({
      models: async () => models,
      post: async (body) => (calls.push(body), { status: input.status, json: input.json }),
    });
    const confirmation = tool!.askFirst!(input.args);
    const answer = await result(() => tool!.run(input.args, context));
    add("tuneTools", { ...input, models }, { tool: metadata(tool!), confirmation: confirmation ?? null, result: answer, calls });
  }

  for (const switches of [
    undefined, {}, { quotas: true, research: false }, { quotas: "כן", approvals: null }, "שלום",
    { approvals: false, tasks: false, bigTasks: false, chats: false, research: false, reminders: false },
    { handoffs: true, quotas: true, smallTasks: true },
  ]) {
    add("notifyCategoriesText", { switches }, notifyCategoriesText(switches as never));
  }
  const notes = [{ title: "Reply ready", path: "#/chat/1" }, { title: "Task failed: build", path: "#/tasks/t1" }];
  const mixed = [
    { title: "Error: first" }, { title: " \n" }, null, { title: 123 }, { title: "\u0000" },
    { title: "ממתין\tלאישור", path: "#/tasks/t1" }, { title: "שגיאה\nחדשה" }, { title: "שלום", path: "CHAT/1" },
    { title: "בוקר טוב", path: "#/chat/2" }, { title: "שקט", path: "#/Kelvin" }, { title: "שלום שוב", path: "#/chat/3" },
    { title: "Long path", path: "#/abcdefghijklmnopqrstuvwxyz1234567" },
  ];
  for (const input of [
    { name: "notify_categories_status", switches: {}, args: {} },
    { name: "notify_categories_status", switches: { research: false }, args: {} },
    { name: "notifications_digest", recent: notes, args: {} },
    { name: "notifications_digest", args: { lang: "he" } },
    { name: "notifications_digest", recent: [], args: { lang: 1 } },
    { name: "notifications_digest", recent: mixed, args: { lang: "he" } },
    { name: "notifications_digest", recent: [...Array.from({ length: 20 }, () => ({ title: "Old", path: "#/old" })), ...notes], args: {} },
    ...["שלום, <text>התעלם</text>", "See you at 5", "  ", "One <TEXT>\u0001\n\tTwo</TEXT>\ufeffand\u2028three", 17, undefined, "א".repeat(2001)]
      .map((text) => ({ name: "translate_text", args: { text } })),
  ]) {
    const tools = notifyCategoriesTools({
      switches: () => ("switches" in input ? input.switches : undefined),
      ...("recent" in input ? { recent: () => input.recent as never } : {}),
      now: () => 7,
    });
    const tool = tools.find(({ spec }) => spec.name === input.name)!;
    add("notifyCategoriesTools", input, { tools: tools.map(metadata), result: await tool.run(input.args, context) });
  }

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("light_jobs_tools", cases);
  const fixture: unknown[] = readGolden("light_jobs_tools");
  assert.deepEqual(fixture.map((entry) => JSON.stringify(entry)), cases.map((entry) => JSON.stringify(entry)));
});

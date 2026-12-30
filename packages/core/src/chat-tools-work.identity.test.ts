import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentTool, ToolContext } from "@kesher/agent";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { learnTools, splitTools } from "./chat-tools-work.js";
import type { ConversationDeps } from "./conversation-deps.js";

const signal = new AbortController().signal;
const metadata = ({ risk, spec }: AgentTool) => ({ risk, spec });
const answer = async (call: () => Promise<unknown>) => {
  try {
    return await call();
  } catch (error) {
    return { error: (error as Error).message };
  }
};

const model = (providerModelId: string, category = "chat") => ({ id: `device-ready/${providerModelId}`, providerModelId, category });
const devices = [
  { id: "local", name: "Local" },
  { id: "device-denied", name: "Denied" },
  { id: "device-ready", name: "מחשב\uFEFF (YOUR COMPUTER)", baseUrl: "http://ready.invalid/v1/",
    models: [model("first", "code"), model("chosen"), model("TEXT-EMBED"), model("WHISPER"), model("TTS"), model("Rerank"), model("device-other/model"), model("picture", "image"), model("ttſ")] },
  { id: "device-away", name: "ישן (your computer)", away: true },
  { id: "device-failed", name: "מנותק", error: "offline" },
  { id: "device-paused", name: "מושהה", baseUrl: "http://paused.invalid/v1", models: [model("one"), model("two"), model("three"), model("four"), model("five")] },
  { id: "device-empty", name: "ריק", error: "" },
];

test("chat work tools match the Rust fixture", async (t) => {
  t.mock.method(Date, "now", () => 0);
  const cases = [];
  const learnInputs = [
    { label: "missing store", enabled: false, input: {} },
    { label: "empty", enabled: true, input: {} },
    { label: "coercion", enabled: true, input: { name: false, description: ["א", null, 2], instructions: {} } },
    { label: "Hebrew", enabled: true, input: { name: "  תרגום ", description: "\uFEFF מתי להשתמש ", instructions: "  ## שלבים\nבדיקה\n " } },
    { label: "save rejection", enabled: true, input: { name: "invalid" } },
    { label: "UTF-16 body limit", enabled: true, input: {} },
  ];
  for (const { label, enabled, input } of learnInputs) {
    const calls: unknown[] = [];
    const skills = { async save(fields: { name: string }) {
      calls.push(fields);
      if (fields.name === "invalid") throw new Error("invalid name");
      return "skills/חדש";
    } };
    const tools = learnTools({ skills: enabled ? skills : undefined } as unknown as ConversationDeps);
    const tool = tools[0];
    const result = !tool ? null : label === "UTF-16 body limit"
      ? { run: await answer(() => tool.run({ instructions: "😀".repeat(10_001) }, { signal, recordChange() {} })) }
      : { preview: await tool.preview!(input), run: await answer(() => tool.run(input, { signal, recordChange() {} })) };
    cases.push({ kind: "learn", label, enabled, input, tools: tools.map(metadata), result, calls });
  }

  const twoParts = [{ title: "ראשון", task: " כתוב " }, { title: 2, task: true }];
  const splitInputs = [
    { label: "no permitted devices", selected: [0, 1], input: {} },
    { label: "empty", selected: [2], input: {} },
    { label: "wrong parts type", selected: [2], input: { parts: { title: "א" } } },
    { label: "null part", selected: [2], input: { parts: [null] } },
    { label: "short after filtering", selected: [2], input: { parts: [4, { task: "\uFEFF " }, { task: "א" }] } },
    { label: "no ready workers", selected: [3, 4, 5, 6], local: "device-ready/chosen", input: { parts: twoParts } },
    { label: "Hebrew and skipped workers", selected: [0, 1, 2, 3, 4, 5, 6], local: "missing", input: { parts: twoParts, context: "הקשר" } },
    { label: "local fallback and failure", selected: [0, 3], local: "local/chat", input: { parts: [{ title: {}, task: "fail" }, twoParts[1]], context: 123 } },
    { label: "limits", selected: [2], input: {}, limits: true },
  ];
  for (const { label, selected, local, input, limits } of splitInputs) {
    const usedDevices = selected.map((i) => devices[i]!);
    const calls: unknown[] = [];
    const progress: string[] = [];
    const ctx: ToolContext = { signal, progress: (line) => progress.push(line), recordChange() {} };
    const providers = usedDevices.map((settings) => ({
      config: { baseUrl: settings.baseUrl },
      provider: {
        id: settings.id,
        name: settings.name,
        location: "local",
        async listModels(requestSignal: AbortSignal) {
          assert.equal(requestSignal.aborted, false);
          calls.push(["models", settings.id]);
          if (settings.error !== undefined) throw new Error(settings.error);
          return settings.models ?? [];
        },
        async *chat(request: { messages: { content: string }[] }) {
          const prompt = request.messages[1]!.content;
          calls.push(["turn", settings.id]);
          if (prompt.endsWith("\nfail")) throw new Error("שגיאה");
          yield { type: "delta", text: `תשובה ${prompt.length}` };
        },
      },
    }));
    const registry = {
      list: () => providers,
      permitted: (id: string) => (calls.push(["permitted", id]), id !== "device-denied"),
      awayReason: (id: string) => (calls.push(["away", id]), usedDevices.find((d) => d.id === id)?.away),
      resolve(id: string) {
        calls.push(["resolve", id]);
        const [providerId, providerModelId] = id.split("/");
        const provider = providers.find((entry) => entry.provider.id === providerId)?.provider;
        if (!provider) throw new Error("no model");
        return { provider, providerModelId };
      },
    };
    const fetch = t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
      assert.equal(options.signal?.aborted, false);
      calls.push(["guard", url, options.headers]);
      return { ok: true, json: async () => ({ paused: url.includes("paused") }) };
    });
    const deps = { registry, library: { summary(id: string) {
      calls.push(["summary", id]);
      return { modelId: "chosen" };
    } } } as unknown as ConversationDeps;
    const notes = ["existing"];
    const tools = splitTools(deps, () => (calls.push(["default"]), local), notes, "chat");
    const tool = tools[0];
    const runInput = limits ? {
      parts: [{ title: "ת".repeat(121), task: "😀".repeat(4001) }, ...Array.from({ length: 24 }, () => ({ task: "א" }))],
      context: "ה".repeat(6001),
    } : input;
    const result = tool ? {
      ...(limits ? {} : { preview: await answer(() => tool.preview!(input)) }),
      run: await answer(() => tool.run(runInput, ctx)),
    } : null;
    fetch.mock.restore();
    cases.push({ kind: "split", label, devices: usedDevices, local: local ?? null, input, limits: limits ?? false, notes, tools: tools.map(metadata), result, calls, progress });
  }

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("chat_tools_work", cases);
  assert.deepEqual(readGolden("chat_tools_work").map((entry: unknown) => JSON.stringify(entry)), cases.map((entry) => JSON.stringify(entry)));
});

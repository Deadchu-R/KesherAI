import assert from "node:assert/strict";
import { test } from "node:test";
import { isFreeOpencodeModel, FREE_PROVIDERS } from "@kesher/shared";
import { autonomyBudgetText, autonomyBudgetTools } from "./autonomy-budget-tools.js";
import { pickCodeModel, type CandidateModel } from "./code-model.js";
import { fallbackModelList } from "./self-work-fallback.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const m = (id: string, location: CandidateModel["location"] = "local", category = "chat", details?: CandidateModel["details"], name = id): CandidateModel => ({ id, name, category, location, ...(details ? { details } : {}) });
const NAMES = ["gpt-oss-120b", "Qwen3-Coder-480B", "qwen3-coder-30b", "x/qwen3 coder a3b", "qwen3.8-27b", "qwen3.6-coder", "GLM-4.5-Air", "glm-4.7-flash", "devstral-24b", "gptoss20b", "qwen2.5-coder-32b", "qwen3-32b", "llama-3.3-70b", "qwen3-14b", "qwen2.5-coder-14b", "qwen3-8b", "qwen2.5-coder-7b", "mycode-model", "plain-7b"];
const CLOUD = ["opencode-go/beam-free", "fc-openrouter/openrouter/free", "openrouter/qwen/qwen3-coder:free", "openrouter/openai/gpt-5", "zai/glm-4.7-flash", "zai/whisper", "groq/llama-3.3-70b-versatile", "gemini/gemini-2.5-flash", "mistral/devstral", "x/image-flux", "anthropic/claude-opus-5"];
const LISTS: [CandidateModel[], string?][] = [
  [[]],
  [NAMES.map((n) => m(n))],
  [[...NAMES].reverse().map((n, i) => m(n, i % 3 === 0 ? "server" : "local"))],
  [[m("qwen3-coder-30b", "local", "chat", { contextLength: 8000 }), m("devstral", "local", "chat", { context_length: "12000" }), m("plain", "local", "chat", { contextLength: "abc" }), m("plain-2", "local", "chat", { contextLength: 0 }), m("pic", "local", "image"), m("same-1"), m("same-2")], "same-2"],
  [[...CLOUD.map((c) => m(c, "cloud")), m("cloud-pic", "cloud", "image"), m("devstral")], "missing"],
  [[m("a", "cloud"), m("qwen3-8b"), m("qwen3-8b")], "a"],
];

test("autonomy_budget_tools identity fixture matches TypeScript", async () => {
  const cases: unknown[] = [];
  for (const b of [5, 40, 120, 7.5, 0]) cases.push({ op: "text", in: b, out: autonomyBudgetText(b) });
  const tool = autonomyBudgetTools({ budget: () => 33, now: () => 1_795_000_000_000 })[0]!;
  cases.push({ op: "tool", in: [33, 1_795_000_000_000], out: { name: tool.spec.name, description: tool.spec.description, risk: tool.risk, result: await tool.run({} as never, {} as never) } });
  for (const [models, loaded] of LISTS) {
    const free = models.map((x) => x.id).filter((id) => FREE_PROVIDERS.some((p) => !p.trainsOnData && p.allowed(id)) || isFreeOpencodeModel(id));
    cases.push({ op: "fallback", in: { models, ...(loaded ? { loaded } : {}), free }, out: fallbackModelList(models, loaded) });
    cases.push({ op: "pick", in: { models }, out: pickCodeModel(models)?.id ?? null });
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("autonomy_budget_tools", cases);
  assert.deepEqual(readGolden("autonomy_budget_tools").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});

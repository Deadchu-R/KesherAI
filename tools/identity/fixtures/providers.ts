/** Golden lines for kesherd's provider interfaces (providers/api.rs), typed by the TypeScript. Made-up data only. */
import type { ChatStreamEvent, ModelInfo } from "@kesher/shared";
import type { ProviderCapabilities, ProviderChatRequest, ProviderConfig, ProviderToolChatRequest, ProviderToolChatResult } from "../../../packages/providers/src/provider.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (type: string, ...values: unknown[]) => values.forEach((v) => cases.push({ type, v }));

const config: ProviderConfig = { id: "lm", type: "openai-compatible", name: "LM", baseUrl: "http://127.0.0.1:1234/v1", apiKey: "not-a-real-key", location: "local", options: { a: [1, "b"] } };
add("ProviderConfig", config, { id: "x", type: "anthropic" } satisfies ProviderConfig);
add("ProviderCapabilities", { chat: true, tools: true } satisfies ProviderCapabilities);
const model: ModelInfo = { id: "lm/q", providerId: "lm", providerModelId: "q", name: "Q", category: "chat", location: "server", details: { ctx: 8192, q: "Q4" }, privacy: { trainsOnData: false, region: "eu" } };
add("ModelInfo", model);
add("ProviderChatRequest", { providerModelId: "q", messages: [{ role: "user", content: "היי" }, { role: "tool", content: "r", toolCallId: "c" }], temperature: 0.7, maxTokens: 64, thinking: "off" } satisfies ProviderChatRequest);
const turn: ProviderToolChatRequest = {
  providerModelId: "q",
  messages: [{ role: "user", content: "go" }],
  tools: [{ name: "t", description: "d", inputSchema: { type: "object" } }],
  temperature: 0,
  topP: 0.95,
  topK: 40,
  minP: 0,
  presencePenalty: 1.1,
  stop: ["</s>"],
  maxTokens: 100,
  logitBias: [["x", -5]],
  slotKind: "helper",
  thinking: "high",
  jsonSchema: { name: "t", schema: {} },
  thinkingBudget: 200,
};
add("ProviderToolChatRequest", turn);
add("ProviderToolChatResult", { text: "", toolCalls: [{ id: "c", name: "t", arguments: {} }], usage: { inputTokens: 3 }, truncated: false } satisfies ProviderToolChatResult);
const events: ChatStreamEvent[] = [
  { type: "delta", text: "a" },
  { type: "reasoning", text: "b" },
  { type: "done", usage: { inputTokens: 1, outputTokens: 2, cachedTokens: 0 } },
  { type: "done" },
  { type: "error", message: "no" },
];
add("ChatStreamEvent", ...events);
writeGolden("providers", cases);

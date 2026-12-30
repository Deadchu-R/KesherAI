import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error: a plain .mjs helper without types
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import type { ProviderRegistry } from "@kesher/providers";
import { LOCAL_TURN_MAX_TOKENS, modelTurnFor, noteWritingSpeed, onModelSettings, onModelSpeed, toolRequestFor } from "./model-turn.js";

type Req = Parameters<typeof toolRequestFor>[3];
const msg = (content: string) => ({ role: "user" as const, content });
const tool = { name: "t", description: "d", inputSchema: {} };
const hebrew = "[KesherAI] Now: Sunday, 2026-11-29 14:05 (Asia/Jerusalem).\n\nמה הבירה של צרפת?\n\n[KesherAI] Reply to the user in Hebrew.";

/** Made-up requests to a model family that has no preset and no thinking levels, so only this module's own rules show. */
const requests: Array<{ provider: string; model: string; location: string; req: unknown; params?: unknown; slot?: string; level?: string }> = [
  { provider: "llamacpp", model: "m", location: "local", req: { messages: [msg("hi")], tools: [] } },
  { provider: "llamacpp", model: "m.GGUF", location: "local", req: { messages: [msg("hi")], tools: [tool], maxTokens: 100 }, slot: "main" },
  { provider: "llamacpp", model: "m", location: "local", req: { messages: [msg("hi")], tools: [], maxTokens: 0 } },
  { provider: "llamacpp", model: "m", location: "local", req: { messages: [msg(hebrew)], tools: [] } },
  { provider: "llamacpp", model: "m", location: "local", req: { messages: [msg("שלום"), { role: "assistant", content: "x" }], tools: [] } },
  { provider: "llamacpp", model: "m", location: "local", req: { messages: [msg("שלום hello world")], tools: [] } },
  { provider: "llamacpp", model: "m", location: "local", req: { messages: [msg("א")], tools: [] } },
  { provider: "llamacpp", model: "m", location: "local", req: { messages: [], tools: [] } },
  { provider: "lmstudio", model: "q", location: "local", req: { messages: [msg("שלום עולם")], tools: [tool] } },
  { provider: "openrouter", model: "q", location: "cloud", req: { messages: [msg("hi")], tools: [], maxTokens: 50, jsonSchema: { type: "object" }, thinkingBudget: 2000, temperature: 0.4 }, level: "high" },
  { provider: "openrouter", model: "q", location: "cloud", req: { messages: [msg("hi")], tools: [], maxTokens: 0, thinkingBudget: 0, temperature: 0 } },
  { provider: "llamacpp", model: "m", location: "local", req: { messages: [msg("hi")], tools: [], temperature: 0.1 }, params: { temperature: 0.2, topP: 0.9, stop: ["END", "ס"] }, slot: "other", level: "off" },
  { provider: "lmstudio", model: "q", location: "server", req: { messages: [msg("hi")], tools: [] }, params: { temperature: 0, stop: [] } },
  { provider: "llamacpp", model: "", location: "local", req: { messages: [], tools: [], maxTokens: null }, slot: "" },
  { provider: "openrouter", model: "q", location: "cloud", req: { messages: [msg("שלום")], tools: [], maxTokens: "0", jsonSchema: false, thinkingBudget: "", temperature: null }, params: { topP: false, stop: 7 } },
];

const speeds = [
  ["m", 200, 600], ["m", 201, 501], ["m", 201, 500], ["m", 1000, 2000], ["modèle/ש", 1001, 9000], ["m", 0, 0], ["m", 202, 1000],
  ["", 202, 501], ["m", "wrong", 501],
] as const;

async function cases(): Promise<unknown[]> {
  onModelSettings(() => undefined);
  const out: unknown[] = [{ function: "LOCAL_TURN_MAX_TOKENS", in: {}, out: LOCAL_TURN_MAX_TOKENS }];
  for (const r of requests) {
    out.push({ function: "toolRequestFor", in: r, out: toolRequestFor(r.provider, r.model, r.location as "local", r.req as Req, r.params as never, r.slot as never, r.level as never) });
  }
  for (const [model, chars, ms] of speeds) {
    const seen: unknown[] = [];
    onModelSpeed((m, t, d) => seen.push([m, t, d]));
    noteWritingSpeed(model, chars as number, ms);
    onModelSpeed(undefined);
    out.push({ function: "noteWritingSpeed", in: { model, chars, ms }, out: seen });
  }
  for (const input of [
    { model: "", chars: 202, ms: 501, record: false },
    { model: "מודל", chars: 202, ms: 501, record: true },
    { model: "m", chars: "wrong", ms: 501, record: true },
  ]) {
    const seen: unknown[] = [];
    onModelSpeed(() => seen.push("previous"));
    onModelSpeed(input.record ? (m, t, d) => seen.push([m, t, d]) : undefined);
    noteWritingSpeed(input.model, input.chars as number, input.ms);
    onModelSpeed(undefined);
    out.push({ function: "onModelSpeed", in: input, out: seen });
  }
  for (const input of [
    { model: "", provider: "llamacpp", record: true },
    { model: "מודל.GGUF", provider: "llamacpp", record: true },
    { model: "m", provider: "llamacpp", record: false },
    { model: "m", provider: "lmstudio", record: true },
    { model: "m", provider: false, record: true },
  ]) {
    const seen: string[] = [];
    onModelSettings(() => { seen.push("previous"); return undefined; });
    onModelSettings(input.record ? (file) => { seen.push(file); return undefined; } : undefined);
    toolRequestFor(input.provider as string, input.model, "local", { messages: [], tools: [] });
    onModelSettings(undefined);
    out.push({ function: "onModelSettings", in: input, out: seen });
  }
  for (const input of [
    { provider: "llamacpp", model: "", location: "local", req: { messages: [], tools: [] } },
    { provider: "llamacpp", model: "m", location: "local", req: { messages: [msg(hebrew)], tools: [] } },
    { provider: "openrouter", model: "m", location: "cloud", req: { messages: [msg("hi")], tools: [], maxTokens: "0" } },
  ]) {
    const registry = {
      resolve: () => ({
        providerModelId: input.model,
        provider: {
          id: input.provider,
          location: input.location,
          chatWithTools: async (request: ReturnType<typeof toolRequestFor>) => {
            out.push({ function: "modelTurnFor", in: input, out: request });
            return { text: "", toolCalls: [] };
          },
        },
      }),
    } as unknown as ProviderRegistry;
    const turn = modelTurnFor(registry, `${input.provider}/fixture`);
    await turn(input.req as Req, new AbortController().signal, () => undefined);
  }
  return out;
}

test("model_turn: the Rust port reads the same cases", async () => {
  const made = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("model_turn", made);
  assert.deepEqual(readGolden("model_turn").map((c: unknown) => JSON.stringify(c)), made.map((c) => JSON.stringify(c)));
});

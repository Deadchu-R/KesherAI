import { test } from "node:test";
import assert from "node:assert/strict";
import { runThinkingFor, type ResolveModel } from "./run-thinking.js";

const resolve: ResolveModel = (id) => {
  const [p, ...rest] = id.split("/");
  if (p === "missing") throw new Error("No provider");
  return { provider: { id: p!, location: p === "gemini" ? "cloud" : "local" }, providerModelId: rest.join("/") };
};

test("a local reasoning model gets the run's thinking level", () => {
  assert.equal(runThinkingFor("llamacpp/Qwen3.8-27B-Q4_K_M.gguf", "low", resolve), "low");
  assert.equal(runThinkingFor("llamacpp/Qwen3.8-27B-Q4_K_M.gguf", "off", resolve), "off");
});

test("nothing is set for a cloud model, a non-reasoning one, an unknown one, or with the setting empty", () => {
  assert.equal(runThinkingFor("gemini/gemini-2.5-flash", "low", resolve), undefined);
  assert.equal(runThinkingFor("llamacpp/gemma-4-31b-it.gguf", "low", resolve), undefined);
  assert.equal(runThinkingFor("missing/x", "low", resolve), undefined);
  assert.equal(runThinkingFor("llamacpp/Qwen3.8-27B.gguf", "", resolve), undefined);
  assert.equal(runThinkingFor(undefined, "low", resolve), undefined);
  // A server that cannot turn thinking off (not llama.cpp) gets low/high only.
  assert.equal(runThinkingFor("lmstudio/qwen3-32b", "off", resolve), undefined);
  assert.equal(runThinkingFor("lmstudio/qwen3-32b", "high", resolve), "high");
});

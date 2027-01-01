/** Golden fixtures of the families' presets for tests/model_presets.rs (CP9-c). */
import { samplingFor } from "../../../packages/shared/src/sampling-presets.js";
import { isReasoningModel, thinkingLevels } from "../../../packages/shared/src/thinking.js";
import { writeGolden } from "../golden.mjs";

const names = [
  "Qwen_Qwen3.6-27B-Q4_K_M.gguf", "llamacpp/Qwen3.5-9B", "qwen-3.5", "Qwen3-14B", "Qwen3-Coder-30B", "qwen3.6-instruct", "Qwen3-8B qwen3-coder", "qwen2.5-7b", "QwQ-32B",
  "gemma-4-26b-a4b-it-Q4_K_M", "gemma4", "gemma-3-12b", "GLM-4.7-flash", "glm4.7", "glm-4.5-air", "glm-5", "glm-4.1",
  "DeepSeek-R1-0528", "deepseek-r1-distill-llama-8b", "deepseek-v3.2", "deepseek-v3", "Llama-3.3-70B-Instruct", "llama-mistral-small-3.2",
  "Mistral-Small-3.2-24B", "ministral-small3-2", "mistral-7b", "Magistral-Small", "devstral-small-3.2", "mixtral-8x7b",
  "phi-4-mini-reasoning", "phi4", "gpt-oss-20b", "SmolLM3-3B", "exaone-deep-7.8b", "granite-3.3-thinking", "kimi-thinking", "seed-oss-36b",
  "Hermes-4-14B", "nemotron-3-nano", "Nemotron-Super-49B", "dictalm-3-nemotron", "claude-sonnet", "",
];
const settings = [undefined, {}, { samplingOff: true }, { samplingOff: false, extra: ["--ctx-size", "4096"] }, { extra: ["--temp", "0.2"] }, { extra: ["--temp=0.2"] }];
const personas = [undefined, {}, { temperature: 0.2 }, { topP: 0.5 }, { temperature: 0, topP: 1 }];

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out });
for (const name of names) {
  add("reasoning", { name }, isReasoningModel(name));
  for (const provider of ["llamacpp", "quick-gpu", "lmstudio", "agent-x"]) for (const location of [undefined, "local", "server", "cloud"] as const) {
    add("levels", { provider, name, location: location ?? null }, thinkingLevels(provider, name, location));
  }
  for (const agent of [false, true]) for (const thinking of [false, true]) add("sampling", { name, agent, thinking }, JSON.stringify(samplingFor(name, { agent, thinking }, undefined)));
}
for (const name of ["qwen3.6", "mistral-small-3.2", "llama-3"]) for (const s of settings) for (const p of personas) {
  add("sampling", { name, agent: true, thinking: false, ...(s ? { settings: s } : {}), ...(p ? { persona: p } : {}) }, JSON.stringify(samplingFor(name, { agent: true, thinking: false }, s, p)));
}
writeGolden("model-presets", cases);

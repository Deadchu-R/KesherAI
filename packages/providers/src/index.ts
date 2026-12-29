/**
 * `@kesher/providers` — the {@link Provider} interface and the built-in
 * adapters. Read `provider.ts` first; docs/PROVIDERS.md walks through
 * writing a new adapter.
 *
 * @packageDocumentation
 */
import { anthropicFactory } from "./anthropic.js";
import { comfyUIFactory } from "./comfyui.js";
import { openAICompatibleFactory } from "./openai-compatible.js";
import { localEngineFactory } from "./local-engine.js";
import type { ProviderFactory } from "./provider.js";

export * from "./provider.js";
export * from "./registry.js";
export * from "./presets.js";
export * from "./sse.js";
export * from "./rate-limit.js";
export { OpenAICompatibleProvider, openAICompatibleFactory, toOpenAIMessages, llamaCppFields, readUsage, isOwnNetworkUrl, setOwnTailnet, getOwnTailnet, type UsageReport } from "./openai-compatible.js";
export { AnthropicProvider, anthropicFactory, onUsageTelemetry, toAnthropicMessages, type UsageTelemetry } from "./anthropic.js";
export { CacheKeeper, MAX_IDLE_KEEPALIVES, type KeepAliveResult } from "./cache-keeper.js";
export { ModelSwitchGuard, isQuotaError, cooldownFrom, type ModelSwitch } from "./model-switch.js";
export { parseToolArguments } from "./tool-args.js";
export { sortKeysDeep, stableTools } from "./stable-tools.js";
export { GROUNDING_MODELS, groundingBody, groundingError, parseGrounding, type GroundedHit } from "./gemini-grounding.js";
export { filterToolsForFreeTier, freeTierSafeModeOn, isGemini3Plus, isPaidGroundingTool, isPaidOnlyModel, PAID_GROUNDING_TOOLS } from "./free-tier.js";
export { ComfyUIProvider, comfyUIFactory, defaultTextToImageWorkflow, type ComfyWorkflow } from "./comfyui.js";

/** The factories the core server registers before loading plugins. */
export { LOCAL_ENGINE_TYPE, LocalEngineProvider, localEngineFactory, parseEngineUrl, engineId, probeEngine, setLocalEngineGate, type EngineProbe, type EngineProblem, type EngineUrl } from "./local-engine.js";
export const BUILT_IN_FACTORIES: readonly ProviderFactory[] = [openAICompatibleFactory, localEngineFactory, anthropicFactory, comfyUIFactory];
export { batchCall, batchCustomId, errorWords, globalBatchFetch, type BatchAdapterOptions, type BatchFetch, type BatchItemResult, type BatchPoll, type BatchProvider, type BatchRequest, type BatchRunState } from "./batch.js";
export { anthropicBatch, parseAnthropicResults, ANTHROPIC_BATCH_VERSION } from "./batch-anthropic.js";
export { geminiBatch, parseGeminiBatch } from "./batch-gemini.js";

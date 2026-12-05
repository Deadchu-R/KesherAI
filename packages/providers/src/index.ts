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
import type { ProviderFactory } from "./provider.js";

export * from "./provider.js";
export * from "./registry.js";
export * from "./presets.js";
export * from "./sse.js";
export * from "./rate-limit.js";
export { OpenAICompatibleProvider, openAICompatibleFactory, toOpenAIMessages, llamaCppFields, readUsage, isOwnNetworkUrl, type UsageReport } from "./openai-compatible.js";
export { AnthropicProvider, anthropicFactory, onUsageTelemetry, toAnthropicMessages, type UsageTelemetry } from "./anthropic.js";
export { CacheKeeper, MAX_IDLE_KEEPALIVES, type KeepAliveResult } from "./cache-keeper.js";
export { parseToolArguments } from "./tool-args.js";
export { GROUNDING_MODELS, groundingBody, groundingError, parseGrounding, type GroundedHit } from "./gemini-grounding.js";
export { ComfyUIProvider, comfyUIFactory, defaultTextToImageWorkflow, type ComfyWorkflow } from "./comfyui.js";
export { QuotaCache, type QuotaCacheEntry, type QuotaCacheDeps } from "./quota-cache.js";
export { readGeminiQuota, parseGeminiStats, geminiBars, type GeminiQuota, type GeminiModelQuota } from "./gemini-quota-reader.js";

/** The factories the core server registers before loading plugins. */
export const BUILT_IN_FACTORIES: readonly ProviderFactory[] = [openAICompatibleFactory, anthropicFactory, comfyUIFactory];

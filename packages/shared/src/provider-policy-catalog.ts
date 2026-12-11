/**
 * Privacy-aware policy and capability registry for coding-task dispatch.
 *
 * Declarative catalog of provider/model metadata (privacy, region, context window, tool support, tier) and a single
 * enforcement point that blocks routes whose `trainsOnData` is true when the workspace is marked Private or Proprietary.
 * The task inbox's dispatcher calls {@link routeAllowed} before picking a model; the UI can read {@link PROVIDER_CATALOG}
 * to show why a provider was refused.
 */

import { freeTierTrains } from "./training-risk.js";

/** How confidential a workspace is. Set per-workspace in settings or inferred from the repo's visibility. */
export type WorkspaceConfidentiality = "Public" | "Internal" | "Private" | "Proprietary";

/** Whether a provider may train on prompts sent to it. Mirrors training-risk.ts but lives next to the catalog. */
export type TrainsOnData = boolean;

/** Region where the provider runs inference. Used for data-residency policies. */
export type ProviderRegion = "us" | "eu" | "il" | "cn" | "global" | "local";

/** What kind of work a model supports. A model may support several. */
export type ModelCapability = "chat" | "code" | "embed" | "image" | "video" | "speech";

/** Pricing / access tier of a model entry. */
export type ModelTier = "free" | "paid" | "relay" | "local";

/** One model inside a provider. */
export interface CatalogModelEntry {
  /** Model id as KesherAI uses it (`<providerId>/<model>`). */
  id: string;
  /** Display name (short). */
  name: string;
  /** Capabilities this model supports. */
  capabilities: ModelCapability[];
  /** Context window size in tokens (approximate). */
  contextTokens: number;
  /** Tier (free / paid / relay / local). */
  tier: ModelTier;
  /** Whether this specific model trains on prompts. Overrides the provider-level flag when present. */
  trainsOnData?: TrainsOnData;
  /** Tool-calling support (for code agents). */
  tools: boolean;
}

/** One provider in the catalog. */
export interface ProviderCatalogEntry {
  /** Connection id (matches training-risk.ts and presets). */
  id: string;
  /** Display name. */
  name: string;
  /** Whether the provider's default terms allow training on prompts. Individual models may override. */
  trainsOnData: TrainsOnData;
  /** Where inference runs. */
  region: ProviderRegion;
  /** Models offered by this provider. */
  models: CatalogModelEntry[];
  /** Optional note shown in the UI (English). */
  note?: string;
}

/**
 * Declarative provider/model catalog. Add new providers here; the enforcement and the UI read the same table.
 *
 * Keep it small: only the providers that background coding agents actually use (GhostCLI, Z.AI GLM, OpenCode, plus
 * the free-cloud helpers already listed in training-risk.ts). Paid APIs that never train are omitted on purpose —
 * they pass the policy automatically.
 */
export const PROVIDER_CATALOG: readonly ProviderCatalogEntry[] = [
  {
    id: "ghostcli",
    name: "GhostCLI",
    trainsOnData: freeTierTrains("ghostcli"),
    region: "global",
    note: "Flat-rate relay to third-party models; retention unknown.",
    models: [
      { id: "ghostcli/auto", name: "GhostCLI auto", capabilities: ["chat", "code"], contextTokens: 128_000, tier: "relay", tools: true },
    ],
  },
  {
    id: "fc-zhipu",
    name: "Z.AI GLM (free cloud)",
    trainsOnData: freeTierTrains("fc-zhipu"),
    region: "cn",
    models: [
      { id: "fc-zhipu/glm-4-flash", name: "GLM-4 Flash", capabilities: ["chat", "code"], contextTokens: 128_000, tier: "free", tools: true },
    ],
  },
  {
    id: "opencode-go",
    name: "OpenCode Go",
    trainsOnData: freeTierTrains("opencode-go"),
    region: "us",
    note: "Contributor-free models require data sharing.",
    models: [
      { id: "opencode-go/contributor-free", name: "Contributor Free", capabilities: ["chat", "code"], contextTokens: 128_000, tier: "free", trainsOnData: true, tools: true },
    ],
  },
  {
    id: "gemini",
    name: "Gemini (free key)",
    trainsOnData: freeTierTrains("gemini"),
    region: "us",
    models: [
      { id: "gemini/gemini-2.5-flash", name: "Gemini 2.5 Flash", capabilities: ["chat", "code"], contextTokens: 1_000_000, tier: "free", tools: true },
    ],
  },
  {
    id: "mistral",
    name: "Mistral (free plan)",
    trainsOnData: freeTierTrains("mistral"),
    region: "eu",
    models: [
      { id: "mistral/mistral-small-latest", name: "Mistral Small", capabilities: ["chat", "code"], contextTokens: 32_000, tier: "free", tools: true },
    ],
  },
  {
    id: "openrouter",
    name: "OpenRouter (:free)",
    trainsOnData: freeTierTrains("openrouter"),
    region: "global",
    models: [
      { id: "openrouter/free", name: "OpenRouter Free", capabilities: ["chat", "code"], contextTokens: 128_000, tier: "free", tools: true },
    ],
  },
  {
    id: "fc-cloudflare",
    name: "Cloudflare Workers AI",
    trainsOnData: freeTierTrains("fc-cloudflare"),
    region: "global",
    models: [
      { id: "fc-cloudflare/@cf/meta/llama-3.3-70b-instruct-fp8-fast", name: "Llama 3.3 70B", capabilities: ["chat", "code"], contextTokens: 128_000, tier: "free", tools: false },
    ],
  },
];

/** Lookup helper: find a provider entry by its connection id. */
export function providerCatalogOf(id: string): ProviderCatalogEntry | undefined {
  return PROVIDER_CATALOG.find((p) => p.id === id);
}

/** Lookup helper: find a model entry by its full KesherAI model id. */
export function modelCatalogOf(modelId: string): { provider: ProviderCatalogEntry; model: CatalogModelEntry } | undefined {
  const slash = modelId.indexOf("/");
  if (slash <= 0) return undefined;
  const provider = providerCatalogOf(modelId.slice(0, slash));
  const model = provider?.models.find((m) => m.id === modelId);
  return model && provider ? { provider, model } : undefined;
}

/**
 * Whether a model may run in a workspace with the given confidentiality level. Blocks any route whose effective
 * `trainsOnData` is true when the workspace is Private or Proprietary. Public and Internal workspaces allow all
 * routes (the user's own `freeTrainingOk` setting still applies elsewhere).
 *
 * @param modelId - KesherAI model id (`<provider>/<model>`).
 * @param confidentiality - The workspace's level.
 * @returns True when the route is allowed.
 */
export function routeAllowed(modelId: string, confidentiality: WorkspaceConfidentiality): boolean {
  if (confidentiality !== "Private" && confidentiality !== "Proprietary") return true;
  const entry = modelCatalogOf(modelId);
  if (!entry) return true; // Unknown providers are not blocked by this registry (legacy behaviour).
  const trains = entry.model.trainsOnData ?? entry.provider.trainsOnData;
  return !trains;
}

/**
 * Why a route was blocked, for logs and tooltips. Returns undefined when the route is allowed or unknown.
 *
 * @param modelId - KesherAI model id.
 * @param confidentiality - The workspace's level.
 */
export function routeBlockReason(modelId: string, confidentiality: WorkspaceConfidentiality): string | undefined {
  if (routeAllowed(modelId, confidentiality)) return undefined;
  const entry = modelCatalogOf(modelId);
  if (!entry) return undefined;
  return `${entry.provider.name} may train on prompts; workspace is ${confidentiality}`;
}
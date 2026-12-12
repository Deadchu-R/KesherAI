/**
 * The provider and model capability registry (task: a privacy-aware provider/model registry with a policy gate,
 * 2026-12-02). Declarative: every route the app can take (`<provider>/<model>`) states where it runs and what its
 * terms allow, as data, so a policy decision never needs a live fetch of a provider's docs.
 *
 * Privacy facts come from training-risk.ts (the table checked against each service's terms); local engines are
 * marked as not training because nothing leaves the machine; a cloud provider whose terms are not on file carries no
 * `privacy` at all, which the gate refuses for restricted workspaces. Use {@link routeAllowedForWorkspace} before
 * sending anything to a route from a Private or Proprietary workspace.
 */

import { z } from "zod";
import {
  ModelLocationSchema,
  ModelPrivacySchema,
  makeModelId,
  modelAllowedForWorkspace,
  type ModelLocation,
  type ModelPrivacy,
  type WorkspaceConfidentiality,
} from "./models.js";
import { TRAINING_RULES, type TrainingRule } from "./training-risk.js";

/** One model (or a group of models) of a provider, with its own privacy posture when it differs from the provider's. */
export const RegistryModelSchema = z.object({
  /** The model half of the id (`<provider>/<id>`), or a pattern matching a group of them (as training-risk.ts does). */
  id: z.union([z.string(), z.instanceof(RegExp)]),
  /** What this model's terms allow. */
  privacy: ModelPrivacySchema,
  /** English note: where the fact came from. */
  why: z.string().optional(),
});

/** See {@link RegistryModelSchema}. */
export type RegistryModel = z.infer<typeof RegistryModelSchema>;

/** One provider in the registry: where it runs, what its terms allow, and any per-model overrides. */
export const ProviderRegistryEntrySchema = z.object({
  /** The connection id (as provider presets and model ids use it). */
  id: z.string().min(1),
  /** Display name. */
  name: z.string().min(1),
  /** Where it runs; see {@link ModelLocationSchema}. */
  location: ModelLocationSchema,
  /** The provider's default posture for every model it serves. Absent: unknown (blocked for restricted workspaces). */
  privacy: ModelPrivacySchema.optional(),
  /** Models whose terms differ from the provider's default. */
  models: z.array(RegistryModelSchema).default([]),
  /** English note: where the fact came from. */
  why: z.string().optional(),
});

/** See {@link ProviderRegistryEntrySchema}. */
export type ProviderRegistryEntry = z.infer<typeof ProviderRegistryEntrySchema>;

/** The whole registry: one declarative list of providers, parsed with this schema before use. */
export const ProviderRegistrySchema = z.array(ProviderRegistryEntrySchema);

/** See {@link ProviderRegistrySchema}. */
export type ProviderRegistry = z.infer<typeof ProviderRegistrySchema>;

/** A route to judge: the two halves of a model id. */
export interface RegistryRoute {
  /** The provider (connection) half. */
  providerId: string;
  /** The model half. */
  providerModelId: string;
}

/** What the gate decided. `why` is always set when `ok` is false. */
export interface ProviderRouteDecision {
  /** True when the route may be used for this workspace. */
  ok: boolean;
  /** English reason, for the error line and the card. */
  why?: string;
}

/** Providers that run on this machine (provider presets.ts): nothing is sent away, so nothing can be trained on. */
const LOCAL_PRESETS: readonly { id: string; name: string; location: ModelLocation }[] = [
  { id: "lmstudio", name: "LM Studio", location: "server" },
  { id: "lmstudio-bionic", name: "LM Studio Bionic", location: "server" },
  { id: "ollama", name: "Ollama", location: "server" },
  { id: "jan", name: "Jan", location: "server" },
  { id: "koboldcpp", name: "KoboldCpp", location: "server" },
  { id: "vllm", name: "vLLM", location: "server" },
  { id: "textgen", name: "Text Generation WebUI", location: "server" },
  { id: "gpt4all", name: "GPT4All", location: "server" },
  { id: "localai", name: "LocalAI / llamafile", location: "server" },
  { id: "comfyui", name: "ComfyUI", location: "local" },
  { id: "llamacpp", name: "llama.cpp (managed)", location: "local" },
];

/** Display names for the connections training-risk.ts knows (the ids are its own). */
const RULE_NAMES: Readonly<Record<string, string>> = {
  "nvidia-nim": "NVIDIA NIM",
  "opencode-go": "OpenCode Go",
  gemini: "Google Gemini",
  mistral: "Mistral",
  openrouter: "OpenRouter",
  zai: "Z.ai",
  "cloudflare-ai": "Cloudflare Workers AI",
  ghostcli: "GhostCLI",
};

/** Cloud presets whose terms are not on file in training-risk.ts: their privacy is unknown, so the gate refuses them. */
const UNKNOWN_CLOUD: readonly { id: string; name: string }[] = [
  { id: "openai", name: "OpenAI" },
  { id: "anthropic", name: "Anthropic" },
  { id: "deepseek", name: "DeepSeek" },
  { id: "xai", name: "xAI (Grok)" },
  { id: "groq", name: "Groq" },
  { id: "sambanova", name: "SambaNova" },
  { id: "cohere", name: "Cohere" },
  { id: "ollama-cloud", name: "Ollama Cloud" },
];

/**
 * One entry from a training rule. A rule that covers the whole connection marks the provider as training; a rule
 * scoped to some models keeps the provider clean and puts the training posture on those models only.
 *
 * @param rule - The rule, as training-risk.ts declares it.
 * @returns The registry entry for that connection.
 */
function entryFromRule(rule: TrainingRule): ProviderRegistryEntry {
  const name = RULE_NAMES[rule.connection] ?? rule.connection;
  if (rule.models) {
    return {
      id: rule.connection,
      name,
      location: "cloud",
      privacy: { trainsOnData: false },
      models: [{ id: rule.models, privacy: { trainsOnData: true }, why: rule.why }],
      why: rule.why,
    };
  }
  return { id: rule.connection, name, location: "cloud", privacy: { trainsOnData: true }, models: [], why: rule.why };
}

/**
 * The built-in registry: local engines (never train), every connection training-risk.ts has checked terms for, and
 * cloud presets with no privacy facts on file (unknown, therefore blocked for restricted workspaces).
 */
export const PROVIDER_REGISTRY: ProviderRegistry = [
  ...LOCAL_PRESETS.map((p) => ({
    id: p.id,
    name: p.name,
    location: p.location,
    privacy: { trainsOnData: false } satisfies ModelPrivacy,
    models: [],
    why: "Runs on this machine; nothing is sent to a service.",
  })),
  ...TRAINING_RULES.map(entryFromRule),
  ...UNKNOWN_CLOUD.map((p) => ({
    id: p.id,
    name: p.name,
    location: "cloud" as const,
    models: [],
    why: "No confirmed no-training terms on file; treated as unknown.",
  })),
];

/**
 * Find a provider in the registry.
 *
 * @param registry - The registry to look in.
 * @param providerId - The connection id.
 * @returns Its entry, or undefined when the route is not in the registry.
 */
export function findProvider(registry: ProviderRegistry, providerId: string): ProviderRegistryEntry | undefined {
  return registry.find((p) => p.id === providerId);
}

/**
 * The privacy posture a specific route has: the model's own override when there is one, else the provider's default.
 *
 * @param registry - The registry to resolve against.
 * @param route - The route to judge.
 * @returns The posture, or undefined when the route is unknown or the registry has no facts for it.
 */
export function resolveRoutePrivacy(registry: ProviderRegistry, route: RegistryRoute): ModelPrivacy | undefined {
  const provider = findProvider(registry, route.providerId);
  if (!provider) return undefined;
  const override = provider.models.find((m) =>
    typeof m.id === "string" ? m.id === route.providerModelId : m.id.test(route.providerModelId),
  );
  return override?.privacy ?? provider.privacy;
}

/**
 * The policy gate: may this route be used from a workspace with this confidentiality? Only Private and Proprietary
 * workspaces restrict routes; there the route must be in the registry, carry privacy facts, and its resolved posture
 * must have `trainsOnData` false (`modelAllowedForWorkspace` refuses the rest, including unknown facts).
 *
 * @param registry - The registry to judge against (usually {@link PROVIDER_REGISTRY}).
 * @param route - The route, the two halves of the model id.
 * @param level - The workspace's confidentiality tag.
 * @returns Whether the route is allowed, and why not when it is not.
 */
export function routeAllowedForWorkspace(
  registry: ProviderRegistry,
  route: RegistryRoute,
  level: WorkspaceConfidentiality,
): ProviderRouteDecision {
  if (level !== "Private" && level !== "Proprietary") {
    return { ok: true, why: `Confidentiality "${level}" does not restrict routes.` };
  }
  if (!findProvider(registry, route.providerId)) {
    return { ok: false, why: `Provider "${route.providerId}" is not in the provider registry; refusing for a ${level} workspace.` };
  }
  const privacy = resolveRoutePrivacy(registry, route);
  const checked = modelAllowedForWorkspace({ id: makeModelId(route.providerId, route.providerModelId), privacy }, level);
  return checked.ok ? { ok: true } : { ok: false, why: checked.why };
}

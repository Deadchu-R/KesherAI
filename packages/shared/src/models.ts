import { z } from "zod";

/**
 * Where a model runs. Used for the "local" / "server" / "cloud" badge in the
 * UI and for the "local only" switch that hides everything else.
 */
export const ModelLocationSchema = z.enum(["local", "server", "cloud"]);

/** Where a model runs; see {@link ModelLocationSchema}. */
export type ModelLocation = z.infer<typeof ModelLocationSchema>;

/**
 * Privacy posture of a provider or model: whether prompts may be used to
 * train future models, and what retention applies. Carried on every
 * {@link ModelInfo} so dispatch can refuse routes that violate workspace
 * confidentiality without re-fetching provider docs.
 */
export const ModelPrivacySchema = z.object({
  /** True when the provider may use prompts/responses to train future models unless the user opts out. */
  trainsOnData: z.boolean(),
  /** ISO region tag or free-form region hint (e.g. "us", "eu", "cn-global"). Empty when unknown. */
  region: z.string().optional(),
  /** Maximum context length in tokens, when known. Lets dispatch skip models that cannot hold the task. */
  contextTokens: z.number().int().positive().optional(),
  /** Tool-calling support: "none" | "chat" | "tools". Defaults to "chat" when omitted. */
  toolSupport: z.enum(["none", "chat", "tools"]).optional(),
  /** Pricing/tier label ("free", "paid", "enterprise") for UI grouping and policy rules. */
  tier: z.string().optional(),
});

/** See {@link ModelPrivacySchema}. */
export type ModelPrivacy = z.infer<typeof ModelPrivacySchema>;

/**
 * Workspace confidentiality level. A workspace marked Private or Proprietary
 * must never be routed to a provider whose {@link ModelPrivacy.trainsOnData}
 * is true; see {@link modelAllowedForWorkspace}.
 */
export const WorkspaceConfidentialitySchema = z.enum(["Public", "Internal", "Private", "Proprietary"]);

/** See {@link WorkspaceConfidentialitySchema}. */
export type WorkspaceConfidentiality = z.infer<typeof WorkspaceConfidentialitySchema>;

/**
 * Whether a model may serve a workspace with the given confidentiality.
 * Missing privacy metadata is treated as unknown and refused for Private /
 * Proprietary workspaces so a catalog mistake cannot leak code.
 *
 * @param model - The candidate model (its optional {@link ModelInfo.privacy}).
 * @param level - The workspace's confidentiality tag.
 * @returns `ok: true` when allowed, or `why` (English) explaining the block.
 */
export function modelAllowedForWorkspace(
  model: Pick<ModelInfo, "id" | "privacy">,
  level: WorkspaceConfidentiality,
): { ok: boolean; why?: string } {
  if (level !== "Private" && level !== "Proprietary") return { ok: true };
  const p = model.privacy;
  if (!p) return { ok: false, why: `${model.id} has no privacy metadata; refusing for ${level} workspace` };
  if (p.trainsOnData) return { ok: false, why: `${model.id} trains on data; blocked for ${level} workspace` };
  return { ok: true };
}

/**
 * A model as the rest of the app sees it, regardless of which provider
 * serves it.
 */
export const ModelInfoSchema = z.object({
  /** Globally unique id: `<providerId>/<providerModelId>`. Build it with {@link makeModelId}. */
  id: z.string(),
  /** The provider that serves this model, e.g. `lmstudio` or `comfyui`. */
  providerId: z.string(),
  /** The id the provider itself uses, e.g. `qwen3-14b` or `flux1-dev.safetensors`. */
  providerModelId: z.string(),
  /** Human-readable name. */
  name: z.string(),
  /** Category id, see `categories.ts`. */
  category: z.string(),
  location: ModelLocationSchema,
  /** Optional free-form details such as quantization or context length. */
  details: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  /** Privacy, region, context, tool support and tier metadata for policy checks. Optional for backwards compat. */
  privacy: ModelPrivacySchema.optional(),
});

/** A model as the rest of the app sees it; see {@link ModelInfoSchema}. */
export type ModelInfo = z.infer<typeof ModelInfoSchema>;

/** The two halves of a model id. */
export interface ModelRef {
  /** Id of the provider that serves the model. */
  providerId: string;
  /** Id the provider uses for the model. */
  providerModelId: string;
}

/**
 * Builds a global model id from its provider and the provider's own id.
 *
 * @param providerId - e.g. `ollama`.
 * @param providerModelId - e.g. `llama3.2:3b`. May itself contain slashes.
 * @returns `"<providerId>/<providerModelId>"`.
 */
export function makeModelId(providerId: string, providerModelId: string): string {
  return `${providerId}/${providerModelId}`;
}

/**
 * Splits a global model id back into its provider and provider model id.
 * Only the first slash separates them, so provider ids may not contain one
 * but provider model ids (like `Qwen/Qwen3-14B`) may.
 *
 * @param modelId - A string produced by {@link makeModelId}.
 * @returns The two halves.
 * @throws Error if the id has no slash.
 */
export function parseModelId(modelId: string): ModelRef {
  const slash = modelId.indexOf("/");
  if (slash <= 0) throw new Error(`Invalid model id "${modelId}": expected "<provider>/<model>"`);
  return { providerId: modelId.slice(0, slash), providerModelId: modelId.slice(slash + 1) };
}

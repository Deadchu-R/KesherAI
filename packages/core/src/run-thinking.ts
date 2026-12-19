/**
 * The thinking level for unattended task runs on a local model (12-MP, WORK_LIST Backlog 12): a cheap default
 * (`selfWork.thinking`, "low") so a reasoning model does not spend a run's whole budget thinking, given only to a
 * model that takes a level (shared thinkingLevels: local reasoning models; cloud ones are left as they are).
 */
import { thinkingLevels, type ThinkingLevel } from "@kesher/shared";

/** How a model id is looked up (the provider registry's resolve). */
export type ResolveModel = (modelId: string) => { provider: { id: string; location?: "local" | "server" | "cloud" }; providerModelId: string };

/**
 * The level a run's chat gets.
 *
 * @param modelId - The run's model (undefined: none known, nothing set).
 * @param setting - `selfWork.thinking` ("" = the model's own).
 * @param resolve - The registry's resolve.
 * @returns The level, or undefined to leave the model's default.
 */
export function runThinkingFor(modelId: string | undefined, setting: "" | ThinkingLevel | undefined, resolve: ResolveModel): ThinkingLevel | undefined {
  if (!modelId || !setting) return undefined;
  try {
    const { provider, providerModelId } = resolve(modelId);
    return thinkingLevels(provider.id, providerModelId, provider.location).includes(setting) ? setting : undefined;
  } catch {
    return undefined;
  }
}

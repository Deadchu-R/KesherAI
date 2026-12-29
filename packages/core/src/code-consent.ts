/**
 * Whether the code of a folder may go to a service that may train on it (shared training-risk.ts). A new install asks
 * per folder; an installed one keeps sending (config-keep.ts sets `privacy.codeToTraining`). The guard enforces it
 * (privacy-guard.ts); the folder pickers ask the question (routes/privacy.ts).
 */
import { resolve } from "node:path";

/** The settings the decision reads. */
export interface CodeConsentSettings {
  privacy?: { codeToTraining?: boolean; codeFolders?: Record<string, boolean> };
  taskInbox?: { opencode?: { freeTrainingOk?: boolean }; geminiCode?: { freeTrainingOk?: boolean } };
}

/**
 * The key a folder's answer is saved under.
 *
 * @param folder - The folder's path.
 */
export function codeFolderKey(folder: string): string {
  const full = resolve(folder);
  return process.platform === "win32" ? full.toLowerCase() : full;
}

/**
 * The user's answer for a folder.
 *
 * @param settings - The settings.
 * @param folder - The folder's path.
 * @returns The answer, or undefined while the folder was not asked about.
 */
export function codeFolderAnswer(settings: CodeConsentSettings, folder: string): boolean | undefined {
  const answers = settings.privacy?.codeFolders;
  const key = codeFolderKey(folder);
  // Only a saved `true` is a yes (a hand-edited "false" is not).
  return answers && Object.hasOwn(answers, key) ? answers[key] === true : undefined;
}

/**
 * Whether a folder's code may go to this model. A folder's own answer wins. Without one, the install-wide setting
 * decides, and a run no one watches may also follow the Task inbox's switch for that service.
 *
 * @param settings - The settings.
 * @param folder - The code folder (with a worktree: the user's checkout).
 * @param modelId - The model the code would go to.
 * @param unattended - No one watches the run (task inbox, self-work).
 */
export function codeMayTrain(settings: CodeConsentSettings, folder: string, modelId: string, unattended: boolean): boolean {
  const answer = folder ? codeFolderAnswer(settings, folder) : undefined;
  if (answer !== undefined) return answer;
  if (settings.privacy?.codeToTraining === true) return true;
  const inbox = modelId.startsWith("gemini/") ? settings.taskInbox?.geminiCode : settings.taskInbox?.opencode;
  return unattended && inbox?.freeTrainingOk === true;
}

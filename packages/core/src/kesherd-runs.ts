/**
 * Long work that runs in kesherd (design D5, docs/KESHERD.md): the app starts a run of a fixed kind and follows it by
 * its number. Anything it cannot use (kesherd off or not running, a busy table, a failed run, too long) is undefined,
 * and the caller does the work itself.
 */
import { isAbsolute, join } from "node:path";
import { askKesherdFor } from "./kesherd-port.js";
import { computerFolders, type FoundModel, type ModelFolder } from "./model-scan.js";
import type { KesherServices } from "./services.js";

type Services = Pick<KesherServices, "config" | "paths" | "kesherd">;

/** Each follow waits this long for the run's end, inside the request's 5 s limit. */
const WAIT_SECONDS = 4;
/** After about two minutes the app does the work itself. */
const MAX_FOLLOWS = 30;

/** One answer of `/v1/runs`, or undefined. */
async function ask<T>(path: string, s: Services, body?: unknown): Promise<T | undefined> {
  const text = await askKesherdFor(path, s, undefined, body === undefined ? undefined : { method: "POST", body });
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}

/**
 * {@link import("./model-scan.js").scanComputer}, run in kesherd.
 *
 * @param s - The services (settings, data folder, the desktop app's kesherd).
 * @param home - Home folder (for tests).
 * @param env - Environment (for tests).
 * @returns Folders that hold models, with what is in them; undefined when the app must scan itself.
 */
export async function scanComputerInKesherd(s: Services, home?: string, env?: NodeJS.ProcessEnv): Promise<Array<ModelFolder & { models: FoundModel[] }> | undefined> {
  if (s.config?.kesherd?.enabled !== true) return undefined;
  const folders = computerFolders(s.config.modelFolders, home, env);
  // Node's `join` tidies a path and Rust keeps it as written, so only tidy full paths go to kesherd.
  if (folders.some((f) => !isAbsolute(f.folder) || join(f.folder) !== f.folder)) return undefined;
  const run = (await ask<{ run?: unknown }>("/v1/runs", s, { kind: "model-scan", folders }))?.run;
  if (typeof run !== "number") return undefined;
  for (let i = 0; i < MAX_FOLLOWS; i++) {
    const at = await ask<{ state?: unknown; models?: unknown }>(`/v1/runs?run=${run}&wait=${WAIT_SECONDS}`, s);
    if (at?.state === "running") continue;
    if (at?.state !== "done" || !Array.isArray(at.models)) return undefined;
    const models = at.models as FoundModel[];
    return folders.map((f) => ({ ...f, models: models.filter((m) => m.folder === f.folder) })).filter((f) => f.models.length > 0);
  }
  return undefined;
}

/**
 * A settings change that kesherd answers as a patch (design D3, docs/KESHERD.md): the app applies it to its memory and
 * saves. The app stays the only writer of the settings file.
 */
import { KesherConfigSchema, type KesherConfig } from "./config.js";
import { askKesherdFor } from "./kesherd-port.js";
import type { KesherServices } from "./services.js";

/**
 * The patch for a change route. Call it only after the app's own checks of the caller.
 *
 * @param path - The route's path; the change is its `PUT`.
 * @param body - The request's body.
 * @param keys - The settings this route may change. A patch that names anything else is refused as a whole.
 * @param s - The services (settings, data folder, the desktop app's kesherd).
 * @returns The new values, each checked by the config's schema; undefined when the app must do the change itself.
 */
export async function askKesherdPatch<K extends keyof KesherConfig>(path: string, body: unknown, keys: readonly K[], s: Pick<KesherServices, "config" | "paths" | "kesherd">): Promise<Pick<KesherConfig, K> | undefined> {
  // A missing or odd body is the app's to answer.
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
  const text = await askKesherdFor(path, s, undefined, { method: "PUT", body });
  if (text === undefined) return undefined;
  try {
    const patch = (JSON.parse(text) as { patch?: Record<string, unknown> }).patch;
    if (!patch || Object.keys(patch).some((k) => !(keys as readonly string[]).includes(k))) return undefined;
    const out: Record<string, unknown> = {};
    for (const key of keys) {
      if (patch[key] === undefined) return undefined;
      const checked = KesherConfigSchema.shape[key as keyof typeof KesherConfigSchema.shape].safeParse(patch[key]);
      if (!checked.success) return undefined;
      out[key] = checked.data;
    }
    return out as Pick<KesherConfig, K>;
  } catch {
    return undefined;
  }
}

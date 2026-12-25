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

/** What a change route may touch: `true`, the patch's value replaces the setting; an object, only these fields of it are changed (`*`: any name). */
export type Allowed = true | { [field: string]: Allowed };

/** A patch laid over the current value: only the fields the patch names change, and `null` removes one. Throws on anything not allowed. */
function laid(current: unknown, patch: unknown, allowed: Allowed): unknown {
  if (allowed === true) return patch;
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new Error("not a patch");
  const out: Record<string, unknown> = { ...(current as Record<string, unknown> | undefined) };
  for (const [field, value] of Object.entries(patch)) {
    const may = Object.hasOwn(allowed, field) ? allowed[field] : allowed["*"];
    if (!may || field === "__proto__") throw new Error("not allowed");
    if (value === null) delete out[field];
    else out[field] = laid(out[field], value, may);
  }
  return out;
}

/** A plain object (a settings section), not a list or a value. */
const isSection = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Puts a changed setting in place. A section stays the same object, as when the app changes it: parts of the app hold it (`Devices` holds `remote`). */
function replace(config: KesherConfig, key: keyof KesherConfig, value: unknown): void {
  const now: unknown = config[key];
  if (!isSection(now) || !isSection(value)) return void Object.assign(config, { [key]: value });
  for (const field of Object.keys(now)) if (!Object.hasOwn(value, field)) delete now[field];
  Object.assign(now, value);
}

/**
 * A change that merges with what is there, made through kesherd's patch (design D3, docs/KESHERD.md). The patch holds
 * only what the request asked for; it is laid over the settings as they are when the answer arrives, so nothing removed
 * meanwhile comes back. Call it only after the app's own checks of the caller and of the request.
 *
 * @param path - The route's path.
 * @param body - The request's body.
 * @param allowed - The settings this route may change; a patch that names anything else is refused as a whole.
 * @param s - The services.
 * @returns True when the settings were changed (the caller saves); false when the app must do the change itself.
 */
export async function changeFromKesherd(path: string, body: unknown, allowed: { [K in keyof KesherConfig]?: Allowed }, s: Pick<KesherServices, "config" | "paths" | "kesherd">): Promise<boolean> {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  const text = await askKesherdFor(path, s, undefined, { method: "PUT", body });
  if (text === undefined) return false;
  try {
    const { patch } = JSON.parse(text) as { patch?: Record<string, unknown> };
    if (!patch) return false;
    const next: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(patch)) {
      const may = Object.hasOwn(allowed, key) ? allowed[key as keyof KesherConfig] : undefined;
      if (!may) return false;
      next[key] = laid(s.config[key as keyof KesherConfig], value, may);
      if (!KesherConfigSchema.shape[key as keyof typeof KesherConfigSchema.shape].safeParse(next[key]).success) return false;
    }
    for (const [key, value] of Object.entries(next)) replace(s.config, key as keyof KesherConfig, value);
    return true;
  } catch {
    return false;
  }
}

/**
 * kesherd's patch for one approval: its place in the list and what to do with it.
 *
 * @param method - `DELETE` revokes; `PUT` changes how long it holds.
 * @param index - The place the request named.
 * @param body - The `PUT`'s body.
 * @param s - The services.
 * @returns The change; undefined when the app must work it out itself.
 */
export async function askKesherdApproval(method: "PUT" | "DELETE", index: number, body: unknown, s: Pick<KesherServices, "config" | "paths" | "kesherd">): Promise<{ remove?: boolean; forMinutes?: number } | undefined> {
  const text = await askKesherdFor(`/api/permissions/${index}`, s, undefined, { method, body });
  if (text === undefined) return undefined;
  try {
    const p = (JSON.parse(text) as { patch?: { permissions?: { index?: unknown; remove?: unknown; forMinutes?: unknown } } }).patch?.permissions;
    if (p?.index !== index) return undefined;
    if (method === "DELETE") return p.remove === true ? { remove: true } : undefined;
    return typeof p.forMinutes === "number" && p.forMinutes >= 0 ? { forMinutes: p.forMinutes } : undefined;
  } catch {
    return undefined;
  }
}

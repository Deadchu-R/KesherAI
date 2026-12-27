/**
 * A download fetched by kesherd (design D5, docs/KESHERD.md, "The download run"): only with `kesherd.enabled` on, only
 * into the app's own folders. Anything it cannot use (not running, an address or folder kesherd refuses, a failed run)
 * answers false, and the download queue fetches the file itself as before. A run that may still be writing the file
 * fails the download instead.
 */
import { isAbsolute, join, relative, sep } from "node:path";
import { ExternalUnsure, type ExternalFetch } from "@kesher/downloads";
import { askKesherdFor } from "./kesherd-port.js";
import { startKesherdRun } from "./kesherd-start.js";
import type { KesherServices } from "./services.js";

type Services = Pick<KesherServices, "config" | "paths" | "kesherd">;

/** Each follow waits at most this long, so the progress stays live. */
const WAIT_SECONDS = 1;
/** After a cancel, this many follows for the run's end. */
const STOP_FOLLOWS = 10;

/**
 * The folder of kesherd's fixed list that holds a destination, and the path inside it.
 *
 * @param s - The services (settings, data folder).
 * @param dest - The download's destination.
 * @returns `{ root, path }` with `/` between the parts; undefined when the file is in none of the app's folders.
 */
export function kesherdPlace(s: Services, dest: string): { root: string; path: string } | undefined {
  const { config } = s;
  const roots: Array<[string, string | undefined]> = [
    ["engines", join(s.paths.root, "engines")],
    ["models", config.modelsDir || join(s.paths.root, "models")],
    ["comfy-models", config.comfyui?.modelsDir],
    ["heavy-models", config.heavyDir ? join(config.heavyDir, "models") : undefined],
  ];
  for (const [root, dir] of roots) {
    if (!dir || !isAbsolute(dir)) continue;
    const path = relative(dir, dest);
    if (path && !isAbsolute(path) && path.split(sep)[0] !== "..") return { root, path: path.split(sep).join("/") };
  }
  return undefined;
}

/**
 * The download queue's {@link ExternalFetch} that runs in kesherd.
 *
 * @param services - The services now (kesherd's link is set after start-up).
 * @returns The fetcher.
 */
export function kesherdDownloader(services: () => Services): ExternalFetch {
  return async (req, o) => {
    const s = services();
    if (s.config?.kesherd?.enabled !== true) return false;
    const place = kesherdPlace(s, req.dest);
    if (!place) return false;
    const ask = async <T>(path: string, body?: unknown): Promise<T | undefined> => {
      const text = await askKesherdFor(path, s, undefined, body === undefined ? undefined : { method: "POST", body });
      try {
        return text === undefined ? undefined : (JSON.parse(text) as T);
      } catch {
        return undefined;
      }
    };
    const body = { kind: "download", url: req.url, ...place, ...(o.sha256 ? { sha256: o.sha256.toLowerCase() } : {}), ...(o.size ? { size: o.size } : {}) };
    const run = await startKesherdRun(s, body);
    if (run === "refused") return false;
    if (run === "busy" || run === "lost") throw new ExternalUnsure("kesherd may be downloading this file. Wait a little, then try again.");
    const follow = () => ask<{ state?: unknown; bytes?: unknown; folders?: unknown }>(`/v1/runs?run=${run}&wait=${WAIT_SECONDS}`);
    while (!o.signal.aborted && !o.limited()) {
      const at = await follow();
      if (at?.state === "done") return true;
      if (at?.state !== "running") {
        if (at?.state === "failed" || at?.state === "cancelled") return false;
        break;
      }
      if (typeof at.bytes === "number") o.progress(at.bytes, typeof at.folders === "number" && at.folders > 0 ? at.folders : undefined);
    }
    // Stopped, slowed or unreadable: kesherd stops, and leaves what arrived as `<dest>.part` before the run ends.
    await ask("/v1/runs/cancel", { run });
    for (let i = 0; i < STOP_FOLLOWS; i++) {
      const at = await follow();
      if (at?.state === "done") return true;
      if (at?.state === "failed" || at?.state === "cancelled") return false;
    }
    throw new ExternalUnsure("kesherd stopped answering and may still be downloading this file. Wait a little, then try again.");
  };
}

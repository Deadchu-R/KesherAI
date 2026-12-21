/**
 * The first work moved into kesherd (docs/KESHERD.md): the code panel's "search in the folder". With `kesherd.enabled`
 * on and kesherd running, its `GET /v1/folder-search` reads the files, so the scan of a big folder is faster and not
 * this process's work. Off (the default), not running, too old, too slow or an odd answer: {@link searchFolder} does it here.
 */
import { isKesherdFolderSearch } from "@kesher/shared";
import { searchFolder, type SearchHit } from "./folder-search.js";
import { isLoopbackUrl, pickKesherd, type KesherdLink, type KesherdTarget } from "./kesherd-probe.js";

/** The most hits kesherd gives (its contract's `limit`). */
const MAX_LIMIT = 1000;

/** How to reach kesherd, when the setting is on. */
export interface KesherdSearchOptions {
  /** `kesherd.enabled`; off searches here without a request. */
  enabled: boolean;
  /** From kesherdTarget (kesherd started by hand). */
  target: KesherdTarget;
  /** The desktop app's own kesherd; used first when it runs. */
  link?: KesherdLink;
  /** fetch (a fake in tests). */
  fetch?: typeof fetch;
  /** How long to wait for kesherd (default 11 s: it gives up by itself after 10 s). */
  timeoutMs?: number;
}

/** The order {@link searchFolder} walks in: folder by folder, names by localeCompare, then the line. */
function byPlace(a: SearchHit, b: SearchHit): number {
  const [x, y] = [a.path.split("/"), b.path.split("/")];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i]!.localeCompare(y[i]!);
    if (d) return d;
  }
  return x.length - y.length || a.line - b.line;
}

/** Asks kesherd; undefined when it cannot answer (the caller then searches here). */
async function askKesherd(root: string, query: string, limit: number, o: KesherdSearchOptions): Promise<SearchHit[] | undefined> {
  const { target } = await pickKesherd(o.target, o.link);
  if (!target.token || !isLoopbackUrl(target.url)) return undefined;
  const params = new URLSearchParams({ root, text: query, limit: String(limit) });
  try {
    const r = await (o.fetch ?? fetch)(`${target.url}/v1/folder-search?${params}`, { headers: { authorization: `Bearer ${target.token}` }, signal: AbortSignal.timeout(o.timeoutMs ?? 11_000) });
    if (!r.ok) {
      await r.body?.cancel();
      return undefined;
    }
    const body: unknown = await r.json();
    return isKesherdFolderSearch(body) ? body.hits.sort(byPlace) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * {@link searchFolder}, done by kesherd when it is on and answers. The hits and their order are the same; only when
 * there are more than `limit` hits (or more files than one search reads) may the two keep different ones, because
 * kesherd visits names in byte order.
 *
 * @param root - The folder (a full path).
 * @param query - The text to find (at least 2 characters).
 * @param kesherd - Whether and where kesherd runs.
 * @param limit - The most hits to return.
 * @returns The hits, file by file in name order.
 */
export async function searchFolderFast(root: string, query: string, kesherd: KesherdSearchOptions, limit = 200): Promise<SearchHit[]> {
  const ask = kesherd.enabled && query.length >= 2 && limit >= 1 && limit <= MAX_LIMIT;
  return (ask ? await askKesherd(root, query, limit, kesherd) : undefined) ?? searchFolder(root, query, limit);
}

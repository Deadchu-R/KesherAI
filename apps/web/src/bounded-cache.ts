/**
 * Puts a value into a small in-memory cache that never grows past `max` entries: expired entries go first, then
 * the oldest. Used by page caches that live as long as the page (a Map keyed by a request path).
 *
 * @param cache - The cache (entries must carry the time they were stored in `at`).
 * @param key - The entry's key.
 * @param entry - The entry to store.
 * @param max - The most entries to keep (including this one).
 * @param keepMs - How long an entry counts as fresh; older ones are dropped first.
 * @param now - The current time (a parameter for tests).
 */
export function setBounded<V extends { at: number }>(cache: Map<string, V>, key: string, entry: V, max: number, keepMs: number, now = Date.now()): void {
  cache.delete(key);
  cache.set(key, entry);
  if (cache.size <= max) return;
  for (const [k, v] of cache) if (cache.size > max && now - v.at >= keepMs) cache.delete(k);
  // A Map keeps insertion order, so the first keys are the oldest.
  for (const k of cache.keys()) {
    if (cache.size <= max) break;
    cache.delete(k);
  }
}

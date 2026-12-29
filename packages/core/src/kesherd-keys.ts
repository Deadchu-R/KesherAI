/**
 * The model connections' keys, handed to kesherd over the app link (RUST_DECISIONS 2, KS2.1). kesherd holds them in
 * memory only; they are never written to disk or logged, and it drops them when the app says goodbye or stops answering.
 */
import type { KesherConfig } from "./config.js";

/** One key with the connection it belongs to: kesherd gives it only to a connection with the same id, type and address. */
export interface HandedKey {
  id: string;
  type: string;
  baseUrl?: string;
  key: string;
}

/** config.ts's mark of a sealed secret: a text that was not opened is not a key. */
const SEALED = "enc:v1:";

/**
 * @param providers - The connections as the app holds them, with their keys open.
 * @returns What to hand over: one entry per connection that has a key.
 */
export function handedKeys(providers: KesherConfig["providers"]): HandedKey[] {
  return providers.flatMap(({ id, type, baseUrl, apiKey }) => (apiKey && !apiKey.startsWith(SEALED) ? [{ id, type, ...(baseUrl === undefined ? {} : { baseUrl }), key: apiKey }] : []));
}

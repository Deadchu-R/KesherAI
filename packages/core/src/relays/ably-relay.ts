/**
 * The Ably backup relay as the server sees it: core's name for the adapter and the way to make one.
 *
 * The Ably protocol lives once, in @kesher/shared's relay-transport.ts: the phone's hub page runs the very
 * same adapter in the browser (apps/hub/page/device.ts) and the hub build compiles only what that page
 * imports, so a second copy here would be a second protocol to keep in step. This module is core's entry
 * to it — server code makes its Ably relay here instead of reaching into the shared file directly.
 */
import { AblyTransport, type RelayDeps, type RelayKeys } from "@kesher/shared";

/** The Ably realtime relay — native WebSocket frames and fetch only, no Ably SDK — under core's name. */
export { AblyTransport as AblyRelay };

/**
 * The Ably relay for the configured keys: the first backup path when an Ably key is set.
 *
 * @param keys - The backup relays' keys.
 * @param deps - Network and clock; the caller passes the native WebSocket and fetch it wants.
 * @returns One transport when an Ably key is configured, nothing when it is not.
 */
export function makeAblyRelay(keys: RelayKeys, deps: RelayDeps): AblyTransport | undefined {
  return keys.ably ? new AblyTransport(keys.ably.key, deps) : undefined;
}

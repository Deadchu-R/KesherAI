/**
 * Loads the sync bindings — reactive state subscriptions and delta ingestion — of the same optional addon as the
 * capture functions (native/remote-capture, named in apps/desktop/src/native-capture.ts). The contract both sides
 * keep is packages/shared/src/sync-ffi.ts; the native store and its ready-to-drop-in source live in
 * docs/SYNC_FFI.md.
 *
 * The binding is optional like the addon itself: no file, a load error, a build without `syncApiVersion` or another
 * version all end in `createMemorySync()` (mode `"memory"`), so the UI and the mobile harnesses run the same
 * subscription flow either way.
 */
import { Buffer } from "node:buffer";
import { createMemorySync, type SyncAdapter, type SyncUpdate } from "@kesher/shared";

/** The JS names the addon exports (napi camelCases the Rust snake_case functions). */
export interface SyncBinding {
  /** The binding's version; the loader refuses any other one. */
  syncApiVersion(): number;
  /**
   * Follow a thread's updates (napi calls back error-first).
   *
   * @param threadId - The thread to follow, or `""` for every thread.
   * @param callback - Receives `(error, update)` after each applied delta.
   * @returns The subscription id for {@link SyncBinding.unsubscribe}.
   */
  subscribe(threadId: string, callback: (error: Error | null, update: SyncUpdate) => void): number;
  /**
   * Release one subscription (its threadsafe function).
   *
   * @param subId - The id {@link SyncBinding.subscribe} returned.
   * @returns False when the id is unknown.
   */
  unsubscribe(subId: number): boolean;
  /**
   * Apply one remote delta and return the update subscribers received.
   *
   * @param threadId - The thread the delta belongs to.
   * @param hlc - The delta's HLC stamp.
   * @param delta - The delta's bytes (UTF-8 text, one operation per line).
   * @throws When the delta is malformed.
   */
  applyDelta(threadId: string, hlc: string, delta: Buffer): SyncUpdate;
  /**
   * A thread's current state, or null when it has none yet.
   *
   * @param threadId - The thread to read.
   */
  threadState(threadId: string): SyncUpdate | null;
  /** How many subscriptions are live (the leak check). */
  subscriptionCount(): number;
  /** How many threads hold state. */
  threadCount(): number;
  /** Release every subscription and clear every thread; returns how many were released. */
  syncReset(): number;
}

/** The version this process speaks — `SYNC_API_VERSION` of the Rust binding. */
export const SYNC_FFI_VERSION = 1;

/** Every function the binding must export before it is used at all. */
const REQUIRED: Array<keyof SyncBinding> = [
  "syncApiVersion",
  "subscribe",
  "unsubscribe",
  "applyDelta",
  "threadState",
  "subscriptionCount",
  "threadCount",
  "syncReset",
];

/**
 * Load the addon's sync binding and check it: every function present and `syncApiVersion()` equal to
 * {@link SYNC_FFI_VERSION}. Never throws — an addon that cannot be trusted returns undefined.
 *
 * @param file - The `.node` file to load (undefined when the addon is not shipped).
 * @param load - How to load it (`createRequire(import.meta.url)` in production, a fake in tests).
 * @returns The checked binding, or undefined when it must not be used.
 */
export function loadSyncBinding(file: string | undefined, load: (f: string) => unknown): SyncBinding | undefined {
  if (!file) return undefined;
  let loaded: unknown;
  try {
    loaded = load(file);
  } catch {
    return undefined;
  }
  if (typeof loaded !== "object" || loaded === null) return undefined;
  const candidate = loaded as Record<string, unknown>;
  for (const name of REQUIRED) {
    if (typeof candidate[name] !== "function") return undefined;
  }
  const binding = candidate as unknown as SyncBinding;
  try {
    if (binding.syncApiVersion() !== SYNC_FFI_VERSION) return undefined;
  } catch {
    return undefined;
  }
  return binding;
}

/**
 * Wrap a checked binding as a {@link SyncAdapter}: the napi callback is error-first (the native store never calls
 * back with an error; a future one drops the update instead of throwing inside the addon's callback), and deltas go
 * over as bytes.
 *
 * @param binding - A binding that passed {@link loadSyncBinding}.
 * @returns The adapter in mode `"napi"`.
 */
export function syncAdapter(binding: SyncBinding): SyncAdapter {
  return {
    mode: "napi",
    subscribe(threadId, onDelta) {
      return binding.subscribe(threadId, (error, update) => {
        if (!error) onDelta(update);
      });
    },
    unsubscribe(subId) {
      return binding.unsubscribe(subId);
    },
    applyDelta(threadId, hlc, delta) {
      // Buffer.from takes both the text and the bytes form of a delta.
      return binding.applyDelta(threadId, hlc, Buffer.from(delta));
    },
    threadState(threadId) {
      return binding.threadState(threadId);
    },
    subscriptionCount() {
      return binding.subscriptionCount();
    },
    threadCount() {
      return binding.threadCount();
    },
    reset() {
      return binding.syncReset();
    },
  };
}

/**
 * The adapter the app uses: the checked native binding when it loads, the in-memory store otherwise. Never throws.
 *
 * @param file - The `.node` file to load (undefined when the addon is not shipped).
 * @param load - How to load it (see {@link loadSyncBinding}).
 * @returns The adapter, mode `"napi"` or `"memory"`.
 */
export function loadSync(file: string | undefined, load: (f: string) => unknown): SyncAdapter {
  const binding = loadSyncBinding(file, load);
  return binding ? syncAdapter(binding) : createMemorySync();
}

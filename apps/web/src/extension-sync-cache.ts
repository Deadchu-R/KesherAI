import { parseExtensionSnapshot, type ExtensionSyncSnapshot } from "@kesher/shared";
import type { SavedPrompt } from "./SlashMenu";

/**
 * The phone's copy of the PC's extensions and slash commands (task r-20261130-97; shared extension-sync.ts): read
 * from `/api/extensions/sync` once per visit and kept in this device's storage, so the `/` menu has the commands at
 * once, also while the link to the PC is slow or down. The PC already left out every machine-specific part; the copy
 * is checked again when it is read back.
 */

/** The storage key. */
export const EXT_SYNC_KEY = "kesherai-ext-sync";

/** The part of `localStorage` used (tests give their own). */
export type SyncStorage = Pick<Storage, "getItem" | "setItem">;

const defaultStorage = (): SyncStorage | undefined => (typeof localStorage === "undefined" ? undefined : localStorage);

/**
 * The kept snapshot, checked; undefined when there is none or it does not fit.
 *
 * @param storage - Where it is kept (this device's localStorage by default).
 */
export function loadExtensionSnapshot(storage: SyncStorage | undefined = defaultStorage()): ExtensionSyncSnapshot | undefined {
  try {
    const text = storage?.getItem(EXT_SYNC_KEY);
    return text ? parseExtensionSnapshot(JSON.parse(text)) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Keeps a snapshot (only a valid one, and never an older one over a newer one).
 *
 * @param snap - What the PC sent.
 * @param storage - Where it is kept.
 * @returns Whether it was kept.
 */
export function saveExtensionSnapshot(snap: unknown, storage: SyncStorage | undefined = defaultStorage()): boolean {
  const ok = parseExtensionSnapshot(snap);
  if (!ok || !storage) return false;
  const have = loadExtensionSnapshot(storage);
  if (have && have.at > ok.at) return false;
  try {
    storage.setItem(EXT_SYNC_KEY, JSON.stringify(ok));
    return true;
  } catch {
    return false; // storage full: the live list still works
  }
}

/**
 * The kept slash commands in the `/` menu's shape (plugin commands read-only, like the live list).
 *
 * @param snap - The kept snapshot.
 */
export function promptsFromSnapshot(snap: ExtensionSyncSnapshot | undefined): SavedPrompt[] {
  return (snap?.commands ?? []).map((c) => ({ id: `${c.from}:${c.command}`, command: c.command, title: c.title, text: c.text, ...(c.plugin ? { plugin: c.plugin } : {}), ...(c.hint ? { hint: c.hint } : {}) }));
}

let synced: Promise<ExtensionSyncSnapshot | undefined> | undefined;

/**
 * Reads the PC's snapshot and keeps it, once per visit (later calls get the same answer).
 *
 * @param fetchSnap - Reads `/api/extensions/sync` (the page's `api`).
 * @param storage - Where it is kept.
 * @param again - Read again even when this visit already did.
 */
export function syncExtensions(fetchSnap: () => Promise<unknown>, storage: SyncStorage | undefined = defaultStorage(), again = false): Promise<ExtensionSyncSnapshot | undefined> {
  if (synced && !again) return synced;
  synced = fetchSnap().then(
    (raw) => (saveExtensionSnapshot(raw, storage), loadExtensionSnapshot(storage)),
    () => loadExtensionSnapshot(storage),
  );
  return synced;
}

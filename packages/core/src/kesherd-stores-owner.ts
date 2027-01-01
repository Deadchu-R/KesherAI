import type { KesherConfig } from "./config.js";
import { askKesherdRoute } from "./kesherd-port.js";
import { kesherdTarget, type KesherdLink } from "./kesherd-probe.js";
import { ASK_TRIES, ASK_WAIT_MS } from "./kesherd-work.js";

/** One store in kesherd's ownership report. */
export interface StoreOwner {
  id: string;
  owner: "app" | "kesherd";
  ready: boolean;
  held: boolean;
}

/** Settings and connection used by the store ownership client. */
export interface StoreOwnersOptions {
  config: { kesherd?: Pick<KesherConfig["kesherd"], "enabled" | "owners" | "url"> };
  dataDir: string;
  link?: () => KesherdLink | undefined;
  fetch?: typeof fetch;
  askWaitMs?: number;
}

function isStoreOwner(value: unknown): value is StoreOwner {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<StoreOwner>;
  return typeof row.id === "string" && (row.owner === "app" || row.owner === "kesherd")
    && typeof row.ready === "boolean" && typeof row.held === "boolean";
}

/**
 * Creates a client for the store ownership report and handoff.
 * @param o - The app's current settings, data folder and connection to kesherd.
 * @returns Operations the caller can use to confirm who holds a store.
 */
export function storeOwners(o: StoreOwnersOptions) {
  const chosen = (id: string) => o.config.kesherd?.enabled === true && o.config.kesherd.owners?.[id] === "kesherd";

  const request = async (take = false): Promise<StoreOwner[] | undefined> => {
    try {
      const link = o.link?.();
      const text = await askKesherdRoute("/store/owners", o.dataDir, {
        enabled: true,
        target: kesherdTarget(o.config.kesherd, process.env),
        ...(link ? { link } : {}),
        ...(o.fetch ? { fetch: o.fetch } : {}),
      }, {}, take ? { method: "POST", body: undefined } : undefined);
      if (text === undefined) return undefined;
      const stores: unknown = JSON.parse(text)?.stores;
      return Array.isArray(stores) && stores.every(isStoreOwner) ? stores : undefined;
    } catch {
      return undefined;
    }
  };

  const ask = async (): Promise<StoreOwner[] | undefined> => {
    for (let left = ASK_TRIES; ; left--) {
      const stores = await request();
      if (stores?.length || left <= 1) return stores;
      const waitMs = o.askWaitMs ?? ASK_WAIT_MS;
      if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs).unref());
    }
  };

  const acquire = async (id: string): Promise<boolean> => {
    const offered = (await ask())?.some((row) => row.id === id && row.owner === "kesherd" && row.ready);
    if (!offered || !chosen(id)) return false;
    const stores = await request(true);
    return chosen(id) && (stores?.some((row) => row.id === id && row.owner === "kesherd" && row.ready && row.held) ?? false);
  };

  return {
    /** Reports configured owners and locks. Reading the report releases locks whose settings were turned off. */
    ask,
    /**
     * Asks kesherd to lock the stores assigned to it and confirms the requested store is ready and held.
     * @param id - The store to confirm. A false result leaves its work with the app.
     */
    take: (id: string) => chosen(id) ? acquire(id) : Promise.resolve(false),
    /**
     * Rechecks and reacquires an assigned store's lock if needed. Kesherd's store locks have no lease expiry.
     * @param id - The store to confirm is still held.
     */
    renew: (id: string) => chosen(id) ? acquire(id) : Promise.resolve(false),
    /**
     * Confirms the store was given back after its settings were changed on disk.
     * @param id - The store now assigned to the app.
     */
    async giveBack(id: string): Promise<boolean> {
      const stores = await ask();
      return stores?.some((row) => row.id === id && row.owner === "app" && !row.held) ?? false;
    },
  };
}

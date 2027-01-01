/**
 * The app's side of kesherd's `connectors.owner` lock (CX-39, docs/RUST_SPLIT.md "Release in stages"; kesherd's side:
 * `port/connectors_owner.rs`). Nothing imports this yet. The app keeps the group's work unless kesherd confirms it
 * holds the lock and does all of the group's work: no answer, a refusal or an unreadable answer leaves the work here.
 * Today kesherd names work it does not do, so the app never asks it to take the group.
 *
 * The group's safe reads do not depend on this: their routes ask kesherd themselves while `kesherd.enabled` is on.
 * `POST /api/skills` lists skills in kesherd and creates one in the app, so it is never forwarded as it stands.
 */
import type { KesherConfig } from "./config.js";
import { askKesherdRoute } from "./kesherd-port.js";
import { kesherdTarget, type KesherdLink } from "./kesherd-probe.js";
import { ASK_TRIES, ASK_WAIT_MS } from "./kesherd-work.js";

/** kesherd's answer: who holds the group, and the group's work it does not do. */
export interface ConnectorsOwner {
  owner: "app" | "kesherd";
  closed: string[];
}

/** Settings and connection used by the connectors ownership client. */
export interface ConnectorsOwnerOptions {
  config: { kesherd?: Pick<KesherConfig["kesherd"], "enabled" | "owners" | "url"> };
  dataDir: string;
  link?: () => KesherdLink | undefined;
  fetch?: typeof fetch;
  askWaitMs?: number;
}

function isConnectorsOwner(value: unknown): value is ConnectorsOwner {
  if (!value || typeof value !== "object") return false;
  const a = value as Partial<ConnectorsOwner>;
  return (a.owner === "app" || a.owner === "kesherd") && Array.isArray(a.closed) && a.closed.every((p) => typeof p === "string");
}

/**
 * Creates a client for the connectors lock.
 *
 * @param o - The app's current settings, data folder and connection to kesherd.
 * @returns Operations the caller can use to confirm who holds the group.
 */
export function connectorsOwner(o: ConnectorsOwnerOptions) {
  const chosen = () => o.config.kesherd?.enabled === true && o.config.kesherd.owners?.connectors === "kesherd";

  const request = async (set?: ConnectorsOwner["owner"]): Promise<ConnectorsOwner | undefined> => {
    try {
      const link = o.link?.();
      const text = await askKesherdRoute("/api/connectors/owner", o.dataDir, {
        enabled: true,
        target: kesherdTarget(o.config.kesherd, process.env),
        ...(link ? { link } : {}),
        ...(o.fetch ? { fetch: o.fetch } : {}),
      }, {}, set ? { method: "POST", body: { owner: set } } : undefined);
      if (text === undefined) return undefined;
      const answer: unknown = JSON.parse(text);
      return isConnectorsOwner(answer) ? answer : undefined;
    } catch {
      return undefined;
    }
  };

  const ask = async (): Promise<ConnectorsOwner | undefined> => {
    for (let left = ASK_TRIES; ; left--) {
      const answer = await request();
      if (answer || left <= 1) return answer;
      const waitMs = o.askWaitMs ?? ASK_WAIT_MS;
      if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs).unref());
    }
  };

  const take = async (): Promise<boolean> => {
    if (!chosen()) return false;
    const offer = await ask();
    // While kesherd does not do some of the group's work, the group stays with the app.
    if (!offer || offer.closed.length || !chosen()) return false;
    const answer = await request("kesherd");
    return chosen() && answer?.owner === "kesherd" && !answer.closed.length;
  };

  return {
    /** Who holds the group, as far as kesherd knows; undefined without a readable answer. */
    ask,
    /** Asks kesherd to take the lock. A false result leaves the work with the app. */
    take,
    /** Confirms the lock is still held, taking it again after kesherd restarted. The lock has no lease to run out. */
    renew: take,
    /**
     * Asks kesherd to free the lock.
     *
     * @returns Whether kesherd confirmed it.
     */
    async giveBack(): Promise<boolean> {
      return (await request("app"))?.owner === "app";
    },
  };
}

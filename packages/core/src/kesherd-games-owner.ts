/**
 * The app's side of kesherd's `games.owner` lock (GE-13, docs/RUST_SPLIT.md "Release in stages"; kesherd's side:
 * `port/games_owner.rs`). Nothing imports this yet. The app keeps the group's work unless kesherd confirms it holds the
 * lock and serves every path of the group: no answer, a refusal or an unreadable answer leaves the work here.
 */
import type { KesherConfig } from "./config.js";
import { askKesherdRoute } from "./kesherd-port.js";
import { kesherdTarget, type KesherdLink } from "./kesherd-probe.js";
import { ASK_TRIES, ASK_WAIT_MS } from "./kesherd-work.js";

/** kesherd's answer: who holds the group, and the group's paths it does not serve. */
export interface GamesOwner {
  owner: "app" | "kesherd";
  closed: string[];
}

/** Settings and connection used by the games ownership client. */
export interface GamesOwnerOptions {
  config: { kesherd?: Pick<KesherConfig["kesherd"], "enabled" | "owners" | "url"> };
  dataDir: string;
  link?: () => KesherdLink | undefined;
  fetch?: typeof fetch;
  askWaitMs?: number;
}

function isGamesOwner(value: unknown): value is GamesOwner {
  if (!value || typeof value !== "object") return false;
  const a = value as Partial<GamesOwner>;
  return (a.owner === "app" || a.owner === "kesherd") && Array.isArray(a.closed) && a.closed.every((p) => typeof p === "string");
}

/**
 * Creates a client for the games lock.
 *
 * @param o - The app's current settings, data folder and connection to kesherd.
 * @returns Operations the caller can use to confirm who holds the group.
 */
export function gamesOwner(o: GamesOwnerOptions) {
  const chosen = () => o.config.kesherd?.enabled === true && o.config.kesherd.owners?.games === "kesherd";

  const request = async (set?: GamesOwner["owner"]): Promise<GamesOwner | undefined> => {
    try {
      const link = o.link?.();
      const text = await askKesherdRoute("/api/games/owner", o.dataDir, {
        enabled: true,
        target: kesherdTarget(o.config.kesherd, process.env),
        ...(link ? { link } : {}),
        ...(o.fetch ? { fetch: o.fetch } : {}),
      }, {}, set ? { method: "POST", body: { owner: set } } : undefined);
      if (text === undefined) return undefined;
      const answer: unknown = JSON.parse(text);
      return isGamesOwner(answer) ? answer : undefined;
    } catch {
      return undefined;
    }
  };

  const ask = async (): Promise<GamesOwner | undefined> => {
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
    // While a path of the group is closed in kesherd, the group stays with the app.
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

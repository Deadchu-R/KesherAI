/**
 * The app's side of connector sign-ins held by kesherd (CX3.2, SIGN-04; kesherd's side is `kc/oauth/link.rs`): the app
 * unseals its copy and hands it over, takes back what kesherd renewed and seals it, and says Stop. The sealed
 * `mcp-auth.json` stays the app's and keeps its format, so an older release still reads it.
 *
 * {@link kesherdSignIns} is what the app runs: only one side spends a rotating token, so while kesherd may hold a
 * sign-in the app does not renew it. It does something only with the connectors switch on and kesherd holding the
 * group's lock, which it does not offer yet.
 *
 * Nothing here logs.
 */
import { isHomeHttps } from "./auth-address.js";
import type { KesherConfig } from "./config.js";
import { connectorsOwner } from "./kesherd-connectors.js";
import { askKesherdRoute } from "./kesherd-port.js";
import { kesherdTarget, type KesherdLink } from "./kesherd-probe.js";
import { diskIsNewer, type SignInKeeper } from "./mcp-token-store.js";
import type { SavedAuth } from "./mcp.js";

/** Sends one command to kesherd and gives its answer. */
export type SignInLink = (command: Record<string, unknown>) => Promise<unknown>;

/** The app's sign-ins (mcp.ts keeps them). */
export interface SignInStore {
  /** Every sign-in, unsealed. */
  all(): Record<string, SavedAuth>;
  /** Changes one (`undefined`: forgets it) and seals the file; resolves once it is on disk. */
  put(id: string, signIn: SavedAuth | undefined): Promise<void>;
}

interface Change {
  id: string;
  version: number;
  at: number | null;
  signIn: SavedAuth | null;
  /** The refresh tokens the change used up. */
  spent?: string[];
}

/**
 * Hands over every sign-in the app has.
 *
 * @param link - To kesherd.
 * @param store - The app's sign-ins.
 */
export async function handOverSignIns(link: SignInLink, store: SignInStore): Promise<void> {
  await link({ op: "hand", signIns: store.all() });
}

/**
 * Takes back what kesherd renewed or lost, and seals it. A change of a sign-in the app no longer has (signed out, or
 * signed in again) is dropped. kesherd is told only after the file is written, so a failed write is asked again.
 *
 * @param link - To kesherd.
 * @param store - The app's sign-ins.
 * @returns How many sign-ins changed.
 */
export async function takeBackSignIns(link: SignInLink, store: SignInStore): Promise<number> {
  const answer = (await link({ op: "changes" })) as { changes?: Change[] } | undefined;
  let changed = 0;
  for (const c of answer?.changes ?? []) {
    const mine = store.all()[c.id];
    const sameSignIn = !!mine && (mine.at ?? null) === c.at;
    // The app still holds a token kesherd used up: kesherd's is the newer one, whatever the expiry times say.
    const used = !!mine?.refreshToken && c.spent?.includes(mine.refreshToken) === true;
    if (sameSignIn && (used || !(c.signIn && diskIsNewer(c.signIn, mine)))) {
      await store.put(c.id, c.signIn ?? undefined);
      changed++;
    }
    await link({ op: "sealed", id: c.id, version: c.version });
  }
  return changed;
}

/**
 * The app signed out of a server, or removed it: kesherd forgets it too.
 *
 * @param link - To kesherd.
 * @param id - The server.
 */
export async function signedOut(link: SignInLink, id: string): Promise<void> {
  await link({ op: "signOut", id });
}

/**
 * Stop: every sign-in leaves kesherd's memory. What it renewed is taken back first, so no one has to sign in again;
 * a failure there never keeps Stop from happening.
 *
 * @param link - To kesherd.
 * @param store - The app's sign-ins.
 */
export async function stopSignIns(link: SignInLink, store: SignInStore): Promise<void> {
  await takeBackSignIns(link, store).catch(() => undefined);
  await link({ op: "stop" });
}

/** What {@link kesherdSignIns} needs. */
export interface KesherdSignInsOptions {
  /** The connectors group's switch, as the settings are now. */
  chosen: () => boolean;
  /**
   * Who may hold the sign-ins while the switch is on: `kesherd` once it holds the group's lock, `app` when it does not
   * take the group, `unknown` without an answer.
   */
  own: () => Promise<"kesherd" | "app" | "unknown">;
  link: SignInLink;
  /** Gives the group's lock back. */
  giveBack: () => Promise<unknown>;
  store: SignInStore & { settled(): Promise<void> };
  /** A sign-in the app renews itself and never hands over: kesherd could not reach its sign-in service. */
  keeps?: (signIn: SavedAuth) => Promise<boolean>;
}

/**
 * kesherd's outbound client opens public addresses only (and plain http on this computer), so a sign-in service on
 * `https` at home, or under a name it cannot read, stays with the app. Else such a connector would stop renewing.
 */
async function beyondKesherd(signIn: SavedAuth): Promise<boolean> {
  return /[^\x21-\x7e]/.test(signIn.tokenEndpoint) || (await isHomeHttps(signIn.tokenEndpoint));
}

/** kesherd's route for {@link SignInLink}; it takes the app alone. */
const ROUTE = "/api/connectors/sign-ins";
/** A renewal waits for the sign-in service (kesherd allows it 15 s). */
const LINK_WAIT_MS = 20_000;

/** What the app has, to build {@link kesherdSignIns} from. */
export interface AppSignInsOptions {
  /** The settings, read at every use. */
  config: { kesherd: Pick<KesherConfig["kesherd"], "enabled" | "owners" | "url"> };
  dataDir: string;
  link?: () => KesherdLink | undefined;
  store: KesherdSignInsOptions["store"];
  fetch?: typeof fetch;
}

/**
 * {@link kesherdSignIns} with the app's settings, kesherd's route and the connectors lock.
 *
 * @param o - The settings, data folder, link and sign-ins.
 * @returns The keeper for mcp.ts.
 */
export function appSignIns(o: AppSignInsOptions): KesherdSignIns {
  const lock = connectorsOwner({ config: o.config, dataDir: o.dataDir, ...(o.link ? { link: o.link } : {}), ...(o.fetch ? { fetch: o.fetch } : {}) });
  return kesherdSignIns({
    chosen: () => o.config.kesherd.enabled === true && o.config.kesherd.owners?.connectors === "kesherd",
    own: async () => {
      const offer = await lock.ask();
      if (!offer) return "unknown";
      if (offer.closed.length) return "app";
      return (await lock.take()) ? "kesherd" : "unknown";
    },
    link: async (command) => {
      const app = o.link?.();
      const where = { enabled: true, target: kesherdTarget(o.config.kesherd, process.env), ...(app ? { link: app } : {}), ...(o.fetch ? { fetch: o.fetch } : {}), timeoutMs: LINK_WAIT_MS };
      const text = await askKesherdRoute(ROUTE, o.dataDir, where, {}, { method: "POST", body: command });
      // The command holds tokens: the error says nothing of it.
      if (text === undefined) throw new Error("kesherd did not take the sign-in command.");
      return JSON.parse(text) as unknown;
    },
    giveBack: () => lock.giveBack(),
    store: o.store,
    keeps: beyondKesherd,
  });
}

/** {@link SignInKeeper} over kesherd, with the ways back. */
export interface KesherdSignIns extends SignInKeeper {
  /**
   * Stop, or the switch going off: takes back what kesherd renewed, then empties its memory. Turn the switch off first,
   * so that nothing is handed over again until the owner turns it on.
   *
   * @param always - The owner asked: say Stop even when this run of the app handed nothing over, since a kesherd that
   *   stayed on may hold what an earlier run did.
   * @returns False when kesherd did not confirm that it holds nothing; the app then keeps from renewing what it may hold.
   */
  release(always?: boolean): Promise<boolean>;
  /** kesherd's process was ended: it holds nothing. */
  gone(): void;
}

/**
 * Connector sign-ins with kesherd while the switch is on; with it off, nothing is sent and the app works as always.
 * One thing is done at a time, so a sign-out is never followed by an older hand-over.
 *
 * @param o - The switch, the link and the app's sign-ins.
 * @returns What mcp.ts and the ways back call.
 */
export function kesherdSignIns(o: KesherdSignInsOptions): KesherdSignIns {
  /** Something was sent to kesherd that it may still hold. */
  let handed = false;
  let chain: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const run = chain.then(work);
    chain = run.catch(() => undefined);
    return run;
  };

  const sync = async () => {
    // A rotation kesherd made is sealed before the app's copy is handed over again.
    await takeBackSignIns(o.link, o.store);
    await o.store.settled();
    const all = Object.entries(o.store.all());
    const kept = await Promise.all(all.map(async ([, signIn]) => (await o.keeps?.(signIn)) === true));
    const theirs = Object.fromEntries(all.filter((_, i) => !kept[i]));
    handed = true;
    await handOverSignIns(o.link, { ...o.store, all: () => theirs });
  };

  const empty = async (always = false): Promise<boolean> => {
    if (!always && !handed && !o.chosen()) return true;
    try {
      await stopSignIns(o.link, o.store);
    } catch {
      return !handed;
    }
    handed = false;
    await o.giveBack();
    return true;
  };

  return {
    renew: (id, stale) =>
      inTurn(async () => {
        try {
          if (!o.chosen()) return handed && !(await empty()) ? false : "app";
          const mine = o.store.all()[id];
          if (mine && (await o.keeps?.(mine))) {
            // Never handed over, so the app is the only side that renews it; one handed over earlier comes back first.
            if (handed) await takeBackSignIns(o.link, o.store).catch(() => undefined);
            return "app";
          }
          const owner = await o.own();
          if (owner === "app") return handed && !(await empty()) ? false : "app";
          // No answer: kesherd may hold it, so the app does not spend the token.
          if (owner !== "kesherd") return false;
          await sync();
          const answer = (await o.link({ op: "renew", id, stale }).catch(() => undefined)) as { renewed?: boolean; held?: boolean } | undefined;
          // Also after no answer: kesherd gives its changes once a running renewal ends, so a rotated token is not left there.
          await takeBackSignIns(o.link, o.store);
          if (!answer) return o.store.all()[id]?.accessToken !== stale && !!o.store.all()[id];
          // kesherd holds nothing for this server (it could not read the sign-in): only the app can renew it.
          if (answer.held === false && o.store.all()[id]) return "app";
          return answer.renewed === true;
        } catch {
          return false;
        }
      }),
    drop: (id, forget) =>
      inTurn(async () => {
        if (handed || o.chosen()) {
          await takeBackSignIns(o.link, o.store).catch(() => undefined);
          // The sign-out happens whatever kesherd answers; the next hand-over drops what the app no longer has.
          await signedOut(o.link, id).catch(() => undefined);
        }
        return forget();
      }),
    changed: () =>
      inTurn(async () => {
        if (o.chosen() && (await o.own()) === "kesherd") await sync();
      }).catch(() => undefined),
    release: (always) => inTurn(() => empty(always)),
    gone: () => {
      handed = false;
    },
  };
}

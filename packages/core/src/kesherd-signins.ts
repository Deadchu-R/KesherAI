/**
 * The app's side of connector sign-ins held by kesherd (CX3.2, SIGN-04; kesherd's side is `kc/oauth/link.rs`): the app
 * unseals its copy and hands it over, takes back what kesherd renewed and seals it, and says Stop. The sealed
 * `mcp-auth.json` stays the app's and keeps its format, so an older release still reads it.
 *
 * Nothing imports this yet: there is no route to kesherd for it, and the app renews its own sign-ins. Before it is
 * wired, the app's own refresh must be off for the servers kesherd holds: a rotating token is spent once.
 *
 * Nothing here logs.
 */
import { diskIsNewer } from "./mcp-token-store.js";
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
    if (sameSignIn && !(c.signIn && diskIsNewer(c.signIn, mine))) {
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

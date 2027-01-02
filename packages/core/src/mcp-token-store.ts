/**
 * Keeping online MCP servers' OAuth sign-ins safe on disk and refreshing them without rotation races (r-20261205-63).
 *
 * Storage: mcp.ts keeps the sign-ins in `mcp-auth.json`, sealed with the system's protection (config.ts `sealText`:
 * Electron's safeStorage, i.e. DPAPI on Windows and the Keychain on macOS, when the desktop app gave its box). This
 * file adds what the store lacked: every write goes to a new file renamed over the old, one write at a time, so a
 * crash or two saves at once never leave half a file (which would lose a rotated refresh token and force a new
 * sign-in).
 *
 * Refresh: OAuth 2.1 servers rotate refresh tokens: each refresh token works once. Two refreshes with the same token
 * mean the second is refused (and some servers then revoke the whole sign-in as a replay). `TokenRefreshGate` makes
 * concurrent callers for one server share a single refresh, and a caller whose 401 came with an access token that
 * was already replaced does not refresh again. The renew function saves the rotated token before it resolves, so no
 * one starts another refresh with the spent one.
 *
 * Nothing here logs; tokens never appear in errors.
 */
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { SingleFlight } from "./single-flight.js";
import { writeFileSafe } from "./replace-file.js";

/** Shares one refresh per server among concurrent callers. */
export class TokenRefreshGate {
  private readonly flight = new SingleFlight();

  /**
   * Refreshes a server's sign-in once for everyone asking at the same time.
   *
   * @param id - The server.
   * @param o.current - The access token saved now.
   * @param o.stale - The access token the caller used when the server said 401; when the saved token is already
   *   another one, someone renewed it meanwhile and the caller just tries again (no refresh, no spent rotation).
   * @param o.renew - Does the refresh and saves its result (the rotated refresh token) before it resolves.
   * @returns Whether the caller now has a fresh token.
   */
  refresh(id: string, o: { current: () => string | undefined; stale?: string; renew: () => Promise<boolean> }): Promise<boolean> {
    const now = o.current();
    if (o.stale !== undefined && now !== undefined && now !== o.stale) return Promise.resolve(true);
    return this.flight.run(id, o.renew);
  }

  /** How many refreshes run now (tests). */
  get running(): number {
    return this.flight.size;
  }
}

/**
 * Who renews and holds the sign-ins besides the app (kesherd-signins.ts). Without one the app does both, as always.
 */
export interface SignInKeeper {
  /**
   * @param stale - The access token saved now; one already replaced is not renewed again.
   * @returns `"app"` when the app must renew itself, else whether a fresh token is now saved.
   */
  renew(id: string, stale: string): Promise<boolean | "app">;
  /**
   * Runs a sign-out or a removal: the other side's newest token is taken back first, and it forgets the server.
   *
   * @param forget - The app's own removal.
   */
  drop<T>(id: string, forget: () => Promise<T>): Promise<T>;
  /** The app made or replaced a sign-in. Never fails. */
  changed(): Promise<void>;
}

/** What decides which of two copies of a sign-in is newer. */
export interface SignInStamp {
  refreshToken?: string;
  expiresAt?: number;
}

/**
 * Whether the copy on disk is a newer sign-in than the one in memory: another KesherAI process (the desktop app and
 * the server it hosts, or a second window) already refreshed and saved a rotated token. Then this process takes the
 * saved copy instead of spending its old refresh token.
 *
 * @param mem - The sign-in in memory.
 * @param disk - The same server's sign-in as saved now.
 * @returns `true` when the saved copy has a different refresh token and lasts longer.
 */
export function diskIsNewer(mem: SignInStamp, disk: SignInStamp | undefined): boolean {
  if (!disk?.refreshToken || disk.refreshToken === mem.refreshToken) return false;
  return (disk.expiresAt ?? 0) > (mem.expiresAt ?? 0);
}

/**
 * A writer for one file that writes one text at a time, each with the safe save (writeFileSafe), so a crash or two
 * saves at once never leave half a file.
 *
 * @param file - The file.
 * @param mode - Its permissions (0o600: only this user).
 * @returns `write(text)`, which resolves once that text is the file's content.
 */
export function atomicWriter(file: string, mode = 0o600): (text: string) => Promise<void> {
  let chain: Promise<unknown> = Promise.resolve();
  return (text: string) => {
    const run = chain.then(async () => {
      await mkdir(dirname(file), { recursive: true });
      await writeFileSafe(file, text, { mode });
    });
    // The next write waits for this one, whether it worked or not.
    chain = run.catch(() => undefined);
    return run;
  };
}

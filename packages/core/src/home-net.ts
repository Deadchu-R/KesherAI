/**
 * Home-network addresses in the knowledge library's web addresses and in page routines (owner, 28.12): blocked until
 * the owner allows that one address (scheme, host, port). Every redirect hop is checked, a name is judged by what it
 * resolves to, and the connection goes only to the address that was checked. A public page can never redirect into the
 * home network, allowed address or not. Kept in `home-net.json`; only routes/home-net.ts changes what is allowed.
 */
import { readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { dirname } from "node:path";
import { MAX_REDIRECTS, pinnedFetch, privateAddress, privateHostName, type Lookup } from "@kesher/agent";
import { fromEn } from "./ui-lang.js";

/** Sends one request, without following a redirect, only to addresses `refused` lets through. */
export type HomeSend = (url: URL, init: RequestInit, resolve: Lookup, refused: (ip: string) => boolean) => Promise<Response>;

/** What the pages show: an address that waits for the owner, and the saved address that leads to it. */
export interface Waiting {
  origin: string;
  url: string;
}

const dnsLookup: Lookup = async (host) => (await lookup(host, { all: true })).map((a) => a.address);
const send: HomeSend = (url, init, resolve, refused) => pinnedFetch(url, init, { resolve, refused, message: blockedMessage(url.origin) });
const thisComputer = (ip: string) => /^(127\.|0\.)|^::1?$|^::ffff:(127\.|7f)/i.test(ip);

function blockedMessage(origin: string): string {
  return fromEn(`הכתובת ${origin} נמצאת ברשת הביתית או במחשב הזה, ולכן נחסמה. אפשר לאשר אותה בדף "ידע" או ב"שגרות".`, `${origin} is on the home network or on this computer, so it was blocked. You can allow it on the Knowledge page or under Routines.`);
}

/** The allowed home-network addresses and the guarded fetch that respects them. */
export class HomeNet {
  private approved = new Set<string>();
  /** Addresses found to be home ones only when looked up or redirected to: address → the saved address. */
  private blocked = new Map<string, string>();

  /**
   * @param file - Where the choices are kept (none: nothing is kept).
   * @param options - `ownPort`: KesherAI's own port on this computer, never opened. `resolve` and `send` for tests.
   */
  constructor(
    private readonly file?: string,
    private readonly options: { ownPort?: number; resolve?: Lookup; send?: HomeSend } = {},
  ) {
    if (!file) return;
    try {
      const saved = JSON.parse(readFileSync(file, "utf8")) as { approved?: string[]; blocked?: Record<string, string> };
      this.approved = new Set(saved.approved ?? []);
      this.blocked = new Map(Object.entries(saved.blocked ?? {}));
    } catch {
      /* none yet */
    }
  }

  private async persist(): Promise<void> {
    if (!this.file) return;
    await mkdir(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify({ approved: [...this.approved], blocked: Object.fromEntries(this.blocked) }, null, 2));
    await rename(tmp, this.file);
  }

  /** The allowed addresses. */
  list(): string[] {
    return [...this.approved].sort();
  }

  /**
   * The addresses that wait for the owner.
   *
   * @param saved - Every web address saved in the library and in page routines.
   */
  waiting(saved: string[]): Waiting[] {
    const found = new Map<string, string>();
    for (const url of saved) {
      if (!URL.canParse(url)) continue;
      const at = new URL(url);
      if (privateHostName(at)) found.set(at.origin, url);
    }
    for (const [origin, from] of this.blocked) if (saved.includes(from)) found.set(origin, from);
    return [...found].filter(([origin]) => !this.approved.has(origin)).map(([origin, url]) => ({ origin, url }));
  }

  /** Allows one address (the owner's choice; the caller checks that it waits). */
  async approve(origin: string): Promise<void> {
    this.approved.add(origin);
    this.blocked.delete(origin);
    await this.persist();
  }

  /** Takes an allowed address back. */
  async remove(origin: string): Promise<void> {
    this.approved.delete(origin);
    await this.persist();
  }

  /**
   * `fetch` for a saved web address: follows redirects by hand and checks each one.
   *
   * @param url - The saved address.
   * @param init - The fetch options (its `redirect` is not used).
   * @returns The final response.
   */
  async fetch(url: string, init: RequestInit = {}): Promise<Response> {
    const resolve = this.options.resolve ?? dnsLookup;
    let at = new URL(url);
    // A home address is reached only as the saved address itself, or from another allowed home address.
    let fromHome = true;
    for (let hop = 0; ; hop++) {
      if (at.protocol !== "https:" && at.protocol !== "http:") throw new Error("Only http and https links can be opened.");
      const host = at.hostname.replace(/^\[|\]$/g, "");
      // Looked up once: the check's answer is the one the connection uses.
      let answer: Promise<string[]> | undefined;
      const once: Lookup = () => (answer ??= resolve(host));
      const ips = isIP(host) ? [host] : await once(host).catch(() => [] as string[]);
      const home = privateHostName(at) || ips.some(privateAddress);
      if (home && !(fromHome && this.approved.has(at.origin))) {
        if (fromHome && !this.approved.has(at.origin)) {
          if (this.blocked.get(at.origin) !== url) {
            this.blocked.set(at.origin, url);
            await this.persist().catch(() => undefined);
          }
          throw new Error(blockedMessage(at.origin));
        }
        throw new Error(fromEn(`העמוד מפנה לכתובת ברשת הביתית (${at.origin}), ולכן נחסם. כדי להשתמש בה, שמרו את הכתובת הזו עצמה.`, `The page redirects to a home-network address (${at.origin}), so it was blocked. To use it, save that address itself.`));
      }
      const own = Number(at.port || (at.protocol === "https:" ? 443 : 80)) === this.options.ownPort;
      const refused = home ? (ip: string) => own && thisComputer(ip) : privateAddress;
      if (home && isIP(host) && refused(host)) throw new Error(blockedMessage(at.origin));
      const res = await (this.options.send ?? send)(at, init, once, refused);
      const to = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (!to) return res;
      await res.body?.cancel().catch(() => undefined);
      if (hop >= MAX_REDIRECTS) throw new Error("The page redirected too many times.");
      at = new URL(to, at);
      fromHome = home;
    }
  }
}

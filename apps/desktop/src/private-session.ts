/**
 * Private ("incognito") tabs of KesherAI's browser pane: the pure parts, kept apart from Electron so they are tested.
 *
 * - Each private window (one "open privately" request, e.g. one fare from the flights surface) gets its own fresh,
 *   NON-persistent partition (`kesher-private-<random>`, no `persist:` prefix): cookies, cache and storage live only in
 *   memory and are never shared with the normal pane ("persist:kesher-browser") or with another private window.
 * - Links the page opens in a new tab stay in the same partition; when its last tab closes, the partition's data is
 *   cleared and dropped (`PrivateSessions.release` says when).
 * - Third-party cookies are dropped in it: a request to a site other than the tab's own carries no cookies and keeps none.
 */
import { randomBytes } from "node:crypto";

const PREFIX = "kesher-private-";

/**
 * A fresh private partition name.
 *
 * @param random - 16 random hex characters (from `randomBytes` by default; given in tests).
 * @returns `kesher-private-<random>`: no `persist:` prefix, so Electron keeps it in memory only.
 */
export function privatePartition(random = randomBytes(8).toString("hex")): string {
  if (!/^[0-9a-f]{16}$/.test(random)) throw new Error("A private partition needs 16 hex characters.");
  return `${PREFIX}${random}`;
}

/** Whether a partition name is one of ours, private and in memory only (never a `persist:` one). */
export function isPrivatePartition(partition: string | undefined): partition is string {
  return !!partition && /^kesher-private-[0-9a-f]{16}$/.test(partition);
}

/**
 * Whether an address may be opened privately: http(s) web pages only, never file:, javascript:, data: or the like.
 *
 * @param url - The address asked for.
 * @returns The address, normalized, or undefined when it is not allowed.
 */
export function privateUrl(url: unknown): string | undefined {
  if (typeof url !== "string" || url.length > 4000) return undefined;
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return undefined;
  }
  if ((u.protocol !== "https:" && u.protocol !== "http:") || !u.hostname || u.username || u.password) return undefined;
  return u.href;
}

/**
 * A host's site (its registrable part, roughly): `www.aviasales.com` → `aviasales.com`, `a.b.co.il` → `b.co.il`.
 * A short second-to-last label (co, ac, com…) counts as part of the suffix, as in the pane's cookie reader.
 */
export function siteOf(host: string): string {
  const h = host.toLowerCase().replace(/\.$/, "");
  if (/^[\d.]+$/.test(h) || h.includes(":")) return h; // An IP address is its own site.
  const parts = h.split(".");
  if (parts.length <= 2) return h;
  return parts.slice(-(parts.at(-2)!.length <= 3 ? 3 : 2)).join(".");
}

/**
 * Whether a request is third-party: to another site than the page shown in its tab.
 *
 * @param requestUrl - Where the request goes.
 * @param topUrl - The tab's page (its top frame); empty or not a web page → not third-party (the first load).
 */
export function isThirdParty(requestUrl: string, topUrl: string | undefined): boolean {
  let req: URL;
  let top: URL;
  try {
    req = new URL(requestUrl);
    top = new URL(topUrl ?? "");
  } catch {
    return false;
  }
  if (!/^https?:$/.test(top.protocol)) return false;
  return siteOf(req.hostname) !== siteOf(top.hostname);
}

/** Counts the open tabs of each private partition, to know when one is no longer used. */
export class PrivateSessions {
  private tabs = new Map<string, number>();

  /** A tab opened in a partition. */
  add(partition: string): void {
    if (!isPrivatePartition(partition)) throw new Error(`Not a private partition: ${partition}`);
    this.tabs.set(partition, (this.tabs.get(partition) ?? 0) + 1);
  }

  /**
   * A tab of a partition closed.
   *
   * @returns True when it was the partition's last tab: clear its data and drop it now.
   */
  release(partition: string): boolean {
    const n = this.tabs.get(partition);
    if (n === undefined) return false;
    if (n > 1) {
      this.tabs.set(partition, n - 1);
      return false;
    }
    this.tabs.delete(partition);
    return true;
  }

  /** The partitions still in use. */
  open(): string[] {
    return [...this.tabs.keys()];
  }
}

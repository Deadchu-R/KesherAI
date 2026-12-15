/**
 * LAN / peer first (task r-20261203-16): the phone tries the PC's home-network address before anything that goes
 * through the internet, and falls back to the Cloudflare path (the "Access from anywhere" tunnel) only when no
 * direct address answered. Before this the phone tried "the last address that worked" first, so once it had used the
 * tunnel away from home it kept going through Cloudflare even on the same Wi-Fi as the PC.
 *
 * Order: home network (private IPv4, `.local`) → relay (any other address: the trycloudflare tunnel, a custom domain)
 * → Tailscale direct (tailnet HTTPS, 100.x). Inside a group the last address that worked stays first.
 *
 * Tailscale is an optional extra (task r-20261215-22): its addresses answer only while the phone's VPN is on, so
 * trying them before the relay (as before) made the phone wait on them away from home. It goes before the relay only
 * when the user chose it (`preferTailscale`). A home address
 * gets a short timeout (a PC on the same network answers in milliseconds; away from home the address simply does not
 * answer), so falling back costs about 1.5 s per stale LAN address, not 5 s.
 *
 * Shared by the Android app (apps/android/path-core.ts → `kesherPath`) and anything else that picks a PC address.
 */

/** Which way an address reaches the PC. */
export type LinkRoute = "lan" | "tailscale" | "relay";

/** Probe timeouts per route (ms): short on the home network, longer through the internet. */
export const LINK_TIMEOUT_MS: Record<LinkRoute, number> = { lan: 1500, tailscale: 5000, relay: 8000 };

/** The status line per route, Hebrew and English. */
export const LINK_ROUTE_LABELS: Record<LinkRoute, { he: string; en: string }> = {
  lan: { he: "ישיר ברשת הביתית", en: "Direct on the home network" },
  tailscale: { he: "ישיר דרך Tailscale", en: "Direct through Tailscale" },
  relay: { he: "דרך Cloudflare", en: "Through Cloudflare" },
};

const ORDER: Record<LinkRoute, number> = { lan: 0, relay: 1, tailscale: 2 };
/** The order when the user chose Tailscale before the relay. */
const ORDER_TAILSCALE_FIRST: Record<LinkRoute, number> = { lan: 0, tailscale: 1, relay: 2 };

/** How to order a PC's addresses. */
export interface LinkOrderOptions {
  /** The user chose Tailscale before the relay (the phone's VPN is on anyway); off by default. */
  preferTailscale?: boolean;
}

/**
 * Whether an IPv4 address is a private home-network one (10/8, 172.16/12, 192.168/16) or link-local (169.254/16).
 *
 * @param ip - A dotted IPv4 address.
 */
export function isPrivateIpv4(ip: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if ([a, b, Number(m[3]), Number(m[4])].some((n) => n > 255)) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

/**
 * Which route an address takes: `lan` for a private IPv4 or a `.local` name, `tailscale` for a ts.net name or a
 * 100.64.0.0/10 address, `relay` for anything else (the Cloudflare tunnel, a public name). An address that does not
 * parse is `relay` (tried last).
 *
 * @param link - A base address, e.g. `http://192.168.1.20:7420`.
 */
export function linkRoute(link: string): LinkRoute {
  let host: string;
  try {
    host = new URL(link).hostname.toLowerCase();
  } catch {
    return "relay";
  }
  if (/\.ts\.net$/.test(host) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(host)) return "tailscale";
  if (isPrivateIpv4(host) || host.endsWith(".local")) return "lan";
  return "relay";
}

/**
 * The order to try a PC's addresses: home network first, then the relay (no VPN needed), then Tailscale (Tailscale
 * before the relay with `preferTailscale`); inside each group the address that worked last comes first, the rest
 * keep their saved order. Duplicates are dropped.
 *
 * @param links - The saved addresses (in the order they were saved).
 * @param lastWorked - The address that answered last time, if known.
 * @param opts - Whether the user chose Tailscale first.
 * @returns The addresses to try, best first.
 */
export function orderLinks(links: readonly string[], lastWorked?: string, opts: LinkOrderOptions = {}): string[] {
  const unique = [...new Set(links)];
  const order = opts.preferTailscale ? ORDER_TAILSCALE_FIRST : ORDER;
  return unique
    .map((link, i) => ({ link, i, route: linkRoute(link), last: link === lastWorked ? 0 : 1 }))
    .sort((a, b) => order[a.route] - order[b.route] || a.last - b.last || a.i - b.i)
    .map((x) => x.link);
}

/** How one address answered a probe (`ok` false: it did not answer, or answered with an error). */
export interface LinkProbe {
  link: string;
  ok: boolean;
}

/**
 * The fallback decision: the first address (in {@link orderLinks} order) that answered, and which route that is.
 * `fellBack` is true when the chosen address is not on the home network although the PC has one there (the phone
 * is away, or the LAN address went stale), so the status line can say "Through Cloudflare".
 *
 * @param links - The PC's addresses.
 * @param probes - How each tried address answered (addresses not tried are simply absent).
 * @param lastWorked - The address that answered last time.
 * @param opts - Whether the user chose Tailscale first.
 * @returns The chosen address and route, or undefined when none answered.
 */
export function chooseLink(links: readonly string[], probes: readonly LinkProbe[], lastWorked?: string, opts: LinkOrderOptions = {}): { link: string; route: LinkRoute; fellBack: boolean } | undefined {
  const okSet = new Set(probes.filter((p) => p.ok).map((p) => p.link));
  const ordered = orderLinks(links, lastWorked, opts);
  const link = ordered.find((l) => okSet.has(l));
  if (!link) return undefined;
  const route = linkRoute(link);
  return { link, route, fellBack: route !== "lan" && ordered.some((l) => linkRoute(l) === "lan") };
}

/**
 * Tries the addresses in {@link orderLinks} order and stops at the first that answers, each with its route's
 * timeout ({@link LINK_TIMEOUT_MS}).
 *
 * @param links - The PC's addresses.
 * @param probe - Checks one address (e.g. `fetch(link + "/api/health")`); resolves true when it answered well.
 * @param lastWorked - The address that answered last time.
 * @param shouldStop - Returns true to stop early (the user pressed Cancel).
 * @param opts - Whether the user chose Tailscale first.
 * @returns The decision, or undefined when none answered.
 */
export async function connectLanFirst(
  links: readonly string[],
  probe: (link: string, timeoutMs: number) => Promise<boolean>,
  lastWorked?: string,
  shouldStop: () => boolean = () => false,
  opts: LinkOrderOptions = {},
): Promise<{ link: string; route: LinkRoute; fellBack: boolean } | undefined> {
  const probes: LinkProbe[] = [];
  for (const link of orderLinks(links, lastWorked, opts)) {
    if (shouldStop()) break;
    const ok = await probe(link, LINK_TIMEOUT_MS[linkRoute(link)]).catch(() => false);
    probes.push({ link, ok });
    if (ok) break;
  }
  return chooseLink(links, probes, lastWorked, opts);
}

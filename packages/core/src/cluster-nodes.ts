import { applyLinkReading, probeLink, probeTcp, type ClusterNode, type LinkReading, type PingFn } from "@kesher/shared";
import type { DeviceView } from "./devices.js";

/**
 * Connects the discovered computers ("My devices": Google Drive list plus the home-network beacon, devices.ts) to the
 * smart-split planner (`@kesher/shared` cluster-*): turns each device view into a planner node and measures the link
 * with a TCP reachability check followed by timed calls to the peer's `/api/health` address with its own token.
 */

/** Share of a peer's published memory counted as free: its profile has totals only, so this stays on the safe side. */
const PEER_FREE_SHARE = 0.85;
/** A reading stays valid this long, so the status card does not ping every computer on each refresh. */
export const LINK_TTL_MS = 60_000;

/** Minimal fetch shape, so tests pass a fake. */
export type FetchLike = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ ok: boolean }>;

type PeerPing = PingFn & { reachable?: () => Promise<boolean> };

/**
 * A ping to one peer: one GET of its health address, timed.
 *
 * @param url - The peer's base address (as discovery found it).
 * @param token - The peer's remote-access token (sent only to that address).
 * @param fetchFn - `fetch`, or a fake.
 * @param now - A millisecond clock with sub-ms precision (`performance.now`).
 * @returns A timed ping with a TCP preflight for callers that sample the link.
 */
export function httpPing(url: string, token: string, fetchFn: FetchLike = fetch as unknown as FetchLike, now: () => number = () => performance.now()): PeerPing {
  const target = `${url.replace(/\/+$/, "")}/api/health`;
  const ping: PingFn = async (timeoutMs) => {
    const t0 = now();
    const res = await fetchFn(target, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error("not ok");
    return now() - t0;
  };
  return Object.assign(ping, { reachable: () => probeTcp(target) });
}

/**
 * The planner node for one discovered computer, before its link is measured (treated as slow Wi-Fi until probed).
 *
 * @param v - The device view from `Devices.status()`.
 * @returns A node; a computer that is asleep or not answering is offline, and a battery computer is `light`, one running a game is `busy`.
 */
export function nodeFromView(v: DeviceView): ClusterNode {
  const p = v.profile;
  const gb = (mb: number) => Math.round((Math.max(0, mb) / 1024) * PEER_FREE_SHARE * 10) / 10;
  return {
    id: v.id,
    name: v.name,
    online: v.online && !v.asleepSince,
    freeVramGb: p?.vramMb ? gb(p.vramMb) : 0,
    freeRamGb: p ? gb(p.ramMb) : 0,
    ...(p?.battery ? { light: true } : {}),
    ...(p?.game ? { busy: true } : {}),
    link: "wifi",
  };
}

/** Remembers each peer's last link reading for `LINK_TTL_MS`, and probes a peer only when the reading is stale. */
export class LinkProbes {
  private readings = new Map<string, { at: number; reading: LinkReading }>();
  private inflight = new Map<string, Promise<LinkReading>>();

  /**
   * @param now - Clock in ms (tests pass a fake).
   * @param ttlMs - How long a reading stays valid.
   */
  constructor(private readonly now: () => number = Date.now, private readonly ttlMs: number = LINK_TTL_MS) {}

  /**
   * The cached link reading, or a fresh TCP check and link measurement (one at a time per peer).
   *
   * @param id - The peer's id.
   * @param ping - How to ping it.
   */
  async read(id: string, ping: PeerPing): Promise<LinkReading> {
    const hit = this.readings.get(id);
    if (hit && this.now() - hit.at < this.ttlMs) return hit.reading;
    const running = this.inflight.get(id);
    if (running) return running;
    const check = async (): Promise<LinkReading> => {
      if (ping.reachable && !(await ping.reachable())) return { link: "down", answered: 0 };
      return probeLink(ping);
    };
    const p = check()
      .then((reading) => {
        this.readings.set(id, { at: this.now(), reading });
        return reading;
      })
      .finally(() => this.inflight.delete(id));
    this.inflight.set(id, p);
    return p;
  }
}

/**
 * Every computer as the planner sees it: this one first, then each discovered peer with its measured link. Peers are
 * probed in parallel. HTTP timing samples run only for peers with a reachable TCP port.
 *
 * @param self - This computer's node (link `self`).
 * @param views - The other computers (`Devices.status().devices`; this computer's own view is skipped).
 * @param ping - Builds the ping for a peer id, or undefined when it has no address or token.
 * @param probes - The reading cache.
 */
export async function buildClusterNodes(self: ClusterNode, views: DeviceView[], ping: (id: string) => PeerPing | undefined, probes: LinkProbes): Promise<ClusterNode[]> {
  const peers = await Promise.all(
    views
      .filter((v) => !v.me)
      .map(async (v) => {
        const node = nodeFromView(v);
        const p = node.online ? ping(v.id) : undefined;
        return p ? applyLinkReading(node, await probes.read(v.id, p)) : { ...node, online: false };
      }),
  );
  return [self, ...peers];
}

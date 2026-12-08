import { applyLinkReading, probeLink, type ClusterNode, type LinkReading, type PingFn } from "@kesher/shared";
import type { DeviceView } from "./devices.js";

/**
 * Connects the discovered computers ("My devices": Google Drive list plus the home-network beacon, devices.ts) to the
 * smart-split planner (`@kesher/shared` cluster-*): turns each device view into a planner node and measures the link
 * to it with the 2 s probe. Nothing here opens a port or starts a program; it only asks a peer's normal
 * `/api/health` address, with that peer's own token, a few times.
 */

/** Share of a peer's published memory counted as free: its profile has totals only, so this stays on the safe side. */
const PEER_FREE_SHARE = 0.85;
/** A reading stays valid this long, so the status card does not ping every computer on each refresh. */
export const LINK_TTL_MS = 60_000;

/** Minimal fetch shape, so tests pass a fake. */
export type FetchLike = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ ok: boolean }>;

/**
 * A ping to one peer: one GET of its health address, timed.
 *
 * @param url - The peer's base address (as discovery found it).
 * @param token - The peer's remote-access token (sent only to that address).
 * @param fetchFn - `fetch`, or a fake.
 * @param now - A millisecond clock with sub-ms precision (`performance.now`).
 * @returns A `PingFn` that rejects on timeout, network error or a non-2xx answer.
 */
export function httpPing(url: string, token: string, fetchFn: FetchLike = fetch as unknown as FetchLike, now: () => number = () => performance.now()): PingFn {
  const target = `${url.replace(/\/+$/, "")}/api/health`;
  return async (timeoutMs) => {
    const t0 = now();
    const res = await fetchFn(target, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error("not ok");
    return now() - t0;
  };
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
   * The link reading for a peer: the cached one, or a fresh 2 s probe (one at a time per peer).
   *
   * @param id - The peer's id.
   * @param ping - How to ping it.
   */
  async read(id: string, ping: PingFn): Promise<LinkReading> {
    const hit = this.readings.get(id);
    if (hit && this.now() - hit.at < this.ttlMs) return hit.reading;
    const running = this.inflight.get(id);
    if (running) return running;
    const p = probeLink(ping)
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
 * probed in parallel, so the whole call takes at most the probe's 2 s.
 *
 * @param self - This computer's node (link `self`).
 * @param views - The other computers (`Devices.status().devices`; this computer's own view is skipped).
 * @param ping - Builds the ping for a peer id, or undefined when it has no address or token.
 * @param probes - The reading cache.
 */
export async function buildClusterNodes(self: ClusterNode, views: DeviceView[], ping: (id: string) => PingFn | undefined, probes: LinkProbes): Promise<ClusterNode[]> {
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

/** The disk manager's "fastest growing folders" compared by kesherd (docs/KESHERD.md). */
import type { Growth, SnapshotStore } from "./disk-snapshots.js";
import { askKesherdFor } from "./kesherd-port.js";
import type { KesherServices } from "./services.js";

/**
 * Asks kesherd for the comparison `fastestGrowing` makes.
 *
 * @param ask - The drive, the days back, which store holds the scans, and whether paths are compared without case.
 * @param s - The services (settings, data folder, the desktop app's kesherd).
 * @returns The comparison (`growth` null with fewer than two scans); undefined when the app must make it itself.
 */
export async function growthFromKesherd(ask: { root: string; days: number; store: SnapshotStore["kind"]; caseless: boolean }, s: Pick<KesherServices, "config" | "paths" | "kesherd">): Promise<{ growth: Growth | null } | undefined> {
  const text = await askKesherdFor("/api/pc-health/disk/growth", s, undefined, { method: "POST", body: ask });
  if (text === undefined) return undefined;
  try {
    const answer = JSON.parse(text) as { growth?: Growth | null };
    return answer.growth === undefined ? undefined : { growth: answer.growth };
  } catch {
    return undefined;
  }
}

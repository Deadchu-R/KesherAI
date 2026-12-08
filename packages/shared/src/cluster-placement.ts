/**
 * Where one AI job runs when several of the user's computers are connected (WORK_LIST "Smart split of one task
 * across connected computers by hardware"; research gemini-2026-12-01 smart-split, plan step 3). Pure functions, so
 * the server, the phone and the tests agree. Whole-task routing comes first (no network cost); a model is split over
 * the network (llama.cpp RPC) only when it fits on no single computer AND the link is wired. A laptop (or a
 * computer running a game) never gets heavy work. Nothing here talks to a computer: it only decides.
 */

/** What the planner knows about one computer. Memory is in GB. */
export interface ClusterNode {
  /** Stable computer id. */
  id: string;
  /** Name shown on the status card (optional; the planner ignores it). */
  name?: string;
  /** Answering now. Offline or asleep computers are never picked. */
  online: boolean;
  /** Free video memory (0 when there is no usable GPU). */
  freeVramGb: number;
  /** Free system memory. */
  freeRamGb: number;
  /** A laptop or a phone-class machine: light work only. */
  light?: boolean;
  /** A game is running on it now: it gets no heavy work (Roee, 7.12: a game must not drop frames). */
  busy?: boolean;
  /** How the computer is linked to the one asking. `self` is the computer that asked. */
  link: "self" | "wired" | "wifi";
  /** Round-trip time to it in ms (unknown = not measured; treated as slow). */
  rttMs?: number;
}

/** What to run. */
export interface ClusterJob {
  /** Memory the model needs (weights + context), in GB. */
  modelGb: number;
  /** Heavy work (a big model or media generation) must not go to a light computer. */
  heavy: boolean;
}

/** The decision. */
export type Placement =
  | { kind: "single"; node: string; why: "fits" | "only-fit" }
  | { kind: "split"; nodes: string[]; why: "pooled-wired" }
  | { kind: "none"; why: "no-computer-online" | "light-only" | "game-running" | "too-big" | "split-needs-wired-link" };

/** A wired link must be at least this fast to carry a layer split (the research's "<= 5 ms on a cable"). */
export const SPLIT_MAX_RTT_MS = 5;

/** Memory a computer can offer a model: video memory when it has a GPU, else system memory. */
export function capacityGb(n: ClusterNode): number {
  return Math.max(0, n.freeVramGb > 0 ? n.freeVramGb : n.freeRamGb);
}

/** True when the computer may take this job (online, and neither a light nor a game-busy computer for heavy work). */
export function eligible(n: ClusterNode, job: ClusterJob): boolean {
  return n.online && !(job.heavy && (n.light || n.busy));
}

/** True when the link can carry a layer split: the same computer, or a measured fast cable. */
function splitLink(n: ClusterNode): boolean {
  return n.link === "self" || (n.link === "wired" && typeof n.rttMs === "number" && n.rttMs <= SPLIT_MAX_RTT_MS);
}

/**
 * Chooses where a job runs. Order: (1) the asking computer when the model fits there; (2) the eligible computer with
 * the most room when it fits only there; (3) a layer split over wired computers when it fits on none alone; else
 * `none` with the reason (a slow Wi-Fi link never splits, the caller shows the warning).
 *
 * @param nodes - Every known computer.
 * @param job - What to run.
 * @returns The placement.
 */
export function planPlacement(nodes: ClusterNode[], job: ClusterJob): Placement {
  const online = nodes.filter((n) => n.online);
  if (!online.length) return { kind: "none", why: "no-computer-online" };
  const ok = online.filter((n) => eligible(n, job));
  if (!ok.length) return { kind: "none", why: online.some((n) => n.busy) ? "game-running" : "light-only" };
  const fits = ok.filter((n) => capacityGb(n) >= job.modelGb);
  const self = fits.find((n) => n.link === "self");
  if (self) return { kind: "single", node: self.id, why: "fits" };
  if (fits.length) {
    const best = [...fits].sort((a, b) => capacityGb(b) - capacityGb(a) || a.id.localeCompare(b.id))[0]!;
    return { kind: "single", node: best.id, why: "only-fit" };
  }
  // Fits nowhere alone: pool the eligible computers with a fast link, biggest first, until the model fits.
  const pool = ok.filter(splitLink).sort((a, b) => capacityGb(b) - capacityGb(a) || a.id.localeCompare(b.id));
  const picked: ClusterNode[] = [];
  let total = 0;
  for (const n of pool) {
    if (total >= job.modelGb) break;
    picked.push(n);
    total += capacityGb(n);
  }
  if (picked.length >= 2 && total >= job.modelGb) return { kind: "split", nodes: picked.map((n) => n.id), why: "pooled-wired" };
  // Would the model fit if the slow-linked computers were counted? Then the link is the problem, not the memory.
  const all = ok.reduce((s, n) => s + capacityGb(n), 0);
  return { kind: "none", why: all >= job.modelGb && ok.length >= 2 ? "split-needs-wired-link" : "too-big" };
}

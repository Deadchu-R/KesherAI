/**
 * How a model is cut across computers once `planPlacement` chose a layer split (WORK_LIST "Smart split of one task
 * across connected computers", research gemini-2026-12-01 smart-split, plan step 2). Pure: it works out each
 * computer's share (llama.cpp `--tensor-split` ratios, so a computer with more room carries more layers) and the
 * engine arguments for the helper computers (`--rpc`). It never opens a connection; the caller starts the
 * version-pinned rpc-server behind the authenticated tunnel and passes the addresses it got.
 */
import type { ClusterNode, Placement } from "./cluster-placement.js";

/** One computer's part of a split model. */
export interface SplitShare {
  /** Computer id. */
  node: string;
  /** Memory this computer is asked to hold, in GB. */
  gb: number;
  /** Share of the layers, 0..1 (all shares sum to 1). */
  ratio: number;
}

/** Spare memory kept on every computer in a split (the OS, the engine's own buffers), in GB. */
export const SPLIT_HEADROOM_GB = 1.5;

/** Memory a computer can offer: video memory when it has a GPU, else system memory. */
function roomGb(n: ClusterNode): number {
  return Math.max(0, (n.freeVramGb > 0 ? n.freeVramGb : n.freeRamGb) - SPLIT_HEADROOM_GB);
}

/**
 * Divides a model over the computers of a `split` placement in proportion to their room (headroom kept free), so
 * none is filled to the brim.
 *
 * @param nodes - Every known computer.
 * @param placement - The result of `planPlacement`; only `split` gives shares.
 * @param modelGb - Memory the model needs (weights + context), in GB.
 * @returns The shares, biggest first, or an empty list when the placement is not a split or the room is too small.
 */
export function splitShares(nodes: ClusterNode[], placement: Placement, modelGb: number): SplitShare[] {
  if (placement.kind !== "split" || !(modelGb > 0)) return [];
  const picked = placement.nodes.map((id) => nodes.find((n) => n.id === id)).filter((n): n is ClusterNode => !!n);
  const rooms = picked.map(roomGb);
  const total = rooms.reduce((s, r) => s + r, 0);
  if (picked.length < 2 || total < modelGb) return [];
  return picked
    .map((n, i) => ({ node: n.id, gb: round1((modelGb * rooms[i]!) / total), ratio: round3(rooms[i]! / total) }))
    .sort((a, b) => b.ratio - a.ratio || a.node.localeCompare(b.node));
}

/** True for `host:port` with a plain host name or IPv4 address and a valid port (no spaces, no shell characters). */
export function validRpcAddress(addr: string): boolean {
  const m = /^([A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?):(\d{1,5})$/.exec(addr);
  return !!m && Number(m[3]) >= 1 && Number(m[3]) <= 65535;
}

/**
 * Engine arguments for a split: `--rpc` lists the helper computers' addresses, `--tensor-split` the shares in the
 * order the engine sees its devices (this computer first, then the helpers in the order given).
 *
 * @param shares - Result of `splitShares`.
 * @param self - Id of the computer running the engine (its share goes first).
 * @param addresses - `host:port` of each helper computer's rpc-server, by computer id.
 * @returns The argument list, or null when an address is missing or malformed or `self` has no share.
 */
export function rpcSplitArgs(shares: SplitShare[], self: string, addresses: Record<string, string>): string[] | null {
  const mine = shares.find((s) => s.node === self);
  if (!mine) return null;
  const helpers = shares.filter((s) => s.node !== self);
  const addrs = helpers.map((s) => addresses[s.node]);
  if (!helpers.length || addrs.some((a) => !a || !validRpcAddress(a))) return null;
  const ratios = [mine, ...helpers].map((s) => s.ratio.toFixed(3));
  return ["--rpc", addrs.join(","), "--tensor-split", ratios.join(",")];
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}
function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/**
 * The 2 s link probe between the user's computers (WORK_LIST "Smart split of one task across connected computers",
 * research gemini-2026-12-01 smart-split, plan step 1). It measures a few round trips to one peer and says whether
 * the link is `wired` (fast and steady enough for a layer split), `wifi` (whole-task routing only) or `down`; the
 * answer feeds `ClusterNode.link` / `rttMs` of `planPlacement`. No clock and no network of its own: the caller gives
 * `ping`, so the server, the phone and the tests behave the same.
 */
import { SPLIT_MAX_RTT_MS, type ClusterNode } from "./cluster-placement.js";

/** One round trip to the peer in milliseconds; rejects when the peer does not answer within `timeoutMs`. */
export type PingFn = (timeoutMs: number) => Promise<number>;

/** What a probe found out about one peer. */
export interface LinkReading {
  /** `down`: no answer; `wired`: steady and at most SPLIT_MAX_RTT_MS; `wifi`: answers, but slower or uneven. */
  link: "wired" | "wifi" | "down";
  /** Median round trip of the answered pings in ms (absent when down). */
  rttMs?: number;
  /** How many of the pings were answered. */
  answered: number;
}

/** The probe's budget: 4 pings of at most 500 ms each, so a dead peer costs at most 2 s. */
export const PROBE_PINGS = 4;
export const PROBE_TIMEOUT_MS = 500;
/** A wired link must also be steady: its slowest answered ping is at most this many times the limit. */
const STEADY_FACTOR = 3;

/**
 * Turns the round trips of one probe into a link reading.
 * @param samples Answered round trips in ms (only the pings that came back).
 * @param sent How many pings were sent.
 */
export function classifyLink(samples: number[], sent: number): LinkReading {
  const ok = samples.filter((n) => Number.isFinite(n) && n >= 0);
  if (ok.length === 0) return { link: "down", answered: 0 };
  const sorted = [...ok].sort((a, b) => a - b);
  const median = sorted[Math.floor((sorted.length - 1) / 2)]!;
  const slowest = sorted[sorted.length - 1]!;
  const lostAny = ok.length < sent;
  const wired = !lostAny && median <= SPLIT_MAX_RTT_MS && slowest <= SPLIT_MAX_RTT_MS * STEADY_FACTOR;
  return { link: wired ? "wired" : "wifi", rttMs: Math.round(median * 10) / 10, answered: ok.length };
}

/**
 * Probes one peer: sends PROBE_PINGS pings one after another and classifies the answers. A failed ping counts as
 * lost; it never throws.
 * @param ping Round trip to the peer (see PingFn).
 */
export async function probeLink(ping: PingFn): Promise<LinkReading> {
  const samples: number[] = [];
  for (let i = 0; i < PROBE_PINGS; i++) {
    try {
      samples.push(await ping(PROBE_TIMEOUT_MS));
    } catch {
      /* lost ping */
    }
  }
  return classifyLink(samples, PROBE_PINGS);
}

/**
 * Puts a probe's reading into a planner node: a peer that is down goes offline, others get their link and rtt.
 * @param node The node as the planner knows it (its `link` and `rttMs` are replaced).
 */
export function applyLinkReading(node: ClusterNode, reading: LinkReading): ClusterNode {
  if (reading.link === "down") return { ...node, online: false, link: "wifi", rttMs: undefined };
  return { ...node, online: true, link: reading.link, rttMs: reading.rttMs };
}

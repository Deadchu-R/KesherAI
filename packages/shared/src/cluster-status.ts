/**
 * What the Settings "My computers" status card shows (WORK_LIST "Smart split of one task across connected computers",
 * research gemini-2026-12-01 smart-split, task 3). Pure: turns the planner's input and decision into plain rows and one
 * note code, so the server, the phone and the tests agree; the card only maps codes to Hebrew and English text.
 */
import type { ClusterJob, ClusterNode, Placement } from "./cluster-placement.js";
import { planWithChoice, type ChoiceRefusal, type RunChoice } from "./cluster-choice.js";

/** How one computer is doing, as one word for the card's badge. */
export type NodeState = "self" | "wired" | "wifi" | "offline";

/** What a computer does for the job being planned. */
export type NodeRole = "runs" | "part" | "idle";

/** One row of the card. */
export interface ClusterRow {
  id: string;
  /** The computer's name, when it has one. */
  name?: string;
  state: NodeState;
  role: NodeRole;
  /** Memory it can offer a model, GB (video memory when it has a GPU, else RAM), one decimal. */
  capacityGb: number;
  /** A laptop-class computer: light work only. */
  light: boolean;
  /** A game runs on it: no heavy work. */
  busy: boolean;
  /** Round trip in ms, only for a measured link. */
  rttMs?: number;
}

/** The whole card. */
export interface ClusterStatus {
  rows: ClusterRow[];
  placement: Placement;
  /** The chat's choice that was applied ("auto" when it has none). */
  choice: "auto" | RunChoice;
  /** Set when the chat's pinned computer could not take the job. */
  refused?: ChoiceRefusal;
  /** More than one computer is known (otherwise the card shows how to connect a second one). */
  multi: boolean;
}

/** Rounds to one decimal. */
const r1 = (n: number): number => Math.round(Math.max(0, n) * 10) / 10;

/**
 * Builds the card's data. Computers are ordered: this one first, then online by room, then offline; ids break ties.
 *
 * @param nodes - Every known computer (may be only the asking one).
 * @param job - The job to plan for; `modelGb` 0 just reports who could take what.
 * @param pick - The chat's computer choice (`undefined` = auto, by hardware).
 * @returns Rows, the placement and whether several computers are known.
 */
export function clusterStatus(nodes: ClusterNode[], job: ClusterJob, pick?: RunChoice): ClusterStatus {
  const { placement, choice, refused } = planWithChoice(nodes, job, pick);
  const used = new Set<string>(placement.kind === "single" ? [placement.node] : placement.kind === "split" ? placement.nodes : []);
  const rows: ClusterRow[] = nodes.map((n) => {
    const capacityGb = r1(n.freeVramGb > 0 ? n.freeVramGb : n.freeRamGb);
    const state: NodeState = !n.online ? "offline" : n.link;
    const role: NodeRole = !used.has(n.id) ? "idle" : placement.kind === "split" ? "part" : "runs";
    return { id: n.id, ...(n.name ? { name: n.name } : {}), state, role, capacityGb, light: !!n.light, busy: !!n.busy, ...(n.online && n.link !== "self" && typeof n.rttMs === "number" ? { rttMs: Math.round(n.rttMs) } : {}) };
  });
  const rank = (r: ClusterRow) => (r.state === "self" ? 0 : r.state === "offline" ? 2 : 1);
  rows.sort((a, b) => rank(a) - rank(b) || b.capacityGb - a.capacityGb || a.id.localeCompare(b.id));
  return { rows, placement, choice, ...(refused ? { refused } : {}), multi: nodes.length > 1 };
}

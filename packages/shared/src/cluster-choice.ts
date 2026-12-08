/**
 * The per-chat computer choice for a task (WORK_LIST "Smart split of one task across connected computers by hardware;
 * per-chat device choice; laptop gets no heavy work"). A chat is on "auto" (the planner picks by hardware, see
 * `planPlacement`), on "here" (this computer only) or pinned to one of My devices. A pin is a wish, not a force:
 * it is refused, with a reason, when that computer is offline, a laptop asked for heavy work, running a game, or too
 * small. Pure and nothing here starts a model: the caller decides what to do with the outcome.
 */
import { capacityGb, eligible, planPlacement, type ClusterJob, type ClusterNode, type Placement } from "./cluster-placement.js";

/** What a chat stores: `undefined` is "auto"; "here" is this computer; else a `device-…` provider id. */
export type RunChoice = "here" | `device-${string}`;

/** Id of this computer in the planner's node list. */
export const SELF_NODE_ID = "this";

/** The `device-…` provider id the model menu uses for a discovered computer (the first 8 characters of its id). */
export function deviceProviderId(nodeId: string): string {
  return `device-${nodeId.slice(0, 8)}`;
}

/**
 * Checks a stored or posted choice.
 *
 * @param x - Anything.
 * @returns "here", a valid `device-…` id, or `undefined` for auto / anything else.
 */
export function cleanRunChoice(x: unknown): RunChoice | undefined {
  if (x === "here") return "here";
  return typeof x === "string" && /^device-[\w-]{1,80}$/.test(x) ? (x as RunChoice) : undefined;
}

/** Why a pinned computer could not take the job. */
export type ChoiceRefusal = "unknown-computer" | "offline" | "light" | "game-running" | "too-small";

/** The result of planning with a chat's choice. */
export interface ChoiceOutcome {
  /** Where the job runs. A refused pin is `none`; the caller may then offer "auto". */
  placement: Placement;
  /** The choice that was applied ("auto" when the chat has none). */
  choice: "auto" | RunChoice;
  /** Set when a pin was not honoured. */
  refused?: ChoiceRefusal;
}

/**
 * Plans one job for a chat. Auto: the planner decides by hardware, link, battery and game. A pin: that computer runs it
 * whole when it is online, not a laptop or game-busy for heavy work, and has room; otherwise it is refused.
 *
 * @param nodes - Every known computer (this one has id {@link SELF_NODE_ID}).
 * @param job - What to run.
 * @param choice - The chat's choice (`undefined` = auto).
 */
export function planWithChoice(nodes: ClusterNode[], job: ClusterJob, choice: RunChoice | undefined): ChoiceOutcome {
  if (!choice) return { placement: planPlacement(nodes, job), choice: "auto" };
  const node = choice === "here" ? nodes.find((n) => n.id === SELF_NODE_ID || n.link === "self") : nodes.find((n) => deviceProviderId(n.id) === choice);
  const refuse = (refused: ChoiceRefusal): ChoiceOutcome => ({ placement: { kind: "none", why: refused === "too-small" ? "too-big" : refused === "game-running" ? "game-running" : refused === "light" ? "light-only" : "no-computer-online" }, choice, refused });
  if (!node) return refuse("unknown-computer");
  if (!node.online) return refuse("offline");
  if (!eligible(node, job)) return refuse(node.busy ? "game-running" : "light");
  if (capacityGb(node) < job.modelGb) return refuse("too-small");
  return { placement: { kind: "single", node: node.id, why: "fits" }, choice };
}

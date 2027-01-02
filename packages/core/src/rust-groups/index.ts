/**
 * The list of groups the settings card shows, their state, and the change of a group's owner. Adding a group is a new
 * file and its line in {@link RUST_GROUPS}: no new screen.
 */
import { agents } from "./agents.js";
import { chats } from "./chats.js";
import { connectors } from "./connectors.js";
import { data } from "./data.js";
import { devices } from "./devices.js";
import { games } from "./games.js";
import { helpers } from "./helpers.js";
import { machine } from "./machine.js";
import { models } from "./models.js";
import { settingsAndKeys } from "./settings.js";
import type { KesherdSettings, RustGroupSlot, SlotSettings } from "./slot.js";
import { tasks } from "./tasks.js";
import { tools } from "./tools.js";
import { turns } from "./turns.js";

export type { RustGroupSlot, SlotSettings } from "./slot.js";

/** Every group, in the order they are planned to move. */
export const RUST_GROUPS: readonly RustGroupSlot[] = [helpers, chats, tasks, settingsAndKeys, agents, turns, tools, models, data, connectors, devices, games, machine];

/** A group as the settings card gets it. */
export interface RustGroupState {
  id: string;
  he: string;
  en: string;
  /** Can be used: its switch is built and what it depends on can be turned on. */
  ready: boolean;
  /** It has a switch of its own: ready (or on, so it can be turned off), and not moved by the main toggle. */
  switchable: boolean;
  dependsOn: readonly string[];
  /** On the new engine by the settings. */
  on: boolean;
}

/**
 * @param kesherd - The `kesherd` settings.
 * @param settings - The settings outside it that groups' switches live in.
 * @returns Every group, with whether the settings have it on: never while the main toggle is off.
 */
export function rustGroupStates(kesherd: KesherdSettings, settings: SlotSettings = { taskInbox: {} }): RustGroupState[] {
  const onNow = (slot: RustGroupSlot) => kesherd.enabled && slot.on?.(kesherd, settings) === true;
  /** Ready, and so is each group it waits for, unless that one is on already. */
  const offered = (slot: RustGroupSlot): boolean => slot.ready && slot.dependsOn.every((d) => RUST_GROUPS.some((s) => s.id === d && (onNow(s) || offered(s))));
  return RUST_GROUPS.map((slot) => {
    const { id, he, en, dependsOn } = slot;
    const ready = offered(slot);
    const isOn = onNow(slot);
    return { id, he, en, ready, switchable: id !== "helpers" && (ready || isOn), dependsOn, on: isOn };
  });
}

/** Why an owner was not changed, with the HTTP status for it. */
export interface OwnerRefusal {
  status: number;
  error: string;
}

/**
 * Sets a group's owner (its own setting when it has one, else `kesherd.owners`). Giving a group back to the app is always allowed; moving one to kesherd only
 * when it is ready and the groups it depends on are on. The main toggle's own group has no owner.
 *
 * @param kesherd - The `kesherd` settings, changed in place when allowed.
 * @param id - The group.
 * @param owner - `app` or `kesherd`.
 * @param slots - The groups (tests).
 * @param settings - The settings outside `kesherd` that groups' switches live in, changed in place the same way.
 * @returns Why not, or nothing when the setting was changed.
 */
export function setRustOwner(kesherd: KesherdSettings, id: string, owner: unknown, slots: readonly RustGroupSlot[] = RUST_GROUPS, settings: SlotSettings = { taskInbox: {} }): OwnerRefusal | undefined {
  const slot = slots.find((s) => s.id === id);
  if (!slot) return { status: 404, error: "No such group." };
  if (owner !== "app" && owner !== "kesherd") return { status: 400, error: "The owner is app or kesherd." };
  if (slot.id === "helpers") return { status: 400, error: "These move with the main toggle." };
  if (owner === "kesherd") {
    if (!slot.ready) return { status: 409, error: `${slot.en} is not available yet.` };
    const missing = slot.dependsOn.filter((d) => !slots.some((s) => s.id === d && kesherd.enabled && s.on?.(kesherd, settings)));
    if (missing.length) return { status: 409, error: `Turn on first: ${missing.join(", ")}.` };
  }
  if (slot.set) slot.set(kesherd, owner === "kesherd", settings);
  else kesherd.owners = { ...kesherd.owners, [id]: owner };
  return undefined;
}

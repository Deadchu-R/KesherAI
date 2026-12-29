/**
 * One group of the move to Rust (RUST_SPLIT.md, "Release in stages"): its slot in the list. Each group has its own file
 * here, so its switch is built without editing another group's. The main toggle is `kesherd.enabled`; a group is on the
 * new engine only when that is on too.
 */
import type { KesherConfig } from "../config.js";

/** The `kesherd` settings, which hold the toggle and the groups' owners. */
export type KesherdSettings = KesherConfig["kesherd"];

/** The settings outside `kesherd` that a group's own switch lives in. */
export interface SlotSettings {
  taskInbox: Pick<KesherConfig["taskInbox"], "engine">;
}

/** A group's slot. */
export interface RustGroupSlot {
  id: string;
  /** The name in Hebrew and in English. */
  he: string;
  en: string;
  /** Offered to the user. A group that is not ready is shown as unavailable, and turning it on is refused. */
  ready: boolean;
  /** Groups that must be on first. */
  dependsOn: readonly string[];
  /** Whether the settings move this group to kesherd, apart from the main toggle; absent: no setting does. */
  on?: (kesherd: KesherdSettings, settings: SlotSettings) => boolean;
  /** Writes the setting {@link on} reads; absent: the group's entry in `kesherd.owners` is written. */
  set?: (kesherd: KesherdSettings, on: boolean, settings: SlotSettings) => void;
}

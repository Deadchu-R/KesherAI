/**
 * The lock chip's rules on the Scenes list (docs/COLLAB_PLAN.md step 3): which key a scene is locked by, and what the
 * chip says and offers for it. Pure, so the guest list and the owner's list share it and a test can pin it down.
 */

/** A soft lock as the lock routes send it. */
export interface SceneLock {
  key: string;
  owner: string;
  color: number;
  takenAt: number;
  expiresAt: number;
}

/** What a chip shows for one scene: free, held by the viewer, or held by someone else. */
export type ChipState =
  | { kind: "free"; canTake: boolean }
  | { kind: "mine"; lock: SceneLock }
  | { kind: "other"; lock: SceneLock; canTakeOver: boolean };

/**
 * The lock key of a scene: its project-relative path (Godot's `res://` dropped), the same text on both sides.
 * @param project - The engine project folder inside the shared folder ("." for the folder itself).
 * @param scene - The scene path as the scenes route lists it.
 */
export function sceneLockKey(project: string, scene: string): string {
  const path = scene.replace(/^res:\/\//, "");
  return project === "." || project === "" ? path : `${project}/${path}`;
}

/**
 * What the chip for `key` shows.
 * @param locks - The project's locks.
 * @param key - The scene's lock key.
 * @param you - The viewer's lock label ("Owner" for the owner).
 * @param canEdit - Whether the viewer may take locks (an edit invite, or the owner).
 * @param isOwner - The owner may take any lock over.
 * @param now - The clock, for locks that ran out between two refreshes.
 */
export function chipState(locks: SceneLock[], key: string, you: string, canEdit: boolean, isOwner: boolean, now = Date.now()): ChipState {
  const lock = locks.find((l) => l.key === key && l.expiresAt > now);
  if (!lock) return { kind: "free", canTake: canEdit };
  if (lock.owner === you) return { kind: "mine", lock };
  return { kind: "other", lock, canTakeOver: isOwner };
}

/** Whole seconds left on a lock, never negative. */
export const secondsLeft = (lock: SceneLock, now = Date.now()): number => Math.max(0, Math.ceil((lock.expiresAt - now) / 1000));

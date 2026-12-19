/**
 * Pure helpers for the mobile game player shell (`GameLauncher.tsx`): joystick vector to WASD keys, and the heap badge
 * level against the 512 MB iOS tab limit.
 */

/** The iOS Safari tab watchdog limit, in MB (research GE-22). */
export const IOS_HEAP_LIMIT_MB = 512;

/** The four keys the joystick can hold down. */
export type JoystickKey = "w" | "a" | "s" | "d";

/**
 * Which keys are held for a stick offset (dx, dy in px from the centre, y grows downwards) with the given radius.
 * Inside the dead zone (30 % of the radius) nothing is held; diagonals hold two keys.
 */
export function joystickKeys(dx: number, dy: number, radius: number): JoystickKey[] {
  if (!(radius > 0)) return [];
  const dead = radius * 0.3;
  const keys: JoystickKey[] = [];
  if (dy < -dead) keys.push("w");
  else if (dy > dead) keys.push("s");
  if (dx < -dead) keys.push("a");
  else if (dx > dead) keys.push("d");
  return keys;
}

/** Clamps a stick offset to the circle of the given radius, so the knob stays inside the base. */
export function clampStick(dx: number, dy: number, radius: number): { x: number; y: number } {
  const len = Math.hypot(dx, dy);
  if (len <= radius || len === 0) return { x: dx, y: dy };
  return { x: (dx / len) * radius, y: (dy / len) * radius };
}

/** "ok" under 60 % of the limit, "warn" under 85 %, else "danger"; "unknown" when the browser gives no heap number. */
export function heapLevel(usedMb: number | null, limitMb: number = IOS_HEAP_LIMIT_MB): "ok" | "warn" | "danger" | "unknown" {
  if (usedMb === null || !Number.isFinite(usedMb) || limitMb <= 0) return "unknown";
  const ratio = usedMb / limitMb;
  return ratio < 0.6 ? "ok" : ratio < 0.85 ? "warn" : "danger";
}

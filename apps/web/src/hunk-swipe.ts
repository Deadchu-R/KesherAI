/** Returns the decision for a horizontal swipe measured in CSS pixels. */
export function hunkSwipe(dx: number, dy: number): "accepted" | "rejected" | undefined {
  if (Math.abs(dx) < 72 || Math.abs(dx) < 1.5 * Math.abs(dy)) return undefined;
  return dx > 0 ? "accepted" : "rejected";
}

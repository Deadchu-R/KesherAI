// Whether this browser is a guest's: asked before the first paint, apart from the guest page itself (its own chunk).

/** Marks this browser as a guest of a shared project (the whole app shows only this page). */
export const GUEST_KEY = "kesher-guest";

/** Whether this browser should show the guest page: an invite link, or a guest who already joined. */
export function isGuest(): boolean {
  try {
    return location.hash.startsWith("#/join/") || localStorage.getItem(GUEST_KEY) === "1";
  } catch {
    return false;
  }
}

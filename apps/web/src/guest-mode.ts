/** Guest mode, checked at start (split from GuestApp.tsx so the guest page loads only for a guest). */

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

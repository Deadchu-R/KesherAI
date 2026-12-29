import type { RustGroupSlot } from "./slot.js";

/**
 * Chat storage (session-host-switch.ts): the switch is `kesherd.sessions`, read once when the app starts, so a change
 * applies at the next start. If kesherd does not answer then, the app keeps the chats; both write the same files.
 */
export const chats: RustGroupSlot = {
  id: "chats",
  he: "שמירת הצ'אטים",
  en: "Chat storage",
  ready: true,
  dependsOn: ["helpers"],
  on: (k) => k.sessions,
  set: (k, on) => {
    k.sessions = on;
  },
};

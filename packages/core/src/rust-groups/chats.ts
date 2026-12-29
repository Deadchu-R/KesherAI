import type { RustGroupSlot } from "./slot.js";

/**
 * Chat storage (session-host-switch.ts): the switch is `kesherd.sessions`, read once when the app starts, so a change
 * applies at the next start. If kesherd does not answer then, the app keeps the chats; both write the same files.
 * Not offered on Windows: hosted-real.test.ts fails there (a kesherd restart leaves a message twice). Turning it off
 * always works.
 *
 * @param platform - `process.platform`.
 * @returns The group's slot.
 */
export function chatStorage(platform: NodeJS.Platform): RustGroupSlot {
  return {
    id: "chats",
    he: "שמירת הצ'אטים",
    en: "Chat storage",
    ready: platform !== "win32",
    dependsOn: ["helpers"],
    on: (k) => k.sessions,
    set: (k, on) => {
      k.sessions = on;
    },
  };
}

export const chats = chatStorage(process.platform);

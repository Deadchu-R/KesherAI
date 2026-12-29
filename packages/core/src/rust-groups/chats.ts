import type { RustGroupSlot } from "./slot.js";

/**
 * Chat storage (session-host-switch.ts). Not ready: its tests against a built kesherd have not passed on Windows.
 * `kesherd.sessions`, set by hand in config.json, still works and is shown.
 */
export const chats: RustGroupSlot = { id: "chats", he: "שמירת הצ'אטים", en: "Chat storage", ready: false, dependsOn: ["helpers"], on: (k) => k.sessions };

import type { RustGroupSlot } from "./slot.js";

/**
 * The settings file's writer (kesherd-settings-owner.ts): the switch is `kesherd.owners.settings`, read once when the
 * app starts, so a change applies at the next start.
 */
export const settingsAndKeys: RustGroupSlot = {
  id: "settings",
  he: "הגדרות ומפתחות",
  en: "Settings and keys",
  ready: false,
  dependsOn: ["helpers"],
  on: (kesherd) => kesherd.owners?.["settings"] === "kesherd",
};

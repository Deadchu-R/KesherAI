import type { RustGroupSlot } from "./slot.js";

/**
 * The settings file's writer (kesherd-settings-owner.ts): the switch is `kesherd.owners.settings`, read once when the
 * app starts, so a change applies at the next start. Only who puts config.json on the disk moves: the app still builds
 * the text, and keys and model connections stay with it (docs/KESHERD.md, "The settings file's owner").
 */
export const settingsAndKeys: RustGroupSlot = {
  id: "settings",
  he: "הגדרות ומפתחות",
  en: "Settings and keys",
  ready: true,
  dependsOn: ["helpers"],
  on: (kesherd) => kesherd.owners?.["settings"] === "kesherd",
};

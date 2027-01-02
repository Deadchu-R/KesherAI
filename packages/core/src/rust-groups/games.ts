import type { RustGroupSlot } from "./slot.js";

/**
 * Not ready: while kesherd holds the `games.owner` lock it lets the editors in and answers the Godot editor's routes,
 * but not the rest of the group, and the app forwards nothing to it, so the app's side (kesherd-games-owner.ts) leaves
 * the group with the app. A `config.json` that names kesherd still shows as on, so the card can turn it off.
 */
export const games: RustGroupSlot = {
  id: "games",
  he: "חיבור למנועי משחק",
  en: "Game engine links",
  ready: false,
  dependsOn: ["tools"],
  on: (k) => k.owners?.games === "kesherd",
};

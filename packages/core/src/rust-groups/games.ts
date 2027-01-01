import type { RustGroupSlot } from "./slot.js";

/**
 * Not ready: kesherd takes the `games.owner` lock and answers its route, but it does not serve the editors' sockets, so
 * the app's side (kesherd-games-owner.ts) leaves the group with the app. A `config.json` that names kesherd still shows
 * as on, so the card can turn it off.
 */
export const games: RustGroupSlot = {
  id: "games",
  he: "חיבור למנועי משחק",
  en: "Game engine links",
  ready: false,
  dependsOn: ["tools"],
  on: (k) => k.owners?.games === "kesherd",
};

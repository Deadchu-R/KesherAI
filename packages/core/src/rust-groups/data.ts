import { DATA_STORES } from "../kesherd-stores.js";
import type { RustGroupSlot } from "./slot.js";

/**
 * The data stores kesherd can own (kesherd-stores.ts): the switch is `kesherd.owners.sd-*`, one entry a store, all
 * written together. The app claims them when it starts, so turning it on applies at the next start; off applies at the
 * next save. If kesherd does not answer at start, the app keeps the stores.
 *
 * Only the stores in {@link DATA_STORES} move. Documents, the journal, knowledge, pictures and study recordings stay in
 * the app, so the group's name does not list them.
 */
export const data: RustGroupSlot = {
  id: "data",
  he: "גיליונות, מצגות, דפים, רעיונות, לוחות ציור, הצעות עיצוב, פרומפטים, נסיעות וקורסים ותוכניות לימוד",
  en: "Sheets, slides, pages, ideas, canvases, design proposals, prompts, travel, and study courses and plans",
  ready: true,
  dependsOn: ["helpers"],
  // Any one of them counts, so a partly moved config.json can be turned off from the card.
  on: (k) => DATA_STORES.some((id) => k.owners?.[id] === "kesherd"),
  set: (k, on) => {
    k.owners = { ...k.owners, ...Object.fromEntries(DATA_STORES.map((id) => [id, on ? "kesherd" : "app"])) };
  },
};

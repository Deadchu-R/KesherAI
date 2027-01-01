import type { RustGroupSlot } from "./slot.js";

/**
 * The work loops (kesherd-work.ts): the switch is `kesherd.owners.agents`, read once when the app starts. Not ready, so
 * the card can only turn it off: it needs the task runner's group (not ready), and the lead session, lead chat, outside
 * runs and resume card have no route to kesherd yet (docs/RUST_SPLIT.md "UA").
 */
export const agents: RustGroupSlot = {
  id: "agents",
  he: "סוכנים ברקע",
  en: "Unattended agents",
  ready: false,
  dependsOn: ["tasks"],
  on: (kesherd) => kesherd.owners?.["agents"] === "kesherd",
};

import type { RustGroupSlot } from "./slot.js";

/**
 * The work loops (kesherd-work.ts): the switch is `kesherd.owners.agents`, read once when the app starts. Not ready: only
 * the night self-check has a whole host in kesherd (docs/RUST_SPLIT.md "UA"), so the card can only turn it off.
 */
export const agents: RustGroupSlot = {
  id: "agents",
  he: "סוכנים ברקע",
  en: "Unattended agents",
  ready: false,
  dependsOn: ["tasks"],
  on: (kesherd) => kesherd.owners?.["agents"] === "kesherd",
};

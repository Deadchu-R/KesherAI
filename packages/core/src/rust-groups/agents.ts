import type { RustGroupSlot } from "./slot.js";

/**
 * The work loops (kesherd-work.ts): the switch is `kesherd.owners.agents`, read once when the app starts. The loops work
 * on kesherd's task inbox, so the group is on only while that is too. The lead chat and the outside agent runs stay the
 * app's (docs/RUST_SPLIT.md "UA").
 */
export const agents: RustGroupSlot = {
  id: "agents",
  he: "סוכנים ברקע",
  en: "Unattended agents",
  ready: true,
  dependsOn: ["tasks"],
  on: (kesherd, { taskInbox }) => kesherd.owners?.["agents"] === "kesherd" && taskInbox.engine === "kesherd",
};

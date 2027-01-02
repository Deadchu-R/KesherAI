import type { RustGroupSlot } from "./slot.js";

/**
 * The work loops (kesherd-work.ts): the switch is `kesherd.owners.agents`, read once when the app starts. The loops work
 * on kesherd's task inbox, so the group is on only while that is too. The lead chat and the outside agent runs stay the
 * app's (docs/RUST_SPLIT.md "UA"). Its routes and host calls were reviewed (docs/security/agents-switch.md). While the
 * task runner's group is not ready, the card does not offer this one either.
 */
export const agents: RustGroupSlot = {
  id: "agents",
  he: "סוכנים ברקע",
  en: "Unattended agents",
  ready: true,
  dependsOn: ["tasks"],
  on: (kesherd, { taskInbox }) => kesherd.owners?.["agents"] === "kesherd" && taskInbox.engine === "kesherd",
};

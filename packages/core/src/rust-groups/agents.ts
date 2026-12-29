import type { RustGroupSlot } from "./slot.js";

export const agents: RustGroupSlot = { id: "agents", he: "סוכנים ברקע", en: "Unattended agents", ready: false, dependsOn: ["tasks"] };

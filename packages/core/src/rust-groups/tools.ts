import type { RustGroupSlot } from "./slot.js";

/**
 * The chat tools: the switch is `kesherd.owners.tools`. Not ready: kesherd has no tool routes, and the app's chat loop
 * (the `turns` group) runs every tool whatever the setting says, so the card can only turn it off (docs/RUST_SPLIT.md
 * "TO", TO-40 to TO-42). kesherd has runners for some of a hosted chat's tools (reading, searching, writing under the
 * permission gate) as a library that nothing calls (CP9-c).
 */
export const tools: RustGroupSlot = {
  id: "tools",
  he: "כלים בצ'אט",
  en: "Chat tools",
  ready: false,
  dependsOn: ["turns"],
  on: (kesherd) => kesherd.owners?.["tools"] === "kesherd",
};

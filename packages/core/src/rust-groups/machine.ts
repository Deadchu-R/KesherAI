import type { RustGroupSlot } from "./slot.js";

export const machine: RustGroupSlot = { id: "machine", he: "שליטה במחשב", en: "Computer control", ready: false, dependsOn: ["turns", "tools"] };

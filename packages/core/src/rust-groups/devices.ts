import type { RustGroupSlot } from "./slot.js";

/**
 * Not ready: nothing in kesherd serves these yet, and decisions 3 and 4 (docs/RUST_DECISIONS.md) stay off until every
 * gate holds and is reviewed (docs/security/RUST_FRONT_REVIEW.md; RUST_SPLIT.md "FG", "HL" and DH7.1).
 */
export const devices: RustGroupSlot = { id: "devices", he: "מכשירים, גישה והתראות", en: "Devices, access and notifications", ready: false, dependsOn: ["turns"] };

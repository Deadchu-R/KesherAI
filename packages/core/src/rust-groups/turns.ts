import type { RustGroupSlot } from "./slot.js";

/**
 * Not ready: the hosted chat (hosted-turns.ts) waits for a security review and a check on a computer and a phone, and parts of the group are still the
 * app's alone (docs/RUST_SPLIT.md, "CP: what is missing before CP9.1"). So no setting offers this group: it has no `on`, and with
 * `ready: false` the app takes no turn from itself whatever config.json says.
 */
export const turns: RustGroupSlot = { id: "turns", he: "שיחות ואישורים", en: "Chat turns and approvals", ready: false, dependsOn: ["settings"] };

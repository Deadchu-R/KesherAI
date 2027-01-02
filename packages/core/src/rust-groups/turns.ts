import type { RustGroupSlot } from "./slot.js";

/**
 * Not ready: only the smallest hosted chat is built (hosted-turns.ts: a plain chat's message, Stop and live events, with
 * tools that only read), and it waits for a security review; most of the group is still the app's alone
 * (docs/RUST_SPLIT.md, "CP: what is missing before CP9.1"). So no setting offers this group: it has no `on`, and with
 * `ready: false` the app takes no turn from itself whatever config.json says.
 */
export const turns: RustGroupSlot = { id: "turns", he: "שיחות ואישורים", en: "Chat turns and approvals", ready: false, dependsOn: ["settings"] };

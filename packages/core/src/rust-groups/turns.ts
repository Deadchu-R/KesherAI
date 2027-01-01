import type { RustGroupSlot } from "./slot.js";

/**
 * Not ready: kesherd has the `turns.owner` lock, a few routes that work only while it holds it, and libraries that
 * nothing calls. It does not run the model, the tools or the approvals (docs/RUST_SPLIT.md, "CP: what is missing before
 * CP9.1"), so no setting moves this group: it has no `on`, and the app runs every turn whatever config.json says
 * (kesherd-chat-engine.ts).
 */
export const turns: RustGroupSlot = { id: "turns", he: "שיחות ואישורים", en: "Chat turns and approvals", ready: false, dependsOn: ["settings"] };

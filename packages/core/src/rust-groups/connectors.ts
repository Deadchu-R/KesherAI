import type { RustGroupSlot } from "./slot.js";

/**
 * Connectors, plugins and updates. No switch of its own yet: while the main toggle is on, kesherd only answers a few
 * reads and settings patches, and the app writes every file, runs every program and plugin, and holds the sign-ins
 * (docs/security/connectors-switch.md).
 *
 * Not ready: kesherd has no routes for installing, updating, running a plugin, signing in or syncing; the app side
 * (CX-39) and the owner lock are not built; and the plugin host, the sign-ins and the program servers each wait for a
 * security review before they are wired (docs/RUST_SPLIT.md, "Waiting for review").
 */
export const connectors: RustGroupSlot = { id: "connectors", he: "מחברים, תוספים ועדכונים", en: "Connectors, plugins and updates", ready: false, dependsOn: ["settings"] };

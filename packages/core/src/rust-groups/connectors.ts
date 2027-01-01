import type { RustGroupSlot } from "./slot.js";

/**
 * Connectors, plugins and updates. No switch of its own yet: while the main toggle is on, kesherd only answers a few
 * reads and settings patches, and the app writes every file, runs every program and plugin, and holds the sign-ins
 * (docs/security/connectors-switch.md). The owner lock and its client are there (`kesherd-connectors.ts`) and unused.
 *
 * Not ready: installing, updating, running a plugin and signing in are libraries in kesherd with no route, syncing has
 * no route either, the app does not hand any of the group's work over, and the plugin host, the sign-ins, the program
 * servers and the Hub link each wait for a security review before they are wired (docs/security/connectors-switch.md,
 * "Waiting for review").
 */
export const connectors: RustGroupSlot = { id: "connectors", he: "מחברים, תוספים ועדכונים", en: "Connectors, plugins and updates", ready: false, dependsOn: ["settings"] };

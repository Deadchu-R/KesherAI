import type { RustGroupSlot } from "./slot.js";

/**
 * Connectors, plugins and updates. No switch of its own yet: while the main toggle is on, kesherd only answers a few
 * reads and settings patches, and the app writes every file, runs every program and plugin, and does the sign-ins.
 *
 * Built for sign-ins, waiting for a review of its own (docs/security/oauth-signins.md): the app hands its sign-ins to
 * kesherd and lets it renew them (`kesherd-signins.ts`), only with this group on and its lock held, which kesherd's list
 * of missing work keeps the app from taking.
 *
 * Built for installed plugins, waiting for a review (docs/security/plugin-host.md): kesherd runs those the owner turned
 * on and approved (`kesherd-plugins.ts`), under the same lock.
 *
 * Not ready: installing and updating a plugin and the interactive sign-in are libraries in kesherd with no route,
 * syncing has no route either, and the program servers and the Hub link each wait before they are wired (docs/security/connectors-switch.md, "Waiting for review").
 */
export const connectors: RustGroupSlot = { id: "connectors", he: "מחברים, תוספים ועדכונים", en: "Connectors, plugins and updates", ready: false, dependsOn: ["settings"] };

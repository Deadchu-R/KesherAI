import type { RustGroupSlot } from "./slot.js";

/**
 * Not ready: kesherd's engine host is a library that no route uses and the app forwards no model request, so the setting
 * moves no model work. The app's side (kesherd-models-engine.ts) keeps the engines until kesherd answers that it runs
 * them (docs/security/md53-models-owner.md, "Before the switch is ready").
 */
export const models: RustGroupSlot = { id: "models", he: "מודלים מקומיים ומדיה", en: "Local models and media", ready: false, dependsOn: ["settings"] };

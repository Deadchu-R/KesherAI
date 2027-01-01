import type { RustGroupSlot } from "./slot.js";

/**
 * Not ready: kesherd has no engine host and the app forwards it no model request, so the setting moves no model work
 * (docs/security/md53-models-owner.md, "Before the switch is ready").
 */
export const models: RustGroupSlot = { id: "models", he: "מודלים מקומיים ומדיה", en: "Local models and media", ready: false, dependsOn: ["settings"] };

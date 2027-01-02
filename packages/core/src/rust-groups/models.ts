import type { RustGroupSlot } from "./slot.js";

/**
 * Not ready: kesherd loads and stops a llama.cpp model for the app (kesherd-models-engine.ts), and that waits for its
 * security review; the rest of the group is not there (docs/security/md53-models-owner.md, "Before the switch is ready").
 */
export const models: RustGroupSlot = { id: "models", he: "מודלים מקומיים ומדיה", en: "Local models and media", ready: false, dependsOn: ["settings"] };

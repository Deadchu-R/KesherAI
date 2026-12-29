import type { RustGroupSlot } from "./slot.js";

/** What kesherd already does with a fallback in the app: the main toggle itself moves it. */
export const helpers: RustGroupSlot = { id: "helpers", he: "עבודות עזר (חיפוש, Git, שמירת קבצים)", en: "Helper work (search, Git, saving files)", ready: true, dependsOn: [], on: () => true };

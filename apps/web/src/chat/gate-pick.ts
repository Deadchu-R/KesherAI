/**
 * The model picker's first entry, "Fast (CPU) · routes" (ModelMenu.tsx): what it shows from GET /api/gate.
 * Choosing it puts the chat in gate mode (core gate/chat-gate.ts, the chat's `gate` flag): the small CPU model answers
 * simple things and hands the rest to the router's big model.
 */

/** The parts of GET /api/gate the picker reads (core routes/gate.ts). */
export interface GatePickView {
  available: boolean;
  status?: { model?: string; state: "ready" | "busy" | "unloaded" | "paused" | "none" };
}

/** What the entry shows. */
export interface GateEntry {
  /** It can be chosen (a small model is installed and the CPU pool is on). */
  usable: boolean;
  /** `loaded`, `loading`, `paused` (full game mode), or `none` (nothing installed / the pool is off). */
  state: "loaded" | "loading" | "paused" | "none";
  /** The gate's model name, when it has one. */
  model?: string;
  /** The state's line, in both languages (for `none`: why, and where to fix it). */
  line: { he: string; en: string };
}

/**
 * Folds the gate's view into the picker entry.
 *
 * @param v - GET /api/gate's answer, or undefined while it has not come (or failed).
 * @returns The entry's state and its line.
 */
export function gateEntry(v: GatePickView | undefined): GateEntry {
  const st = v?.available ? v.status : undefined;
  const model = st?.model ? { model: st.model } : {};
  if (!st || st.state === "none") {
    return { usable: false, state: "none", ...model, line: { he: "אין מודל קטן על המעבד. אפשר להתקין אחד או להפעיל את המעבד בהגדרות › המחשב.", en: "No small model on the processor. Install one or turn the processor on in Settings › Computer." } };
  }
  if (st.state === "paused") return { usable: true, state: "paused", ...model, line: { he: "כבוי במצב משחק מלא; ההודעות עוברות למודל הגדול", en: "Off in full game mode; messages go to the big model" } };
  if (st.state === "unloaded") return { usable: true, state: "loading", ...model, line: { he: "נטען…", en: "Loading…" } };
  return { usable: true, state: "loaded", ...model, line: { he: "טעון ומוכן", en: "Loaded and ready" } };
}

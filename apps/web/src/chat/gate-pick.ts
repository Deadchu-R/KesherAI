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

/**
 * Whether the "Fast (CPU)" entry stays in the picker while the user searches (Roee 04.12: it is always the top
 * model). An empty query keeps it; otherwise it stays when the query matches its model name or its own words.
 *
 * @param q - The search box's text.
 * @param v - GET /api/gate's answer, or undefined.
 * @returns True to show the entry.
 */
export function gateMatches(q: string, v: GatePickView | undefined): boolean {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  const words = `cpu fast routes router gate ${"מעבד מהיר מנתב"} ${v?.status?.model ?? ""}`.toLowerCase();
  return words.includes(needle);
}

/** A provider's group of models in the picker. */
export interface PickGroup<M = unknown> {
  key: string;
  label: string;
  where: "local" | "server" | "cloud";
  models: M[];
}

/** A section of the picker: this computer's models, or the other providers. */
export interface PickSection<M = unknown> {
  id: "computer" | "providers";
  he: string;
  en: string;
  groups: Array<PickGroup<M>>;
}

/**
 * Splits the picker's groups into two sections (Roee 04.12): first this computer's models (built-in local models,
 * then local servers such as LM Studio or Ollama), then every other provider. Empty sections are left out; each
 * section keeps its groups ordered by name.
 *
 * @param groups - The provider groups after the search filter.
 * @returns The sections, in display order.
 */
export function sections<M>(groups: Array<PickGroup<M>>): Array<PickSection<M>> {
  const byName = (a: PickGroup<M>, b: PickGroup<M>) => a.label.localeCompare(b.label);
  const local = groups.filter((g) => g.where === "local").sort(byName);
  const server = groups.filter((g) => g.where === "server").sort(byName);
  const cloud = groups.filter((g) => g.where !== "local" && g.where !== "server").sort(byName);
  const out: Array<PickSection<M>> = [];
  if (local.length + server.length) out.push({ id: "computer", he: "על המחשב", en: "On this computer", groups: [...local, ...server] });
  if (cloud.length) out.push({ id: "providers", he: "ספקים", en: "Providers", groups: cloud });
  return out;
}

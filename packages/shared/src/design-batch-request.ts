/**
 * The request of "Copy all for Gemini" (design-batch.ts), checked before anything is built. Kept apart and free of
 * imports so the connector's query check (hub-connector.ts, also run in the hub page) does not pull in the design prompts.
 */

/** Which designs a "copy all" takes. */
export type DesignBatchScope = "all" | "waiting" | "category";

/** The request of a bulk copy: a scope, or the exact ids the owner ticked (the ids win). */
export interface DesignBatchSelection {
  scope?: DesignBatchScope;
  /** For `category`: the task category id (`TASK_CATEGORIES`) or `rev` (a design sent back with a note). */
  category?: string;
  ids?: readonly string[];
}

/** A design id the prompt may carry (what a task id or a `rev-` id looks like). */
export const DESIGN_ID = /^[\w-]{1,64}$/;

/**
 * Checks a request body (from the page, the chat tool or the connector) before anything is built.
 *
 * @param x - The parsed JSON.
 * @returns The selection and limits, or an error in words.
 */
export function parseDesignBatchRequest(x: unknown): { ok: true; sel: DesignBatchSelection; maxChars?: number; maxItems?: number } | { ok: false; error: string } {
  const b = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
  const scope = b.scope === undefined ? undefined : (["all", "waiting", "category"] as const).find((s) => s === b.scope);
  if (b.scope !== undefined && !scope) return { ok: false, error: "scope must be all, waiting or category." };
  const category = typeof b.category === "string" ? b.category.trim().slice(0, 16) : undefined;
  if (scope === "category" && !category) return { ok: false, error: "category needs a category id." };
  let ids: string[] | undefined;
  if (b.ids !== undefined) {
    if (!Array.isArray(b.ids) || b.ids.length > 200 || b.ids.some((i) => typeof i !== "string" || !DESIGN_ID.test(i))) return { ok: false, error: "ids must be a list of at most 200 design ids." };
    ids = [...new Set(b.ids as string[])];
  }
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.floor(v) : undefined);
  const maxChars = n(b.maxChars);
  const maxItems = n(b.maxItems);
  return { ok: true, sel: { ...(scope ? { scope } : {}), ...(category ? { category } : {}), ...(ids ? { ids } : {}) }, ...(maxChars ? { maxChars } : {}), ...(maxItems ? { maxItems } : {}) };
}

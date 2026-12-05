/**
 * The request of "Copy many for Gemini" (gemini-batch.ts), checked before anything is built. Kept apart and free of
 * imports so the connector's query check (hub-connector.ts, also run in the hub page) does not pull in the prompts.
 * One selection mixes task kinds: design tasks, research (normal and deep) and Gemini code tasks.
 */

/** The kinds of task that go to Gemini in one batch. */
export const BATCH_KINDS = ["design", "research", "deep", "code"] as const;

/** One kind. */
export type BatchKind = (typeof BATCH_KINDS)[number];

/** Which items a "copy many" takes. */
export type BatchScope = "all" | "waiting" | "category";

/** The request of a bulk copy: kinds and a scope, or the exact keys the owner ticked (the keys win). */
export interface BatchSelection {
  scope?: BatchScope;
  /** For `category`: the task category id (`TASK_CATEGORIES`) or `rev` (a design sent back with a note). */
  category?: string;
  /** Only these kinds (default: all). */
  kinds?: readonly BatchKind[];
  /** Item keys (`<kind>:<id>`). */
  ids?: readonly string[];
}

/** A task id inside a key (what a task id, a research number or a `rev-` id looks like). */
export const BATCH_ID = /^[\w-]{1,64}$/;

/** An item key: `<kind>:<id>` (ids of different kinds may look alike). */
export const BATCH_KEY = /^(?:design|research|deep|code):[\w-]{1,64}$/;

/**
 * @param kind - The item's kind.
 * @param id - Its id inside the kind.
 * @returns The key.
 */
export function batchKey(kind: BatchKind, id: string): string {
  return `${kind}:${id}`;
}

/**
 * Checks a request body (from the page, the chat tool or the connector) before anything is built.
 *
 * @param x - The parsed JSON.
 * @returns The selection and limits, or an error in words.
 */
export function parseBatchRequest(x: unknown): { ok: true; sel: BatchSelection; maxChars?: number; maxItems?: number } | { ok: false; error: string } {
  const b = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
  const scope = b.scope === undefined ? undefined : (["all", "waiting", "category"] as const).find((s) => s === b.scope);
  if (b.scope !== undefined && !scope) return { ok: false, error: "scope must be all, waiting or category." };
  const category = typeof b.category === "string" ? b.category.trim().slice(0, 16) : undefined;
  if (scope === "category" && !category) return { ok: false, error: "category needs a category id." };
  let kinds: BatchKind[] | undefined;
  if (b.kinds !== undefined) {
    if (!Array.isArray(b.kinds) || b.kinds.some((k) => !(BATCH_KINDS as readonly unknown[]).includes(k))) return { ok: false, error: `kinds must be a list of ${BATCH_KINDS.join(", ")}.` };
    kinds = [...new Set(b.kinds as BatchKind[])];
  }
  let ids: string[] | undefined;
  if (b.ids !== undefined) {
    if (!Array.isArray(b.ids) || b.ids.length > 200 || b.ids.some((i) => typeof i !== "string" || !BATCH_KEY.test(i))) return { ok: false, error: "ids must be a list of at most 200 item keys (<kind>:<id>)." };
    ids = [...new Set(b.ids as string[])];
  }
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.floor(v) : undefined);
  const maxChars = n(b.maxChars);
  const maxItems = n(b.maxItems);
  return { ok: true, sel: { ...(scope ? { scope } : {}), ...(category ? { category } : {}), ...(kinds?.length ? { kinds } : {}), ...(ids ? { ids } : {}) }, ...(maxChars ? { maxChars } : {}), ...(maxItems ? { maxItems } : {}) };
}

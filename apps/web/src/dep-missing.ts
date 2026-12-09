/**
 * "A feature needs an optional part that is not installed" as the pages see it (docs/HANDOFF.md "Core stays light"). The
 * server answers 424 with `code: "KESHER_DEP_MISSING"` and the installable's id; the api client reports it here and
 * the host (DepMissingHost.tsx) shows the one-tap Install card, on the computer and on the phone alike.
 */

/** The code the server sends (packages/core/src/lazy-deps.ts). */
export const DEP_MISSING_CODE = "KESHER_DEP_MISSING";

type Listener = (id: string) => void;
const listeners = new Set<Listener>();

/**
 * A page or the api client found that a part is missing.
 *
 * @param id - The installable's id (`dep-docx`…). Anything that is not a plain id is ignored.
 */
export function reportMissingDep(id: unknown): void {
  if (typeof id !== "string" || !/^dep-[\w-]+$/.test(id)) return;
  for (const l of listeners) l(id);
}

/**
 * @param fn - Called with the installable's id for every report.
 * @returns A function that stops listening.
 */
export function onMissingDep(fn: Listener): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/**
 * What the card shows for an install, from the server's view of it.
 *
 * @param v - The view (`ready`, `busy`, `error`).
 * @param starting - The button was just pressed and the server has not answered yet.
 * @returns "ready", "installing", "failed" or "idle".
 */
export function depCardState(v: { ready: boolean; busy: boolean; error?: string } | null, starting: boolean): "ready" | "installing" | "failed" | "idle" {
  if (v?.ready) return "ready";
  if (starting || v?.busy) return "installing";
  return v?.error ? "failed" : "idle";
}

/**
 * @param progress - 0 to 1 (undefined before the first byte).
 * @returns Whole percent, 0 to 100.
 */
export function depPercent(progress: number | undefined): number {
  return Math.max(0, Math.min(100, Math.round((progress ?? 0) * 100)));
}

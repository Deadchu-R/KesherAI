/**
 * Groups of the two editable-list pages (REDESIGN_PLAN, colour-coded pages): personas by what they can do, prompts by
 * how they take input. Neither has a category of its own, so the group is derived from the item. Pure, so it can be
 * tested without a browser. The group ids are also hues in category-hue.ts.
 */

/** Persona groups in display order: usable as an agent, bound to a knowledge base, plain instructions. */
export const PERSONA_KINDS = ["agent", "knowledge", "chat"] as const;
export type PersonaKind = (typeof PERSONA_KINDS)[number];

/** Prompt groups in display order: asks for fields first, takes the text after the command, fixed text. */
export const PROMPT_KINDS = ["form", "input", "fixed"] as const;
export type PromptKind = (typeof PROMPT_KINDS)[number];

/**
 * The group of a persona.
 *
 * @param p - The part of a persona that decides its group.
 * @returns `agent` when it says when to hand it work, else `knowledge` when it has a knowledge base, else `chat`.
 */
export function personaKind(p: { agentWhen?: string | undefined; knowledge?: string | undefined }): PersonaKind {
  if (p.agentWhen?.trim()) return "agent";
  return p.knowledge?.trim() ? "knowledge" : "chat";
}

/**
 * The group of a prompt.
 *
 * @param p - The prompt's text.
 * @returns `form` when it has a `{{field}}` other than `{{input}}`, `input` when it only has `{{input}}`, else `fixed`.
 */
export function promptKind(p: { text: string }): PromptKind {
  const fields = [...p.text.matchAll(/\{\{\s*([^}|]*?)\s*(?:\||\}\})/g)].map((m) => m[1]);
  if (fields.some((f) => f !== "input")) return "form";
  return p.text.includes("{{input}}") ? "input" : "fixed";
}

/**
 * Splits items into the non-empty groups, in the given order, keeping each item's own order inside.
 *
 * @param items - Every item.
 * @param order - The group ids in display order.
 * @param kindOf - Gives an item's group.
 * @param only - One group to keep, or `all`.
 * @returns The groups that have at least one item.
 */
export function groupByKind<T, K extends string>(items: readonly T[], order: readonly K[], kindOf: (item: T) => K, only: K | "all" = "all"): Array<{ kind: K; items: T[] }> {
  return order.filter((k) => only === "all" || only === k)
    .map((kind) => ({ kind, items: items.filter((i) => kindOf(i) === kind) }))
    .filter((g) => g.items.length > 0);
}

/**
 * The research card's "Move to deep research" / "Move to regular research" button (Tasks › Research and Deep Research,
 * also inside the chat panel). Pure, so it is tested without the page.
 */

/** The fields of a prompt that decide whether and how it can change mode. */
export interface DeepToggleItem {
  kind: "research" | "plan";
  status: string;
  deep?: boolean;
}

/**
 * Whether a card shows the move button: a research prompt that was not sent to Gemini yet (the server refuses the rest).
 *
 * @param p - The prompt.
 */
export function canMoveDeep(p: DeepToggleItem): boolean {
  return p.kind === "research" && p.status === "not-sent";
}

/**
 * The button's text: the move target, not the current mode.
 *
 * @param p - The prompt.
 * @param he - true for Hebrew.
 */
export function moveDeepLabel(p: Pick<DeepToggleItem, "deep">, he: boolean): string {
  return p.deep ? (he ? "העבר למחקר רגיל" : "Move to regular research") : he ? "העבר למחקר מעמיק" : "Move to deep research";
}

/**
 * The route and body that move a prompt to the other mode.
 *
 * @param id - The prompt's id.
 * @param p - The prompt (its current mode).
 */
export function moveDeepRequest(id: number, p: Pick<DeepToggleItem, "deep">): { path: string; body: { deep: boolean } } {
  return { path: `/api/gemini-reader/prompts/${id}/deep`, body: { deep: !p.deep } };
}

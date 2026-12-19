/**
 * Marks work the user asked for directly when no chat stands behind it (a request from the user's own tools to
 * KesherAI's OpenAI-style endpoint): the by-day rule for the chat model (shared day-model-rule.ts) lets such a load
 * through, while a background job waits for the night. Carried with AsyncLocalStorage, so the mark follows the request
 * through every await down to the engine's load, and nothing else is marked.
 */
import { AsyncLocalStorage } from "node:async_hooks";

const mark = new AsyncLocalStorage<true>();

/**
 * Runs `fn` as the user's own request.
 *
 * @param fn - The work.
 * @returns What `fn` returns.
 */
export function asUser<T>(fn: () => Promise<T>): Promise<T> {
  return mark.run(true, fn);
}

/** @returns Whether the code running now was started by {@link asUser}. */
export function userAsked(): boolean {
  return mark.getStore() === true;
}

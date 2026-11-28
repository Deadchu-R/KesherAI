/**
 * Which Gemini model the inbox's small research tasks run on, and how they move on when one is gone or busy.
 * Google keeps listing retired models (Gemini 2.5 answers 404 "no longer available" since Oct 2026), so a model that
 * answers like that is remembered as gone (model-gone.ts) and the next one is tried.
 */
import { isMarkedGone, isModelGone, markModelGone } from "./model-gone.js";

/** The part of a listed model this file needs (`ModelInfo` of the providers fits). */
export interface ListedModel {
  id: string;
  providerModelId: string;
  category?: string;
}

/** An error that means the model is busy or Google had a hiccup, so the next model may answer. */
const BUSY = /\b(500|502|503|504)\b|UNAVAILABLE|overloaded/i;

/**
 * The models to try, best first: `flash-latest`, the newest numbered Flash, `flash-lite-latest`, the largest Gemma and
 * any other chat model. Image, voice, preview and embedding models and models marked gone are left out.
 *
 * @param models - The provider's list.
 * @param now - The time (tests), for the "gone" marks.
 */
export function geminiResearchOrder<T extends ListedModel>(models: T[], now = Date.now()): T[] {
  const chat = models.filter((m) => m.category === "chat" && !/image|tts|live|preview|exp|embed/i.test(m.providerModelId) && !isMarkedGone(m.id, now));
  const ver = (id: string) => Number(/(?:gemini|gemma)-(\d+(?:\.\d+)?)/.exec(id)?.[1] ?? 0);
  const size = (id: string) => Number(/(\d+)b(?:-|$)/i.exec(id)?.[1] ?? 0);
  const flash = chat.filter((m) => /flash/i.test(m.providerModelId) && !/lite/i.test(m.providerModelId));
  return [
    flash.find((m) => /flash-latest$/i.test(m.providerModelId)),
    [...flash].sort((x, y) => ver(y.providerModelId) - ver(x.providerModelId))[0],
    chat.find((m) => /flash-lite-latest$/i.test(m.providerModelId)),
    [...chat.filter((m) => /gemma/i.test(m.providerModelId))].sort((x, y) => ver(y.providerModelId) - ver(x.providerModelId) || size(y.providerModelId) - size(x.providerModelId))[0],
    chat[0],
  ].filter((m, i, all): m is T => !!m && all.findIndex((x) => x?.id === m.id) === i);
}

/**
 * Runs `attempt` on each model in turn: a busy answer (5xx, overloaded) or a retired model (404 "no longer available",
 * which is also marked gone) moves on to the next; any other error (quota, billing, a bad request) stops at once.
 *
 * @param order - The models, from {@link geminiResearchOrder}.
 * @param attempt - Runs the research on one model.
 * @param aborted - Whether the task was stopped.
 * @throws The last error when every model failed, or the first error that is not busy/gone.
 */
export async function tryGeminiModels<T extends ListedModel, R>(order: T[], attempt: (m: T) => Promise<R>, aborted: () => boolean = () => false): Promise<R> {
  if (!order.length) throw new Error("The Gemini connection lists no chat model.");
  let last: Error | undefined;
  for (const pick of order) {
    try {
      return await attempt(pick);
    } catch (e) {
      last = e as Error;
      const gone = isModelGone(last.message);
      if (gone) markModelGone(pick.id);
      if (aborted() || !(gone || BUSY.test(last.message))) throw last;
    }
  }
  throw last ?? new Error("Gemini is busy.");
}

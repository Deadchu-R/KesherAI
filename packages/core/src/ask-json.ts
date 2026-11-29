import type { AskJson } from "./tool-router.js";

/**
 * One shared way to ask a local model for a JSON answer: the answer is parsed, and when it does not parse, the model is
 * asked once more with the JSON-schema grammar forced (`strict`, see {@link AskJson}) and a short repair note. When
 * the second answer does not parse either, the caller's own fallback takes over (the result is `undefined`).
 * Used by the gate (route, planner, its turn) and the task dispatcher's small model.
 */

/** Added to the system prompt of the one retry. */
export const JSON_REPAIR_NOTE = "Your last answer was not valid JSON. Answer again with only one JSON object that fits the schema: no other text, no code fence.";

/**
 * Parses a model's JSON answer, forgiving a code fence around it (```json … ```) and text around one object.
 *
 * @param text - The model's answer.
 * @returns The parsed value, or `undefined` when it is not JSON.
 */
export function parseJsonAnswer(text: string | undefined): unknown {
  if (typeof text !== "string") return undefined;
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  if (!t) return undefined;
  try {
    return JSON.parse(t);
  } catch {
    // Text around one object ("Here it is: {…}"): take from the first brace to the last one.
    const a = t.indexOf("{");
    const b = t.lastIndexOf("}");
    if (a < 0 || b <= a) return undefined;
    try {
      return JSON.parse(t.slice(a, b + 1));
    } catch {
      return undefined;
    }
  }
}

/**
 * Asks for a JSON answer, with one grammar-forced retry when it does not parse.
 *
 * @param ask - The model call.
 * @param system - The instructions.
 * @param user - The message (data).
 * @param schema - The JSON schema of the answer.
 * @param signal - Stops the call(s); no retry once it fired.
 * @param valid - Optional check of the parsed value (e.g. "has a known route"); a value that fails it counts as broken.
 * @returns The parsed value, or `undefined` when both answers were broken, a call failed or the signal fired.
 */
export async function askJson(ask: AskJson, system: string, user: string, schema: Record<string, unknown>, signal: AbortSignal, valid: (v: unknown) => boolean = () => true): Promise<unknown> {
  const once = async (sys: string, strict: boolean): Promise<{ value: unknown; failed: boolean }> => {
    try {
      const v = parseJsonAnswer(await ask(sys, user, schema, signal, strict ? { strict: true } : undefined));
      return { value: v !== undefined && valid(v) ? v : undefined, failed: false };
    } catch {
      // A failed call (engine down, timeout) is not a broken answer: asking again would only wait longer.
      return { value: undefined, failed: true };
    }
  };
  const first = await once(system, false);
  if (first.value !== undefined || first.failed || signal.aborted) return first.value;
  return (await once(`${system}\n\n${JSON_REPAIR_NOTE}`, true)).value;
}

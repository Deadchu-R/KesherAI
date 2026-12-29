/**
 * How long an answer an OpenAI-style service may be asked for. Without `max_tokens` some services apply a low default
 * of their own, and a thinking model spends all of it thinking (GhostCLI with claude-opus-5-6).
 */

/** A model's limits in tokens; a part a service does not state is absent. */
export interface ModelLimits {
  /** The longest answer, thinking included. */
  output?: number;
  /** Prompt and answer together. */
  context?: number;
}

/** Below this much free context no limit is asked for: the service decides. */
const MIN_ROOM = 1024;
/** Spare tokens for what the prompt estimate misses. */
const MARGIN = 2048;

/** For services whose model list states no answer limit (OpenAI, DeepSeek, Gemini's OpenAI address). First match wins. */
const FALLBACK: ReadonlyArray<[RegExp, ModelLimits]> = [
  // GhostCLI's figures for it, in case its list names them in a way {@link statedLimits} does not read.
  [/^claude-opus-5/, { output: 128_000, context: 256_000 }],
  // Other Claude models a relay serves: without a limit its own, lower default applies and thinking uses all of it.
  [/^claude-(opus|sonnet|haiku|fable)-[45]/, { output: 32_000, context: 200_000 }],
  [/^gpt-5/, { output: 128_000, context: 400_000 }],
  [/^gpt-4\.1/, { output: 32_768, context: 1_047_576 }],
  [/^gpt-4o/, { output: 16_384, context: 128_000 }],
  [/^o[34](-|$)/, { output: 100_000, context: 200_000 }],
  [/^gemini-(2\.5|3)/, { output: 65_536, context: 1_048_576 }],
  [/^deepseek-reasoner/, { output: 64_000, context: 128_000 }],
];

/**
 * The fallback limits of a model, by its name without a `vendor/` prefix.
 *
 * @param model - The provider's model id.
 * @returns The limits, or nothing for a model the table does not know.
 */
export function fallbackLimits(model: string): ModelLimits {
  const name = model.slice(model.lastIndexOf("/") + 1).toLowerCase();
  return FALLBACK.find(([re]) => re.test(name))?.[1] ?? {};
}

/**
 * The limits one `/models` entry states, under the names services use (OpenRouter: `top_provider`, Groq:
 * `context_window` and `max_completion_tokens`, Mistral and vLLM: the context only).
 *
 * @param entry - One item of the list's `data`.
 * @returns What it states.
 */
export function statedLimits(entry: unknown): ModelLimits {
  const e = (entry ?? {}) as Record<string, unknown>;
  const inner = (k: string) => (e[k] ?? {}) as Record<string, unknown>;
  const first = (...values: unknown[]) => values.map(Number).find((n) => Number.isInteger(n) && n > 0);
  const output = first(e.max_output_tokens, e.max_completion_tokens, e.max_output, e.max_output_length, e.output_token_limit, e.outputTokenLimit, inner("top_provider").max_completion_tokens, inner("limit").output, e.max_tokens);
  const context = first(e.context_length, e.context_window, e.context_size, e.max_context_length, e.max_model_len, e.inputTokenLimit, inner("limit").context, inner("top_provider").context_length, e.max_input_tokens);
  return { ...(output ? { output } : {}), ...(context ? { context } : {}) };
}

/**
 * The limit to send: the model's longest answer, but no more than the context has room for after the prompt.
 *
 * @param limits - The model's limits.
 * @param promptChars - The request's text, in characters (about 3 to a token, fewer in Hebrew).
 * @param pictures - Pictures in it.
 * @returns The limit, or undefined to send none.
 */
export function answerLimit(limits: ModelLimits, promptChars: number, pictures = 0): number | undefined {
  if (!limits.output) return undefined;
  if (!limits.context) return limits.output;
  const room = limits.context - Math.ceil(promptChars / 2.5) - pictures * 2000 - MARGIN;
  return room < MIN_ROOM ? undefined : Math.min(limits.output, room);
}

/**
 * The request body to try again when a service refused the answer limit: under the other field name when it asks for
 * that one, else without it.
 *
 * @param status - The HTTP status.
 * @param message - What the service said.
 * @param body - The JSON body that was sent.
 * @returns The new body, or undefined when that was not the refusal.
 */
export function withoutLimit(status: number | undefined, message: string, body: unknown): string | undefined {
  if (![400, 402, 413, 422].includes(status ?? 0) || typeof body !== "string") return undefined;
  if (!/max_(completion_|output_)?tokens|tokens per minute|request too large/i.test(message)) return undefined;
  const { max_tokens, max_completion_tokens, ...rest } = JSON.parse(body) as Record<string, unknown>;
  if (max_tokens !== undefined) return JSON.stringify(/use .{0,3}max_completion_tokens/i.test(message) ? { ...rest, max_completion_tokens: max_tokens } : rest);
  return max_completion_tokens === undefined ? undefined : JSON.stringify(rest);
}

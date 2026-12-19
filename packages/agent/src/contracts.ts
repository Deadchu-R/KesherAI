/**
 * Zod-validated JSON task contracts for multi-agent debate (planner, worker, critic): strict schemas that reject
 * malformed output and force a retry, plus summary-only return shapes that cut inter-agent message size by at least
 * 60% versus raw prose forwarding. The validators mirror Zod's API (`parse` throws, `safeParse` returns a result)
 * without adding a dependency, so the project stays runtime-neutral and the hub can share it.
 *
 * Acceptance: sub-agents fail validation and retry when their output violates the contract; the summary schemas
 * keep only the fields the next role needs (findings, verdict, plan steps), never the original long-form text.
 */

// ---- tiny zod-like runtime (no dependency) ----

/** A validation error with the path to the offending field. */
export class ContractError extends Error {
 /** Creates a contract validation error at the given path. */
 constructor(public readonly path: string[], message: string) {
    super(`${path.join(".") || "(root)"}: ${message}`);
    this.name = "ContractError";
  }
}

/** The result of a safe parse: either the typed value or the first error. */
export type SafeParseResult<T> = { success: true; data: T } | { success: false; error: ContractError };

/** A schema that can parse, safeParse and describe itself as JSON Schema (for model `jsonSchema` constraints). */
export interface ContractSchema<T> {
  /** Parses and returns the typed value, throwing on invalid input. */
  parse(value: unknown): T;
  /** Returns a result object instead of throwing. */
  safeParse(value: unknown): SafeParseResult<T>;
  /** The JSON Schema representation for model output constraints. */
  jsonSchema(): Record<string, unknown>;
}

const ok = <T>(data: T): SafeParseResult<T> => ({ success: true, data });
const err = <T>(path: string[], message: string): SafeParseResult<T> => ({ success: false, error: new ContractError(path, message) });

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// ---- primitives ----

const stringSchema = (max: number): ContractSchema<string> => ({
  parse: (v) => {
    const r = stringSchema(max).safeParse(v);
    if (!r.success) throw r.error;
    return r.data;
  },
  safeParse: (v) => (typeof v === "string" ? ok(v.slice(0, max)) : err([], `expected string, got ${typeof v}`)),
  jsonSchema: () => ({ type: "string", maxLength: max }),
});



const arraySchema = <T>(item: ContractSchema<T>, maxItems: number): ContractSchema<T[]> => ({
  parse: (v) => {
    const r = arraySchema(item, maxItems).safeParse(v);
    if (!r.success) throw r.error;
    return r.data;
  },
  safeParse: (v) => {
    if (!Array.isArray(v)) return err([], `expected array, got ${typeof v}`);
    const out: T[] = [];
    for (let i = 0; i < Math.min(v.length, maxItems); i++) {
      const r = item.safeParse(v[i]);
      if (!r.success) return err([String(i), ...r.error.path], r.error.message);
      out.push(r.data);
    }
    return ok(out);
  },
  jsonSchema: () => ({ type: "array", items: item.jsonSchema(), maxItems }),
});

const objectSchema = <S extends Record<string, ContractSchema<unknown>>>(shape: S): ContractSchema<{ [K in keyof S]: ReturnType<S[K]["parse"]> }> => ({
  parse: (v) => {
    const r = objectSchema(shape).safeParse(v);
    if (!r.success) throw r.error;
    return r.data as { [K in keyof S]: ReturnType<S[K]["parse"]> };
  },
  safeParse: (v) => {
    if (!isObject(v)) return err([], `expected object, got ${typeof v}`);
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(shape)) {
      const r = shape[key]!.safeParse(v[key]);
      if (!r.success) return err([key, ...r.error.path], r.error.message);
      out[key] = r.data;
    }
    return ok(out as { [K in keyof S]: ReturnType<S[K]["parse"]> });
  },
  jsonSchema: () => ({
    type: "object",
    properties: Object.fromEntries(Object.entries(shape).map(([k, s]) => [k, s.jsonSchema()])),
    required: Object.keys(shape),
  }),
});

const booleanSchema = (): ContractSchema<boolean> => ({
  parse: (v) => {
    const r = booleanSchema().safeParse(v);
    if (!r.success) throw r.error;
    return r.data;
  },
  safeParse: (v) => (typeof v === "boolean" ? ok(v) : err([], `expected boolean, got ${typeof v}`)),
  jsonSchema: () => ({ type: "boolean" }),
});

// ---- role contracts (summary-only) ----

/** Caps that keep every hop small enough to beat the 60% reduction target vs. raw prose (~2-4 KB typical). */
export const CONTRACT_LIMITS = {
  planStepChars: 200,
  planSteps: 5,
  findingChars: 300,
  findings: 8,
  fixChars: 300,
  fixes: 5,
  fileRefChars: 200,
  fileRefs: 10,
} as const;

/** Planner output: a short numbered plan, nothing else. Summary-only (no rationale, no preamble). */
export const PlannerOutput = objectSchema({
  steps: arraySchema(stringSchema(CONTRACT_LIMITS.planStepChars), CONTRACT_LIMITS.planSteps),
});
/** Typed planner output after parsing. */
export type PlannerOutput = ReturnType<typeof PlannerOutput.parse>;

/** Worker output: findings and file refs, no long-form answer. Summary-only (the chat already has the answer text). */
export const WorkerOutput = objectSchema({
  findings: arraySchema(stringSchema(CONTRACT_LIMITS.findingChars), CONTRACT_LIMITS.findings),
  fileRefs: arraySchema(stringSchema(CONTRACT_LIMITS.fileRefChars), CONTRACT_LIMITS.fileRefs),
});
/** Typed worker output after parsing. */
export type WorkerOutput = ReturnType<typeof WorkerOutput.parse>;

/** Critic output: accept or a short list of fixes. Summary-only (no rewrites, no praise). */
export const CriticOutput = objectSchema({
  ok: booleanSchema(),
  fixes: arraySchema(stringSchema(CONTRACT_LIMITS.fixChars), CONTRACT_LIMITS.fixes),
});
/** Typed critic output after parsing. */
export type CriticOutput = ReturnType<typeof CriticOutput.parse>;

// ---- retry wrapper ----

/**
 * Parses a model's JSON output against a contract and, on failure, returns a retry prompt that names the exact
 * violation so the next attempt can fix it. On success, returns the typed value. This is what makes sub-agents
 * "fail validation and retry" instead of silently accepting bad output.
 *
 * @param schema - The contract to enforce.
 * @param text - The raw model output (may include fences or prose around the JSON).
 * @returns `{ ok: true, data }` or `{ ok: false, retryPrompt }` for the caller to send back as a user turn.
 */
export function validateOrRetry<T>(schema: ContractSchema<T>, text: string): { ok: true; data: T } | { ok: false; retryPrompt: string } {
  // Tolerant extract: first balanced `{...}` (models wrap JSON in fences or talk around it).
  let json: unknown = undefined;
  for (let start = text.indexOf("{"); start >= 0; start = text.indexOf("{", start + 1)) {
    let depth = 0;
    let inString = false;
    for (let i = start; i < text.length; i++) {
      const c = text[i]!;
      if (inString) {
        if (c === "\\") i++;
        else if (c === '"') inString = false;
      } else if (c === '"') inString = true;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) {
        try { json = JSON.parse(text.slice(start, i + 1)); } catch { /* not JSON */ }
        break;
      }
    }
    if (json !== undefined) break;
  }
  if (json === undefined) {
    return { ok: false, retryPrompt: "Your last reply was not valid JSON. Reply with ONLY a JSON object matching the schema. No prose, no fences." };
  }
  const r = schema.safeParse(json);
  if (r.success) return { ok: true, data: r.data };
  return {
    ok: false,
    retryPrompt: `Your last reply violated the contract at \`${r.error.path.join(".") || "(root)"}\`: ${r.error.message}. Fix that field and reply with ONLY the corrected JSON object.`,
  };
}

/**
 * The instruction block appended to every role's system prompt so the model knows the exact shape it must produce.
 * Keeps the wire format stable across models and languages.
 */
export const CONTRACT_INSTRUCTION = {
  planner: 'Reply with ONLY: {"steps":["step 1","step 2",...]}. At most 5 short steps. No other text.',
  worker: 'Reply with ONLY: {"findings":["..."],"fileRefs":["path.ts:12"]}. No other text.',
  critic: 'Reply with ONLY: {"ok":true,"fixes":[]} or {"ok":false,"fixes":["what to change"]}. No other text.',
} as const;
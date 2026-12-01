/**
 * Typed Niagara user parameters and scalability settings, checked before anything reaches Unreal
 * (research gemini-2026-12-01-niagara, KesherAI#12 task S). Niagara user parameters live on the System, and a system
 * can compile cleanly with a zero or empty default and spawn no particles, so the checks here refuse the values that
 * cause that, with a message the model can act on. Pure functions: no engine call, tested without Unreal.
 */

/** The parameter types the runtime setters (`SetNiagaraVariable*`) cover. */
export const NIAGARA_PARAM_TYPES = ["float", "int", "bool", "vector", "color", "static_mesh", "texture", "object"] as const;
/** One of the supported parameter type names. */
export type NiagaraParamType = (typeof NIAGARA_PARAM_TYPES)[number];

/** A checked parameter, ready for the bridge: the name is Niagara's `User.<Name>`. */
export interface NiagaraParam { name: string; type: NiagaraParamType; value: number | boolean | number[] | string }

/** The result of a check: the cleaned value, or what is wrong. */
export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

const NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
/** An asset path inside the project or the engine's content, with no `..` and no odd characters. */
const ASSET = /^\/(Game|Niagara|Engine)\/(?!(.*\/)?\.\.(\/|$))[\w/ .-]{1,300}$/;
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

/**
 * Checks one user parameter.
 *
 * @param raw - `{name, type, value}` as the model gave it. `name` may carry a leading `User.`.
 */
export function checkNiagaraParam(raw: unknown): Checked<NiagaraParam> {
  if (!raw || typeof raw !== "object") return fail("A parameter is {name, type, value}.");
  const o = raw as Record<string, unknown>;
  const name = typeof o.name === "string" ? o.name.replace(/^User\./, "") : "";
  if (!NAME.test(name)) return fail(`Parameter name "${String(o.name ?? "")}": use letters, digits and _, starting with a letter (up to 64).`);
  const type = o.type;
  if (!NIAGARA_PARAM_TYPES.includes(type as NiagaraParamType)) return fail(`Parameter ${name}: type must be one of ${NIAGARA_PARAM_TYPES.join(", ")}.`);
  const v = o.value;
  switch (type as NiagaraParamType) {
    case "float":
      return finite(v) ? { ok: true, value: { name, type: "float", value: v } } : fail(`Parameter ${name}: value must be a finite number.`);
    case "int":
      return finite(v) && Number.isInteger(v) ? { ok: true, value: { name, type: "int", value: v } } : fail(`Parameter ${name}: value must be a whole number.`);
    case "bool":
      return typeof v === "boolean" ? { ok: true, value: { name, type: "bool", value: v } } : fail(`Parameter ${name}: value must be true or false.`);
    case "vector":
      return Array.isArray(v) && v.length === 3 && v.every(finite) ? { ok: true, value: { name, type: "vector", value: v } } : fail(`Parameter ${name}: a vector is [x, y, z].`);
    case "color":
      // Linear RGBA, 0-1 per channel and above 0 for alpha is not required, but an all-zero colour renders nothing.
      if (!Array.isArray(v) || v.length !== 4 || !v.every(finite)) return fail(`Parameter ${name}: a color is [r, g, b, a] in linear 0-1.`);
      if (v.some((c) => c < 0)) return fail(`Parameter ${name}: color channels cannot be negative.`);
      if (v.every((c) => c === 0)) return fail(`Parameter ${name}: an all-zero color (clear black) draws nothing; give a visible color.`);
      return { ok: true, value: { name, type: "color", value: v } };
    case "static_mesh":
    case "texture":
    case "object":
      return typeof v === "string" && ASSET.test(v.trim()) ? { ok: true, value: { name, type: type as NiagaraParamType, value: v.trim() } } : fail(`Parameter ${name}: value must be an asset path like /Game/Folder/Asset (no "..").`);
  }
}

/** Scalability and culling numbers a phone budget needs. */
export interface NiagaraScalability { cullDistance?: number; maxParticles?: number; significance?: "low" | "medium" | "high"; gpu?: boolean }

/**
 * Checks scalability settings: a positive cull distance (cm), a particle cap of 1 to 100000, a significance word, and
 * the CPU/GPU choice. Unknown keys are refused so a typo does not pass silently.
 *
 * @param raw - The settings object.
 */
export function checkNiagaraScalability(raw: unknown): Checked<NiagaraScalability> {
  if (!raw || typeof raw !== "object") return fail("Scalability is an object, e.g. {cullDistance, maxParticles}.");
  const o = raw as Record<string, unknown>;
  const out: NiagaraScalability = {};
  for (const k of Object.keys(o)) {
    if (!["cullDistance", "maxParticles", "significance", "gpu"].includes(k)) return fail(`Unknown scalability setting "${k}".`);
  }
  if (o.cullDistance !== undefined) { if (!finite(o.cullDistance) || o.cullDistance <= 0 || o.cullDistance > 1_000_000) return fail("cullDistance: a positive number of cm (up to 1,000,000)."); out.cullDistance = o.cullDistance; }
  if (o.maxParticles !== undefined) { if (!finite(o.maxParticles) || !Number.isInteger(o.maxParticles) || o.maxParticles < 1 || o.maxParticles > 100_000) return fail("maxParticles: a whole number from 1 to 100000."); out.maxParticles = o.maxParticles; }
  if (o.significance !== undefined) { if (o.significance !== "low" && o.significance !== "medium" && o.significance !== "high") return fail("significance: low, medium or high."); out.significance = o.significance; }
  if (o.gpu !== undefined) { if (typeof o.gpu !== "boolean") return fail("gpu: true or false."); out.gpu = o.gpu; }
  return { ok: true, value: out };
}

/**
 * Checks a list of parameters for one system: each valid, no two with the same name (case-insensitive, as Niagara
 * treats them), at most 64.
 *
 * @param raw - The list.
 */
export function checkNiagaraParams(raw: unknown): Checked<NiagaraParam[]> {
  if (!Array.isArray(raw) || raw.length === 0) return fail("Give at least one parameter.");
  if (raw.length > 64) return fail("At most 64 parameters per call.");
  const seen = new Set<string>();
  const out: NiagaraParam[] = [];
  for (const r of raw) {
    const c = checkNiagaraParam(r);
    if (!c.ok) return c;
    const key = c.value.name.toLowerCase();
    if (seen.has(key)) return fail(`Parameter ${c.value.name} is given twice.`);
    seen.add(key);
    out.push(c.value);
  }
  return { ok: true, value: out };
}

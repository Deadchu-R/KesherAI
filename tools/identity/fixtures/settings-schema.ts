/**
 * KS-01 (docs/RUST_SPLIT.md): the settings schema of `config.ts` as data for kesherd, and recorded accept and refuse
 * cases. Made-up values only.
 *
 * Writes `settings_schema.json` (read by `kesher-core/src/settings_schema.rs`, so the two sides cannot drift) and
 * `tests/fixtures/settings-schema.jsonl` (every field with values at and beyond its limits, and what zod made of them).
 * `packages/core/src/settings-schema.identity.test.ts` holds both to the TypeScript. A check this walker does not know
 * stops it. Host calls: none.
 *
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/settings-schema.ts`.
 */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { KesherConfigSchema } from "../../../packages/core/src/config.js";
import { writeGolden } from "../golden.mjs";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Node =
  | { t: "object"; p: Array<[string, Node]> }
  | { t: "optional" | "nullable" | "catch"; of: Node }
  | { t: "default" | "prefault"; v: Json; of: Node }
  | { t: "string"; max?: number; re?: string }
  | { t: "number"; int?: true; ge?: number; gt?: number; le?: number; zeroOr?: [number, number] }
  | { t: "boolean" | "any" }
  | { t: "enum" | "literal"; v: Json[] }
  | { t: "union"; of: Node[] }
  | { t: "array"; max?: number; of: Node }
  | { t: "record"; key: Node; of: Node };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Zod = any;

const must = (ok: boolean, what: string) => {
  if (!ok) throw new Error(`the settings schema has something this walker does not know: ${what}`);
};

function describe(schema: Zod): Node {
  const def = schema._zod.def;
  const checks: Zod[] = (def.checks ?? []).map((c: Zod) => c._zod.def);
  const no = () => must(checks.length === 0, `checks on a ${def.type}`);
  switch (def.type) {
    case "object":
      no();
      must(def.catchall === undefined, "a strict or loose object");
      return { t: "object", p: Object.entries(def.shape).map(([k, v]) => [k, describe(v)]) };
    case "optional": {
      no();
      const of = describe(def.innerType);
      must(!["default", "prefault", "catch"].includes(of.t), "optional over a default");
      return { t: "optional", of };
    }
    case "nullable":
      no();
      return { t: "nullable", of: describe(def.innerType) };
    case "catch":
      no();
      must(def.catchValue({ error: { issues: [] }, input: 0 }) === undefined, "a catch with a value");
      return { t: "catch", of: describe(def.innerType) };
    case "default":
    case "prefault":
      no();
      return { t: def.type, v: JSON.parse(JSON.stringify(def.defaultValue)) as Json, of: describe(def.innerType) };
    case "string": {
      must(!def.format && !def.coerce, "a string format");
      const node: Node = { t: "string" };
      for (const c of checks) {
        if (c.check === "max_length") node.max = Math.min(c.maximum, node.max ?? Infinity);
        else {
          must(c.check === "string_format" && c.format === "regex" && c.pattern.flags === "" && node.re === undefined, `string check ${c.check}`);
          node.re = c.pattern.source;
        }
      }
      return node;
    }
    case "number": {
      must(!def.coerce, "a coerced number");
      const node: Node = { t: "number" };
      for (const c of checks) {
        if (c.check === "number_format") {
          must(c.format === "safeint", `number format ${c.format}`);
          node.int = true;
        } else if (c.check === "greater_than") {
          if (c.inclusive) node.ge = Math.max(c.value, node.ge ?? -Infinity);
          else node.gt = c.value;
        } else if (c.check === "less_than") {
          must(c.inclusive, "an exclusive maximum");
          node.le = Math.min(c.value, node.le ?? Infinity);
        } else {
          // The one refinement: `hangMinutes`, "0 or 10-240".
          const fits = (n: number) => !!c.fn(n);
          must(c.check === "custom" && [0, 10, 240].every(fits) && ![-1, 1, 9, 241].some(fits), "a refinement");
          node.zeroOr = [10, 240];
        }
      }
      return node;
    }
    case "boolean":
      no();
      return { t: "boolean" };
    case "unknown":
    case "any":
      no();
      return { t: "any" };
    case "enum":
      no();
      return { t: "enum", v: Object.values(def.entries) as Json[] };
    case "literal":
      no();
      return { t: "literal", v: def.values as Json[] };
    case "union":
      no();
      return { t: "union", of: def.options.map(describe) };
    case "array": {
      const node: Node = { t: "array", of: describe(def.element) };
      for (const c of checks) {
        must(c.check === "max_length", `array check ${c.check}`);
        node.max = c.maximum;
      }
      return node;
    }
    case "record": {
      no();
      const key = describe(def.keyType);
      must(key.t === "string", "a record keyed by other than text");
      return { t: "record", key, of: describe(def.valueType) };
    }
    default:
      must(false, def.type);
      return { t: "any" };
  }
}

/** Texts tried against every pattern, the ones JavaScript and other readers take differently among them. */
const SAMPLES = ["", "a", "00:00", "23:59", "24:00", "23:59\n", "\n23:59", "١٢:٠٠", "א", "é", "a b", "a-b_c", "A.b+c-d_1", "TLV", "tlv", "TLVX", "he", "heb", "hebr", "gemini/x", "gemini/", "gemini/a.b:c-d", "openai/x", "primary", "a/b", "..", "2026-12-29", "2026-1-29", "project:abc:read", "project:abc:edit", "project:abc:own", "project:a c:read", "mcp", "x".repeat(41), "x".repeat(201)];

const absent = (node: Node): boolean => node.t === "optional" || node.t === "default" || node.t === "prefault" || node.t === "catch";

/** The smallest value a node takes. */
function least(node: Node): Json {
  switch (node.t) {
    case "object":
      return Object.fromEntries(node.p.filter(([, n]) => !absent(n)).map(([k, n]) => [k, least(n)]));
    case "optional":
    case "nullable":
    case "catch":
    case "default":
    case "prefault":
      return least(node.of);
    case "string":
      return node.re ? SAMPLES.find((s) => new RegExp(node.re!).test(s))! : "a";
    case "number":
      return node.gt !== undefined ? node.gt + 1 : Math.max(node.ge ?? 0, 0);
    case "boolean":
      return true;
    case "any":
      return 1;
    case "enum":
    case "literal":
      return node.v[0]!;
    case "union":
      return least(node.of[0]!);
    case "array":
      return [];
    case "record":
      return {};
  }
}

/** Values to try at one node: at its limits, beyond them, and of the wrong kind; then the same inside it. */
function tries(node: Node): Json[] {
  const wrong: Json[] = [null, true, 1, "a", [], {}];
  switch (node.t) {
    case "object": {
      const whole = least(node) as Record<string, Json>;
      const inside = node.p.flatMap(([key, child]) => [
        ...tries(child).map((v) => ({ ...whole, [key]: v })),
        ...(absent(child) ? [] : [Object.fromEntries(Object.entries(whole).filter(([k]) => k !== key))]),
      ]);
      return [...wrong, whole, ...inside];
    }
    case "optional":
    case "catch":
    case "default":
    case "prefault":
      return tries(node.of);
    case "nullable":
      return [null, ...tries(node.of)];
    case "string": {
      const sized = node.max === undefined ? [] : ["a".repeat(node.max), "a".repeat(node.max + 1), "😀".repeat(Math.floor(node.max / 2) + 1)];
      return [...wrong, "", ...sized, ...(node.re ? SAMPLES : [])];
    }
    case "number": {
      const limits = [node.ge, node.gt, node.le, ...(node.zeroOr ?? [])].filter((n): n is number => n !== undefined);
      return [...wrong, "1", 0, -1, 1.5, 1e300, 2 ** 53, ...limits.flatMap((n) => [n - 1, n, n + 1, n - 0.5, n + 0.5])];
    }
    case "boolean":
    case "any":
      return [...wrong, false, "true", 0];
    case "enum":
    case "literal":
      return [...wrong, ...node.v, `${String(node.v[0])}x`];
    case "union":
      return node.of.flatMap(tries);
    case "array": {
      const one = least(node.of);
      const sized = node.max === undefined ? [] : [Array<Json>(node.max).fill(one), Array<Json>(node.max + 1).fill(one)];
      return [...wrong, [one], [one, one], ...sized, ...tries(node.of).map((v) => [v])];
    }
    case "record": {
      const one = least(node.of);
      const keys = node.key.t === "string" ? tries(node.key).filter((k): k is string => typeof k === "string") : [];
      return [...wrong, { a: one }, { b: one, a: one, 10: one, 2: one }, ...keys.map((k) => ({ [k]: one })), ...tries(node.of).map((v) => ({ a: v }))];
    }
  }
}

/** A long run of one character is written as `{"$rep": [character, times]}`. */
const short = (v: unknown): unknown => {
  if (typeof v === "string" && v.length > 100) {
    const first = String.fromCodePoint(v.codePointAt(0)!);
    const times = v.length / first.length;
    if (first.repeat(times) === v) return { $rep: [first, times] };
  }
  if (Array.isArray(v)) return v.map(short);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, short(x)]));
  return v;
};

const schema = describe(KesherConfigSchema);
must(schema.t === "object", "the whole file");
const lines: unknown[] = [];
const seen = new Set<string>();
const add = (top: string | null, input: unknown) => {
  // As a file would give it: what JSON cannot hold does not arrive.
  const text = JSON.stringify(input);
  if (seen.has(text)) return;
  seen.add(text);
  const parsed = KesherConfigSchema.safeParse(JSON.parse(text));
  const out = parsed.success ? JSON.stringify(top === null ? parsed.data : (parsed.data as Record<string, unknown>)[top]) : undefined;
  lines.push({ top, in: short(JSON.parse(text)), ok: parsed.success, ...(out === undefined ? {} : { sha: createHash("sha256").update(out).digest("hex").slice(0, 16) }) });
};
add(null, {});
for (const v of [null, true, 1, "a", []]) add(null, v);
for (const [top, node] of (schema as Extract<Node, { t: "object" }>).p) for (const v of tries(node)) add(top, { [top]: v });

const data = process.env.KESHER_GOLDEN_DIR;
const here = fileURLToPath(new URL("../../../apps/kesherd/crates/kesher-core/src/", import.meta.url));
writeFileSync(join(data || here, "settings_schema.json"), `${JSON.stringify(schema)}\n`);
writeGolden("settings-schema", lines);
console.log(`${lines.length} cases`);

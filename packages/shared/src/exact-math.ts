/**
 * Exact arithmetic for the chat's `calculate` tool (WORK_LIST 17 "Exact math tool"): its own parser over BigInt
 * fractions, so 0.1 + 0.2 is 3/10 and a long multiplication keeps every digit. Nothing is run as code.
 */

/** A fraction in lowest terms; the denominator is always positive. */
interface Rat {
  n: bigint;
  d: bigint;
}

/** What {@link calculate} returns. */
export interface ExactResult {
  /** The value as a whole number or a fraction "n/d". For a root that is not exact, the same as `decimal`. */
  exact: string;
  /** The value as a decimal, cut after 30 places. */
  decimal: string;
  /** True when `decimal` is the whole value and no root was rounded. */
  isExact: boolean;
}

const MAX_TEXT = 500;
// About 6000 digits. The tool runs on the server's own thread, and reducing a fraction costs the square of its length.
const MAX_BITS = 20_000;
const MAX_DEPTH = 60;
const PLACES = 30;

const abs = (x: bigint): bigint => (x < 0n ? -x : x);
/** Euclid as a loop: two long numbers take tens of thousands of steps, too deep for recursion. */
const gcd = (a: bigint, b: bigint): bigint => {
  while (b !== 0n) [a, b] = [b, a % b];
  return abs(a);
};
const bits = (x: bigint): number => abs(x).toString(2).length;

function rat(n: bigint, d = 1n): Rat {
  if (d === 0n) throw new Error("Division by zero.");
  if (bits(n) > MAX_BITS || bits(d) > MAX_BITS) throw new Error("The numbers got too large.");
  const g = gcd(n, d) || 1n;
  const s = d < 0n ? -1n : 1n;
  return { n: (s * n) / g, d: (s * d) / g };
}

const add = (a: Rat, b: Rat): Rat => rat(a.n * b.d + b.n * a.d, a.d * b.d);
const neg = (a: Rat): Rat => ({ n: -a.n, d: a.d });
const mul = (a: Rat, b: Rat): Rat => rat(a.n * b.n, a.d * b.d);
const div = (a: Rat, b: Rat): Rat => rat(a.n * b.d, a.d * b.n);
const less = (a: Rat, b: Rat): boolean => a.n * b.d < b.n * a.d;
const floor = (a: Rat): bigint => {
  const q = a.n / a.d;
  return a.n < 0n && a.n % a.d !== 0n ? q - 1n : q;
};

/** The whole part of the square root (Newton's method). */
function isqrt(x: bigint): bigint {
  if (x < 2n) return x;
  let r = 1n << BigInt(Math.ceil(bits(x) / 2));
  for (;;) {
    const next = (r + x / r) >> 1n;
    if (next >= r) return r;
    r = next;
  }
}

function whole(a: Rat, what: string): bigint {
  if (a.d !== 1n) throw new Error(`${what} needs a whole number.`);
  return a.n;
}

function power(base: Rat, exp: Rat): Rat {
  const e = whole(exp, "A power");
  const size = BigInt(Math.max(bits(base.n), bits(base.d)));
  const unit = base.d === 1n && abs(base.n) <= 1n;
  if (!unit && abs(e) * size > BigInt(MAX_BITS)) throw new Error("The numbers got too large.");
  if (unit) {
    if (base.n === 0n && e < 0n) throw new Error("Division by zero.");
    return rat(base.n === -1n && e % 2n !== 0n ? -1n : base.n === 0n && e !== 0n ? 0n : 1n);
  }
  return e < 0n ? rat(base.d ** -e, base.n ** -e) : rat(base.n ** e, base.d ** e);
}

function factorial(a: Rat): Rat {
  const n = whole(a, "A factorial");
  if (n < 0n || n > 1000n) throw new Error("A factorial works from 0 to 1000.");
  let out = 1n;
  for (let i = 2n; i <= n; i++) out *= i;
  return rat(out);
}

function toDecimal(a: Rat): { text: string; whole: boolean } {
  const n = abs(a.n);
  const scaled = (n * 10n ** BigInt(PLACES)) / a.d;
  const cut = (n * 10n ** BigInt(PLACES)) % a.d !== 0n;
  const digits = scaled.toString().padStart(PLACES + 1, "0");
  let frac = digits.slice(-PLACES);
  if (!cut) frac = frac.replace(/0+$/, "");
  const sign = a.n < 0n ? "-" : "";
  return { text: `${sign}${digits.slice(0, -PLACES)}${frac ? `.${frac}` : ""}`, whole: !cut };
}

/**
 * Works out an arithmetic expression exactly.
 *
 * Knows + - * / ^ (whole powers), ! (factorial), % after a number (a hundredth), parentheses, decimals, and the
 * functions sqrt, abs, floor, ceil, round, mod, gcd, lcm, min, max.
 *
 * @param text - The expression, at most 500 characters.
 * @returns The exact value and its decimal form.
 * @throws When the text cannot be read, divides by zero, or the numbers grow past the limit.
 */
export function calculate(text: string): ExactResult {
  if (text.length > MAX_TEXT) throw new Error(`The expression is longer than ${MAX_TEXT} characters.`);
  const src = text.replace(/[×·]/g, "*").replace(/÷/g, "/").replace(/−/g, "-").replace(/\*\*/g, "^");
  const tokens: string[] = [];
  const re = /\s*(?:(\d+(?:\.\d+)?|\.\d+)|([a-z]+)|([-+*/^!%(),]))/iy;
  const end = src.trimEnd().length;
  while (re.lastIndex < end) {
    const at = re.lastIndex;
    const m = re.exec(src);
    if (!m) throw new Error(`Cannot read the expression at "${src.slice(at).trim().slice(0, 20)}".`);
    tokens.push((m[1] ?? m[2] ?? m[3]!).toLowerCase());
  }
  let i = 0;
  let depth = 0;
  let rounded = false;
  const take = (want: string): void => {
    if (tokens[i] !== want) throw new Error(`Expected "${want}".`);
    i++;
  };

  const sqrt = (a: Rat): Rat => {
    if (a.n < 0n) throw new Error("No square root of a negative number.");
    const rn = isqrt(a.n);
    const rd = isqrt(a.d);
    if (rn * rn === a.n && rd * rd === a.d) return rat(rn, rd);
    rounded = true;
    const scale = 10n ** BigInt(PLACES + 5);
    return rat(isqrt((a.n * scale * scale) / a.d), scale);
  };

  const fn = (name: string, args: Rat[]): Rat => {
    const need = (count: number): void => {
      if (args.length !== count) throw new Error(`${name} takes ${count} value${count > 1 ? "s" : ""}.`);
    };
    const [a, b] = args as [Rat, Rat];
    switch (name) {
      case "sqrt":
        need(1);
        return sqrt(a);
      case "abs":
        need(1);
        return rat(abs(a.n), a.d);
      case "floor":
        need(1);
        return rat(floor(a));
      case "ceil":
        need(1);
        return rat(-floor(neg(a)));
      case "round": {
        need(1);
        const r = floor(add(rat(abs(a.n), a.d), rat(1n, 2n)));
        return rat(a.n < 0n ? -r : r);
      }
      case "mod":
        need(2);
        return add(a, neg(mul(b, rat(floor(div(a, b))))));
      case "gcd":
      case "lcm": {
        need(2);
        const x = whole(a, name);
        const y = whole(b, name);
        const g = gcd(x, y);
        return rat(name === "gcd" ? g : g === 0n ? 0n : abs((x / g) * y));
      }
      case "min":
      case "max":
        if (!args.length) throw new Error(`${name} needs a value.`);
        return args.reduce((best, x) => ((name === "min" ? less(x, best) : less(best, x)) ? x : best));
      default:
        throw new Error(`Unknown function "${name}".`);
    }
  };

  const primary = (): Rat => {
    const t = tokens[i++];
    if (t === undefined) throw new Error("The expression ends too early.");
    if (/^[\d.]/.test(t)) {
      const [int = "", frac = ""] = t.split(".");
      return rat(BigInt(`${int}${frac}` || "0"), 10n ** BigInt(frac.length));
    }
    if (t === "(") {
      const v = expr();
      take(")");
      return v;
    }
    if (/^[a-z]+$/.test(t)) {
      take("(");
      const args: Rat[] = [];
      if (tokens[i] !== ")") {
        args.push(expr());
        while (tokens[i] === ",") {
          i++;
          args.push(expr());
        }
      }
      take(")");
      return fn(t, args);
    }
    throw new Error(`Unexpected "${t}".`);
  };
  const postfix = (): Rat => {
    let v = primary();
    while (tokens[i] === "!" || tokens[i] === "%") v = tokens[i++] === "!" ? factorial(v) : div(v, rat(100n));
    return v;
  };
  // A sign binds looser than a power (-2^2 is -4), and a power is read from the right (2^3^2 is 2^9).
  const unary = (): Rat => {
    if (++depth > MAX_DEPTH) throw new Error("The expression is nested too deeply.");
    let v: Rat;
    if (tokens[i] === "-") {
      i++;
      v = neg(unary());
    } else if (tokens[i] === "+") {
      i++;
      v = unary();
    } else {
      v = postfix();
      if (tokens[i] === "^") {
        i++;
        v = power(v, unary());
      }
    }
    depth--;
    return v;
  };
  const term = (): Rat => {
    let v = unary();
    while (tokens[i] === "*" || tokens[i] === "/") v = tokens[i++] === "*" ? mul(v, unary()) : div(v, unary());
    return v;
  };
  const expr = (): Rat => {
    let v = term();
    while (tokens[i] === "+" || tokens[i] === "-") v = tokens[i++] === "+" ? add(v, term()) : add(v, neg(term()));
    return v;
  };

  const value = expr();
  if (i < tokens.length) throw new Error(`Unexpected "${tokens[i]}".`);
  const dec = toDecimal(value);
  const exact = rounded ? dec.text : value.d === 1n ? value.n.toString() : `${value.n}/${value.d}`;
  return { exact, decimal: dec.text, isExact: dec.whole && !rounded };
}

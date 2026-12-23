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

/** A polynomial in the equation's unknown: index = power. A plain number has one item. */
type Poly = Rat[];
/** Equations go up to x squared. */
const MAX_DEGREE = 2;
const TOO_HIGH = `Only equations up to x^${MAX_DEGREE} can be solved.`;

function poly(c: Rat[]): Poly {
  let end = c.length;
  while (end > 1 && c[end - 1]!.n === 0n) end--;
  if (end - 1 > MAX_DEGREE) throw new Error(TOO_HIGH);
  return c.slice(0, end);
}
const num = (a: Rat): Poly => [a];
function constant(a: Poly, what: string): Rat {
  if (a.length > 1) throw new Error(`The unknown cannot be inside ${what}.`);
  return a[0]!;
}
const pAdd = (a: Poly, b: Poly): Poly =>
  poly(Array.from({ length: Math.max(a.length, b.length) }, (_, i) => add(a[i] ?? rat(0n), b[i] ?? rat(0n))));
const pNeg = (a: Poly): Poly => a.map(neg);
function pMul(a: Poly, b: Poly): Poly {
  const out: Rat[] = Array.from({ length: a.length + b.length - 1 }, () => rat(0n));
  a.forEach((x, i) => b.forEach((y, j) => (out[i + j] = add(out[i + j]!, mul(x, y)))));
  return poly(out);
}
function pDiv(a: Poly, b: Poly): Poly {
  const d = constant(b, "a divisor");
  return a.map((x) => div(x, d));
}
function pPower(a: Poly, exp: Poly): Poly {
  const e = constant(exp, "an exponent");
  if (a.length === 1) return num(power(a[0]!, e));
  const times = whole(e, "A power");
  if (times < 0n || times > BigInt(MAX_DEGREE)) throw new Error(TOO_HIGH);
  let out = num(rat(1n));
  for (let i = 0n; i < times; i++) out = pMul(out, a);
  return out;
}

/** The square root of a fraction when it is itself a fraction. */
function exactRoot(a: Rat): Rat | undefined {
  const rn = isqrt(a.n);
  const rd = isqrt(a.d);
  return rn * rn === a.n && rd * rd === a.d ? rat(rn, rd) : undefined;
}

/** The square root cut after {@link PLACES} + 5 places. */
function nearRoot(a: Rat): Rat {
  const scale = 10n ** BigInt(PLACES + 5);
  return rat(isqrt((a.n * scale * scale) / a.d), scale);
}

function exactText(a: Rat): string {
  return a.d === 1n ? a.n.toString() : `${a.n}/${a.d}`;
}

/**
 * Reads an expression into a polynomial. With `unknown`, that letter is the unknown.
 * `rounded` is true when a square root had to be cut.
 */
function read(text: string, unknown?: string): { value: Poly; rounded: boolean } {
  const src = text.replace(/[×·]/g, "*").replace(/÷/g, "/").replace(/−/g, "-").replace(/²/g, "^2").replace(/\*\*/g, "^");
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
    const root = exactRoot(a);
    if (root) return root;
    rounded = true;
    return nearRoot(a);
  };

  const fn = (name: string, values: Poly[]): Rat => {
    const args = values.map((v) => constant(v, name));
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

  const primary = (): Poly => {
    const t = tokens[i++];
    if (t === undefined) throw new Error("The expression ends too early.");
    if (/^[\d.]/.test(t)) {
      const [int = "", frac = ""] = t.split(".");
      return num(rat(BigInt(`${int}${frac}` || "0"), 10n ** BigInt(frac.length)));
    }
    if (t === "(") {
      const v = expr();
      take(")");
      return v;
    }
    if (t === unknown) return [rat(0n), rat(1n)];
    if (/^[a-z]+$/.test(t)) {
      take("(");
      const args: Poly[] = [];
      if (tokens[i] !== ")") {
        args.push(expr());
        while (tokens[i] === ",") {
          i++;
          args.push(expr());
        }
      }
      take(")");
      return num(fn(t, args));
    }
    throw new Error(`Unexpected "${t}".`);
  };
  const postfix = (): Poly => {
    let v = primary();
    while (tokens[i] === "!" || tokens[i] === "%") {
      v = tokens[i++] === "!" ? num(factorial(constant(v, "a factorial"))) : pDiv(v, num(rat(100n)));
    }
    return v;
  };
  // A sign binds looser than a power (-2^2 is -4), and a power is read from the right (2^3^2 is 2^9).
  const unary = (): Poly => {
    if (++depth > MAX_DEPTH) throw new Error("The expression is nested too deeply.");
    let v: Poly;
    if (tokens[i] === "-") {
      i++;
      v = pNeg(unary());
    } else if (tokens[i] === "+") {
      i++;
      v = unary();
    } else {
      v = postfix();
      if (tokens[i] === "^") {
        i++;
        v = pPower(v, unary());
      }
    }
    depth--;
    return v;
  };
  // In an equation "2x" and "3(x+1)" multiply.
  const sideBySide = (): boolean => !!unknown && (tokens[i] === unknown || tokens[i] === "(");
  const term = (): Poly => {
    let v = unary();
    while (tokens[i] === "*" || tokens[i] === "/" || sideBySide()) {
      if (tokens[i] === "/") {
        i++;
        v = pDiv(v, unary());
      } else {
        if (tokens[i] === "*") i++;
        v = pMul(v, unary());
      }
    }
    return v;
  };
  const expr = (): Poly => {
    let v = term();
    while (tokens[i] === "+" || tokens[i] === "-") v = tokens[i++] === "+" ? pAdd(v, term()) : pAdd(v, pNeg(term()));
    return v;
  };

  const value = expr();
  if (i < tokens.length) throw new Error(`Unexpected "${tokens[i]}".`);
  return { value, rounded };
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
  checkLength(text);
  const { value, rounded } = read(text);
  const v = value[0]!;
  const dec = toDecimal(v);
  return { exact: rounded ? dec.text : exactText(v), decimal: dec.text, isExact: dec.whole && !rounded };
}

/** One solution of an equation; `exact` may be a form such as "(1 - sqrt(5))/2". */
export type Root = ExactResult;

/** What {@link solve} returns. */
export interface Solved {
  /** The unknown's letter. */
  unknown: string;
  /** The real solutions, smallest first; empty when there is none. */
  roots: Root[];
  /** True when every value solves it (for example x = x). */
  all: boolean;
}

function root(value: Rat, form?: string): Root {
  const dec = toDecimal(value);
  return { exact: form ?? exactText(value), decimal: dec.text, isExact: !form && dec.whole };
}

/** The real roots of c[2]x^2 + c[1]x + c[0], a square-root form when they are not fractions. */
function quadratic(c: Poly): Root[] {
  // Whole coefficients with no common factor and a positive x^2, so the form is the one written by hand.
  const lcm = c.reduce((m, x) => (m / gcd(m, x.d)) * x.d, 1n);
  let k = c.map((x) => x.n * (lcm / x.d));
  const g = k.reduce((m, x) => gcd(m, x), 0n) * (k[2]! < 0n ? -1n : 1n);
  k = k.map((x) => x / g);
  const [cc, b, a] = k as [bigint, bigint, bigint];
  const disc = b * b - 4n * a * cc;
  if (disc < 0n) return [];
  const den = 2n * a;
  const sq = isqrt(disc);
  if (sq * sq === disc) {
    const low = root(rat(-b - sq, den));
    return sq === 0n ? [low] : [low, root(rat(-b + sq, den))];
  }
  // sqrt(8) is written 2*sqrt(2): take small squares out of the root, then shorten the fraction.
  let out = 1n;
  let inner = disc;
  for (let f = 2n; f <= 1000n && f * f <= inner; f++) {
    while (inner % (f * f) === 0n) {
      inner /= f * f;
      out *= f;
    }
  }
  const short = gcd(gcd(b, out), den);
  const [head, times, under] = [-b / short, out / short, den / short];
  const near = nearRoot(rat(disc));
  return [-1n, 1n].map((s) => {
    const term = `${times === 1n ? "" : `${times}*`}sqrt(${inner})`;
    const top = head === 0n ? `${s < 0n ? "-" : ""}${term}` : `${head} ${s < 0n ? "-" : "+"} ${term}`;
    const form = under === 1n ? top : head === 0n ? `${top}/${under}` : `(${top})/${under}`;
    return root(div(add(rat(-b), mul(rat(s), near)), rat(den)), form);
  });
}

/**
 * Solves an equation with one unknown, up to x^2, exactly.
 *
 * The unknown is any single letter; "2x" and "3(x+1)" multiply. The rest follows {@link calculate}.
 *
 * @param text - "left = right", at most 500 characters.
 * @returns The real solutions.
 * @throws When the text cannot be read, has two unknowns, or goes past x^2.
 */
export function solve(text: string): Solved {
  checkLength(text);
  const sides = text.toLowerCase().split("=");
  if (sides.length !== 2) throw new Error('An equation has one "=".');
  const letters = [...new Set(text.toLowerCase().match(/(?<![a-z])[a-z](?![a-z])/g))];
  if (letters.length !== 1) throw new Error("An equation needs exactly one unknown letter.");
  const unknown = letters[0]!;
  const [left, right] = sides.map((s) => read(s, unknown));
  if (left!.rounded || right!.rounded) throw new Error("A square root that is not exact cannot be inside an equation.");
  const c = pAdd(left!.value, pNeg(right!.value));
  if (c.length === 3) return { unknown, roots: quadratic(c), all: false };
  if (c.length === 2) return { unknown, roots: [root(div(neg(c[0]!), c[1]!))], all: false };
  return { unknown, roots: [], all: c[0]!.n === 0n };
}

function checkLength(text: string): void {
  if (text.length > MAX_TEXT) throw new Error(`The expression is longer than ${MAX_TEXT} characters.`);
}

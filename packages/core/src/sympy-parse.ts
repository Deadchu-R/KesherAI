/**
 * Reads equations for the SymPy part of `calculate` into a plain data tree. The model's text never reaches Python as
 * code: only this parser's tree does, and it can hold nothing but numbers, one-letter unknowns, pi, the operators and
 * the functions listed here.
 */

/** One node: a whole number (digits), an unknown, pi, or an operation on other nodes. */
export type MathNode =
  | ["n", string]
  | ["s", string]
  | ["pi"]
  | ["+" | "*" | "^", MathNode, MathNode]
  | ["f", string, MathNode];

/** The equations (each `left - right`, to be zero) and the unknowns in them. */
export interface MathProblem {
  equations: MathNode[];
  unknowns: string[];
}

const FUNCTIONS = new Set(["sqrt", "abs", "sin", "cos", "tan", "asin", "acos", "atan", "exp", "ln", "log"]);
const MAX_TEXT = 500;
const MAX_EQUATIONS = 6;
const MAX_UNKNOWNS = 6;
const MAX_DEPTH = 60;
const MAX_DIGITS = 30;
/** The largest exponent, also for powers inside powers multiplied together. */
const MAX_POWER = 100;

const int = (n: bigint): MathNode => ["n", String(n)];
const minus = (a: MathNode): MathNode => ["*", int(-1n), a];
const inverse = (a: MathNode): MathNode => ["^", a, int(-1n)];

/** A number written in an exponent (with its sign, or a fraction of two numbers), or undefined for anything else. */
function literal(a: MathNode): number | undefined {
  if (a[0] === "n") return Number(a[1]);
  if (a[0] === "^" && a[2][0] === "n" && a[2][1] === "-1" && a[1][0] === "n") return 1 / Number(a[1][1]);
  if (a[0] !== "*") return undefined;
  const x = literal(a[1]);
  const y = literal(a[2]);
  return x === undefined || y === undefined ? undefined : x * y;
}

const children = (a: MathNode): MathNode[] => (a[0] === "+" || a[0] === "*" || a[0] === "^" ? [a[1], a[2]] : a[0] === "f" ? [a[2]] : []);
const hasUnknown = (a: MathNode): boolean => a[0] === "s" || children(a).some(hasUnknown);

/** Refuses powers whose value would be too large to work out. `outer` is the product of the powers around the node. */
function bounded(a: MathNode, outer: number, inExponent: boolean): void {
  const tooLarge = () => new Error(`Powers go up to ${MAX_POWER}.`);
  if (inExponent && (a[0] === "^" ? a[2][0] !== "n" || a[2][1] !== "-1" : a[0] === "n" && Math.abs(Number(a[1])) > MAX_POWER)) throw tooLarge();
  if (a[0] !== "^") return children(a).forEach((c) => bounded(c, outer, inExponent));
  const [, base, exp] = a;
  let power = outer;
  if (!hasUnknown(exp)) {
    const value = literal(exp);
    if (value === undefined) throw new Error("A power must be a number, a fraction, or hold an unknown.");
    power *= Math.max(1, Math.abs(value));
    if (power > MAX_POWER) throw tooLarge();
  }
  bounded(base, power, inExponent);
  bounded(exp, outer, true);
}

function side(text: string, unknowns: Set<string>): MathNode {
  const tokens = text.match(/\d+(?:\.\d+)?|\.\d+|[A-Za-z]+|\*\*|\S/g) ?? [];
  let at = 0;
  let depth = 0;
  const peek = () => tokens[at] ?? "";
  const take = (want: string) => {
    if (tokens[at++] !== want) throw new Error(`Expected "${want}".`);
  };
  const deeper = <T>(f: () => T): T => {
    if (++depth > MAX_DEPTH) throw new Error("Too many levels of parentheses or signs.");
    const out = f();
    depth--;
    return out;
  };

  const sum = (): MathNode => {
    let a = product();
    while (peek() === "+" || peek() === "-") {
      const sign = tokens[at++];
      const b = product();
      a = ["+", a, sign === "-" ? minus(b) : b];
    }
    return a;
  };
  const product = (): MathNode => {
    let a = signed();
    for (;;) {
      const t = peek();
      if (t === "*" || t === "/") {
        at++;
        const b = signed();
        a = ["*", a, t === "/" ? inverse(b) : b];
      } else if (/^[A-Za-z(]/.test(t)) a = ["*", a, raised()]; // 5x, 2(x + 1)
      else return a;
    }
  };
  const signed = (): MathNode =>
    deeper(() => {
      if (peek() === "+") return at++, signed();
      if (peek() === "-") return at++, minus(signed());
      return raised();
    });
  const raised = (): MathNode => {
    const a = atom();
    if (peek() !== "^" && peek() !== "**") return a;
    at++;
    return ["^", a, signed()];
  };
  const atom = (): MathNode => {
    const t = tokens[at++] ?? "";
    if (/^[\d.]+$/.test(t)) {
      const [whole = "", frac = ""] = t.split(".");
      if (whole.length + frac.length > MAX_DIGITS || !(whole + frac)) throw new Error("A number is too long.");
      const n = int(BigInt(whole + frac));
      return frac ? ["*", n, inverse(int(10n ** BigInt(frac.length)))] : n;
    }
    if (t === "(") {
      const a = deeper(sum);
      take(")");
      return a;
    }
    if (FUNCTIONS.has(t)) {
      take("(");
      const a = deeper(sum);
      take(")");
      return ["f", t === "log" ? "ln" : t, a];
    }
    if (t === "pi") return ["pi"];
    if (/^[A-Za-z]$/.test(t)) {
      unknowns.add(t);
      return ["s", t];
    }
    if (/^[A-Za-z]+$/.test(t)) throw new Error(`Unknown word "${t}": unknowns are one letter each, with * between them.`);
    throw new Error(t ? `Unexpected "${t}".` : "The expression is not complete.");
  };

  const out = sum();
  if (at < tokens.length) throw new Error(`Unexpected "${peek()}".`);
  return out;
}

/**
 * @param text - One equation, or several separated by ";" or new lines.
 * @returns The equations as data, and their unknowns in order of the alphabet.
 */
export function parseProblem(text: string): MathProblem {
  if (text.length > MAX_TEXT) throw new Error("The expression is too long.");
  const lines = text.split(/[;\n]/).filter((l) => l.trim());
  if (!lines.length || lines.length > MAX_EQUATIONS) throw new Error(`Give 1 to ${MAX_EQUATIONS} equations.`);
  const unknowns = new Set<string>();
  const equations = lines.map((line): MathNode => {
    const sides = line.split("=");
    if (sides.length !== 2) throw new Error('Each equation needs one "=".');
    const out: MathNode = ["+", side(sides[0]!, unknowns), minus(side(sides[1]!, unknowns))];
    bounded(out, 1, false);
    return out;
  });
  if (!unknowns.size || unknowns.size > MAX_UNKNOWNS) throw new Error(`Equations need 1 to ${MAX_UNKNOWNS} unknown letters.`);
  return { equations, unknowns: [...unknowns].sort() };
}

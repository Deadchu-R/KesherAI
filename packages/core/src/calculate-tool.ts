/**
 * The chat's `calculate` tool (WORK_LIST 17 "Exact math tool"): the model asks for an exact answer instead of working
 * a sum out in its head. Read only; the expression is parsed, never run as code.
 */
import type { AgentTool } from "@kesher/agent";
import { calculate, solve, type ExactResult } from "@kesher/shared";
import { parseProblem, type MathProblem } from "./sympy-parse.js";
import type { SympyAnswer } from "./sympy.js";

/** The solver for what the built-in one cannot do (sympy.ts). */
export interface AdvancedSolver {
  installed(): boolean;
  solve(problem: MathProblem, signal?: AbortSignal): Promise<SympyAnswer>;
}

const line = (r: ExactResult): string =>
  r.exact === r.decimal ? `${r.isExact ? "" : "≈ "}${r.decimal}` : `${r.exact} ${r.isExact ? "=" : "≈"} ${r.decimal}`;

function solved(equation: string): string {
  const { unknown, roots, all } = solve(equation);
  if (all) return `Every value of ${unknown} solves it.`;
  if (!roots.length) return "No real solution.";
  return roots.map((r) => (!r.isExact && r.exact === r.decimal ? `${unknown} ≈ ${r.decimal}` : `${unknown} = ${line(r)}`)).join("\n");
}

function advancedText({ error, all, solutions }: SympyAnswer): string {
  if (error) throw new Error(error);
  if (all) return "Every value of the unknowns solves it.";
  if (!solutions?.length) return "No solution.";
  const one = (name: string, v: { exact: string; approx?: string }) => `${name} = ${v.exact}${v.approx ? ` ≈ ${v.approx}` : ""}`;
  return solutions.map((s) => Object.entries(s).map(([name, v]) => one(name, v)).join(", ") || "Every value solves it.").join("\n");
}

/** The built-in solver first; SymPy for several equations, several unknowns or higher powers. */
async function equations(text: string, advanced: AdvancedSolver | undefined, signal?: AbortSignal): Promise<string> {
  let why = "";
  if (!/[;\n]/.test(text.trim())) {
    try {
      return solved(text);
    } catch (e) {
      if (!advanced) throw e;
      why = (e as Error).message;
    }
  }
  if (!advanced) return solved(text);
  let problem: MathProblem;
  try {
    problem = parseProblem(text);
  } catch (e) {
    throw why ? new Error(why) : e;
  }
  if (!advanced.installed()) throw new Error('Solving this needs SymPy, an optional download that is not installed: call offer_install with id "sympy".');
  return advancedText(await advanced.solve(problem, signal));
}

/**
 * The tool.
 *
 * @param advanced - Solves what the built-in solver cannot, when given.
 * @returns `calculate` (read only).
 */
export function calculateTools(advanced?: AdvancedSolver): AgentTool[] {
  return [
    {
      risk: "read",
      spec: {
        name: "calculate",
        description: "Exact arithmetic (fractions and big numbers, no rounding errors). Use it for any sum that must be right. Knows + - * / ^ (whole powers), !, % after a number (a hundredth), parentheses, sqrt, abs, floor, ceil, round, mod(a,b), gcd, lcm, min, max. No thousands separators. With an \"=\" it solves an equation with one unknown letter up to x^2 (2x + 3 = 7, x^2 - x - 1 = 0): use it instead of solving by hand." + (advanced ? ' Several equations (separated by ";"), several unknowns (one letter each), higher powers, pi, sin, cos, tan, exp and ln are solved with SymPy, an optional download (x + y = 10; x - y = 4).' : ""),
        inputSchema: { type: "object", properties: { expression: { type: "string", description: "For example (1234.5 * 17) / 3, or x^2 - 5x + 6 = 0" } }, required: ["expression"] },
      },
      async run(input, ctx) {
        try {
          const text = typeof input.expression === "string" ? input.expression : "";
          return { output: text.includes("=") ? await equations(text, advanced, ctx?.signal) : line(calculate(text)) };
        } catch (e) {
          return { output: (e as Error).message, isError: true };
        }
      },
    },
  ];
}

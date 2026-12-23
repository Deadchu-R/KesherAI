/**
 * The chat's `calculate` tool (WORK_LIST 17 "Exact math tool"): the model asks for an exact answer instead of working
 * a sum out in its head. Read only; the expression is parsed, never run as code.
 */
import type { AgentTool } from "@kesher/agent";
import { calculate, solve, type ExactResult } from "@kesher/shared";

const line = (r: ExactResult): string =>
  r.exact === r.decimal ? `${r.isExact ? "" : "≈ "}${r.decimal}` : `${r.exact} ${r.isExact ? "=" : "≈"} ${r.decimal}`;

function solved(equation: string): string {
  const { unknown, roots, all } = solve(equation);
  if (all) return `Every value of ${unknown} solves it.`;
  if (!roots.length) return "No real solution.";
  return roots.map((r) => (!r.isExact && r.exact === r.decimal ? `${unknown} ≈ ${r.decimal}` : `${unknown} = ${line(r)}`)).join("\n");
}

/**
 * The tool.
 *
 * @returns `calculate` (read only).
 */
export function calculateTools(): AgentTool[] {
  return [
    {
      risk: "read",
      spec: {
        name: "calculate",
        description: "Exact arithmetic (fractions and big numbers, no rounding errors). Use it for any sum that must be right. Knows + - * / ^ (whole powers), !, % after a number (a hundredth), parentheses, sqrt, abs, floor, ceil, round, mod(a,b), gcd, lcm, min, max. No thousands separators. With an \"=\" it solves an equation with one unknown letter up to x^2 (2x + 3 = 7, x^2 - x - 1 = 0): use it instead of solving by hand.",
        inputSchema: { type: "object", properties: { expression: { type: "string", description: "For example (1234.5 * 17) / 3, or x^2 - 5x + 6 = 0" } }, required: ["expression"] },
      },
      async run(input) {
        try {
          const text = typeof input.expression === "string" ? input.expression : "";
          return { output: text.includes("=") ? solved(text) : line(calculate(text)) };
        } catch (e) {
          return { output: (e as Error).message, isError: true };
        }
      },
    },
  ];
}

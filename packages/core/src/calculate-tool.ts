/**
 * The chat's `calculate` tool (WORK_LIST 17 "Exact math tool"): the model asks for an exact answer instead of working
 * a sum out in its head. Read only; the expression is parsed, never run as code.
 */
import type { AgentTool } from "@kesher/agent";
import { calculate } from "@kesher/shared";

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
        description: "Exact arithmetic (fractions and big numbers, no rounding errors). Use it for any sum that must be right. Knows + - * / ^ (whole powers), !, % after a number (a hundredth), parentheses, sqrt, abs, floor, ceil, round, mod(a,b), gcd, lcm, min, max. No thousands separators.",
        inputSchema: { type: "object", properties: { expression: { type: "string", description: "For example (1234.5 * 17) / 3" } }, required: ["expression"] },
      },
      async run(input) {
        try {
          const r = calculate(typeof input.expression === "string" ? input.expression : "");
          const same = r.exact === r.decimal;
          return { output: same ? `${r.isExact ? "" : "≈ "}${r.decimal}` : `${r.exact} ${r.isExact ? "=" : "≈"} ${r.decimal}` };
        } catch (e) {
          return { output: (e as Error).message, isError: true };
        }
      },
    },
  ];
}

/**
 * Commands Claude Code's `-p` mode refused (its `permission_denials`) and whether a test ran anyway
 * (r-20261219-83: the run's result names the refused command; no test run means the task is not done).
 */

/** One refused tool call from the `result` line. */
export interface ClaudeDenial {
  tool: string;
  command?: string;
}

/** Reads `permission_denials` of a result line (anything that is not a list of objects is ignored). */
export function denialsOf(v: unknown): ClaudeDenial[] {
  if (!Array.isArray(v)) return [];
  const out: ClaudeDenial[] = [];
  for (const d of v as Array<Record<string, unknown>>) {
    if (!d || typeof d !== "object" || typeof d.tool_name !== "string") continue;
    const input = d.tool_input as { command?: unknown } | undefined;
    out.push({ tool: d.tool_name, ...(typeof input?.command === "string" ? { command: input.command.slice(0, 200) } : {}) });
  }
  return out;
}

/** The sentence for the task's result: which commands were refused. */
export function deniedNote(denied: readonly ClaudeDenial[]): string {
  const list = [...new Set(denied.map((d) => (d.command ? `\`${d.command}\`` : d.tool)))].slice(0, 5);
  return `Claude Code was refused ${denied.length === 1 ? "this command" : "these commands"} (not on Settings › Task inbox › allowed check commands): ${list.join(", ")}.`;
}

/** True when a test command ran that was not refused. */
export function ranTest(steps: ReadonlyArray<{ tool: string; args?: unknown }>, denied: readonly ClaudeDenial[]): boolean {
  const refused = new Set(denied.map((d) => d.command));
  return steps.some((s) => {
    if (s.tool !== "Bash") return false;
    const c = (s.args as { command?: unknown } | undefined)?.command;
    return typeof c === "string" && !refused.has(c) && /\b(test|test:changed|typecheck|--test)\b/.test(c);
  });
}

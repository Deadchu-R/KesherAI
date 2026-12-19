/**
 * Commands a Claude Code run asked for that `-p` refused (not on the allowed list), and whether any test ran.
 * A run whose test command was refused and that ran no test must not end as "done".
 */

/** True when a shell command is one that tests or checks (`pnpm -s test:changed`, `node --test x`, `pnpm -s typecheck`, `lint`). */
export function isTestCommand(command: string): boolean {
  return /\b(test|typecheck|lint)\b|test-changed|--test\b/.test(command);
}

/** True when a step (`Bash` with a command) starts one of the allowed commands and is a test or check command. */
export function testRan(step: { tool: string; args?: unknown }, allowed: readonly string[]): boolean {
  if (step.tool !== "Bash") return false;
  const command = String((step.args as { command?: unknown } | undefined)?.command ?? "").trim();
  return isTestCommand(command) && allowed.some((a) => a.trim() && (command === a.trim() || command.startsWith(`${a.trim()} `)));
}

/**
 * The note for a run that had commands refused: which ones, and (when no test ran) that the task cannot be done.
 *
 * @param denied - The refused commands.
 * @param ranTest - Whether an allowed test or check command ran.
 * @returns Undefined when nothing was refused.
 */
export function refusedNote(denied: readonly string[] | undefined, ranTest: boolean): { text: string; blocksDone: boolean } | undefined {
  if (!denied?.length) return undefined;
  const list = denied.slice(0, 5).map((c) => `\`${c}\``).join(", ");
  const blocksDone = !ranTest && denied.some(isTestCommand);
  return { blocksDone, text: `Refused (not on the allowed command list): ${list}.${blocksDone ? " No test ran, so the task is not done." : ""}` };
}

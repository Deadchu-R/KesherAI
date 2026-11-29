/**
 * Arguments of a slash command that came from a Claude Code plugin (`commands/*.md`): `$ARGUMENTS` is everything the
 * user typed after the command, `$1`..`$9` are its words (a quoted phrase is one word). Pure and shared, so the chat's
 * message box and the server expand a command the same way.
 */

/**
 * Splits typed arguments into words; "double" or 'single' quotes keep a phrase together.
 *
 * @param input - What follows the command.
 * @returns The words, without their quotes.
 */
export function splitCommandArgs(input: string): string[] {
  const out: string[] = [];
  for (const m of input.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) out.push(m[1] ?? m[2] ?? m[3] ?? "");
  return out;
}

/** @returns Whether a command's text uses `$ARGUMENTS` or `$1`..`$9`. */
export function usesCommandArgs(text: string): boolean {
  return /\$ARGUMENTS|\$[1-9](?!\d)/.test(text);
}

/**
 * Fills a command template. Without any placeholder the arguments follow the text, as Claude Code does.
 *
 * @param text - The command's Markdown body.
 * @param input - What the user typed after the command.
 * @returns The message to send.
 */
export function fillCommandArgs(text: string, input: string): string {
  const rest = input.trim();
  if (!usesCommandArgs(text)) return rest ? `${text.trim()}\n\nARGUMENTS: ${rest}` : text.trim();
  const words = splitCommandArgs(rest);
  return text
    .replaceAll("$ARGUMENTS", rest)
    .replace(/\$([1-9])(?!\d)/g, (_, n: string) => words[Number(n) - 1] ?? "")
    .trim();
}

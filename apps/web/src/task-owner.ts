/** Who holds a task on the shared board: the known names in Hebrew and English. */
const WHO: Record<string, [string, string]> = { claude: ["Claude", "Claude"], kesher: ["KesherAI", "KesherAI"], roee: ["אתה", "You"] };

/**
 * The shown name of a task's owner or a note's writer (found 19.12: an owner the page did not know, or none at all,
 * crashed the self-work page with "is not iterable"). An unknown name is shown as it is; a missing one is empty.
 *
 * @param owner - The owner as saved on the board (may be missing or unknown).
 * @returns The Hebrew and English names.
 */
export function ownerNames(owner: string | undefined | null): [string, string] {
  if (typeof owner !== "string" || !owner) return ["", ""];
  return WHO[owner] ?? [owner, owner];
}

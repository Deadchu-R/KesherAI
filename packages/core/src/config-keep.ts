/**
 * Installed users keep their current values when an update changes a default.
 *
 * A saved value already wins over a new default. This covers the settings that are not in the file: ones left unset
 * (their default lives in code) and ones added after the file was last written. To change a default, change it where it
 * is defined and append the old value to {@link KEPT_DEFAULTS}. A new install gets the new default.
 */

/** One default that changed. */
export interface KeptDefault {
  /** The change's number: 1 for the first entry, never lower than the entry before it (one update may share one). */
  since: number;
  /** The setting's place in the config file, e.g. `["engines", "autoInstall"]`. Not inside a list. */
  path: readonly string[];
  /** What an unset setting meant before the change. */
  before: unknown;
}

/** Every changed default, oldest first. Only append: released entries are never edited or removed. */
export const KEPT_DEFAULTS: readonly KeptDefault[] = [
  // Unset now means "detect the project's command" (project-check.ts).
  { since: 1, path: ["taskInbox", "baseCheck"], before: "pnpm -s typecheck && pnpm -s lint" },
  // Careful defaults for a new install (2.2): nothing goes to a training service, merges or loads by day unasked.
  { since: 2, path: ["privacy", "codeToTraining"], before: true },
  { since: 2, path: ["taskInbox", "opencode", "freeTrainingOk"], before: true },
  { since: 2, path: ["taskInbox", "geminiCode", "freeTrainingOk"], before: true },
  { since: 2, path: ["taskInbox", "autonomy", "autoMerge"], before: true },
  { since: 2, path: ["quickAsk", "daytime"], before: true },
  // An unset allowedPaths now takes the project's code folders (project-layout.ts). The list itself stays unset: the
  // hub's code tasks (connector-code.ts codeLimitsOf) refuse a named path while it is.
  { since: 3, path: ["taskInbox", "detectPaths"], before: false },
  // A new install starts in the computer's language. An upgrade keeps the old UI default.
  { since: 4, path: ["onboarding", "keptLocale"], before: "he" },
];

/**
 * Writes the old defaults into an installed user's settings, once per change, and records in `defaultsKept` how far the
 * file is. A new install is only marked as up to date.
 *
 * @param stored - The config file as read, before the schema (changed in place).
 * @param installed - Whether the config file already existed.
 * @param table - The changed defaults.
 * @returns Whether anything changed.
 */
export function keepInstalledValues(stored: Record<string, unknown>, installed: boolean, table: readonly KeptDefault[] = KEPT_DEFAULTS): boolean {
  const done = typeof stored.defaultsKept === "number" ? stored.defaultsKept : 0;
  const latest = table.at(-1)?.since ?? 0;
  if (latest <= done) return false;
  if (installed) {
    for (const entry of table) {
      if (entry.since > done) setIfUnset(stored, entry.path, entry.before);
    }
  }
  stored.defaultsKept = latest;
  return true;
}

function setIfUnset(root: Record<string, unknown>, path: readonly string[], value: unknown): void {
  let at = root;
  for (const key of path.slice(0, -1)) {
    const next = at[key] === undefined ? (at[key] = {}) : at[key];
    // Something else is saved where a group is expected: leave it as the user's file has it.
    if (typeof next !== "object" || next === null || Array.isArray(next)) return;
    at = next as Record<string, unknown>;
  }
  const key = path.at(-1);
  if (key !== undefined && at[key] === undefined) at[key] = structuredClone(value);
}

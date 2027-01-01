/**
 * A task run may remove a temporary folder it made itself: one delete command, alone, naming one folder inside the run's
 * folder that (with everything in it) was created after the run began and holds no links. Everything else stays with the
 * ordinary delete rules (permissions.ts).
 */
import { lstatSync, readdirSync, realpathSync, type Stats } from "node:fs";
import { join, posix, sep, win32 } from "node:path";

/** More entries than this are not looked through, so the delete is not allowed here. */
const MAX_ENTRIES = 5000;
/** A folder name that reads as temporary: `tmp` or `temp` as the name or a part of it. */
const TEMP_NAME = /(^|[-_. ])(tmp|temp)([-_. ]|$)/i;

/** The one target of a plain, lone folder delete in the platform's shell, or undefined. */
function loneDeleteTarget(command: string, windows: boolean): string | undefined {
  if (/[\r\n]/.test(command)) return undefined;
  const words = command.trim().match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
  const quiet = windows ? /^([12]?>nul|2>&1)$/i : /^([12]?>\/dev\/null|2>&1)$/;
  while (words.length && quiet.test(words.at(-1)!)) words.pop();
  const [verb, ...rest] = words;
  if (!verb || !(windows ? /^(rmdir|rd)$/i : /^rm$/).test(verb)) return undefined;
  const flag = windows ? /^\/[sq]$/i : /^-[rRf]+$/;
  let recursive = false;
  while (rest.length && flag.test(rest[0]!)) recursive = (windows ? /s/i : /r/i).test(rest.shift()!) || recursive;
  if (!recursive || rest.length !== 1) return undefined;
  const word = rest[0]!;
  const quoted = (windows ? /^"(.*)"$/ : /^(?:"(.*)"|'(.*)')$/).exec(word);
  const target = quoted ? (quoted[1] ?? quoted[2]!) : word;
  // Only plain path characters: no wildcards, variables, escapes, separators of commands or of arguments.
  if (!(windows ? /^([A-Za-z]:(?=[\\/]))?[\p{L}\p{M}\p{N}_.\-\\/ ]+$/u : /^[\p{L}\p{M}\p{N}_.\-/ ]+$/u).test(target)) return undefined;
  // cmd reads an unquoted `/` as a switch; a rooted path without a drive depends on the current drive.
  if (windows && ((!quoted && target.includes("/")) || /^[\\/]/.test(target))) return undefined;
  return target;
}

/** Whether every entry is a plain file or folder made after `since`. */
function madeSince(path: string, stats: Stats, since: number, seen: { n: number }): boolean {
  if (++seen.n > MAX_ENTRIES || stats.isSymbolicLink() || !(stats.birthtimeMs >= since)) return false;
  if (!stats.isDirectory()) return stats.isFile();
  return readdirSync(path).every((name) => madeSince(join(path, name), lstatSync(join(path, name)), since, seen));
}

/**
 * Whether a command only removes a temporary folder that this run made in its own folder.
 *
 * @param command - The shell command.
 * @param workspace - The run's folder.
 * @param since - When the run began (ms); the folder and all it holds must be newer.
 * @param platform - Whose shell reads the command (cmd on Windows, sh elsewhere).
 */
export function isOwnTempCleanup(command: string, workspace: string, since: number, platform: NodeJS.Platform = process.platform): boolean {
  const windows = platform === "win32";
  const target = loneDeleteTarget(command, windows);
  if (target === undefined) return false;
  const paths = windows ? win32 : posix;
  if (target.split(/[\\/]/).includes("..")) return false;
  const inside = paths.isAbsolute(target) ? paths.relative(workspace, target) : target;
  if (paths.isAbsolute(inside)) return false;
  const parts = inside.split(/[\\/]/).filter((p) => p !== "" && p !== ".");
  // Windows drops a name's trailing dots and spaces, so such a name is not the folder it reads as.
  if (!parts.length || parts.some((p) => p === ".." || /[. ]$/.test(p)) || !TEMP_NAME.test(parts.at(-1)!)) return false;
  try {
    let path = workspace;
    for (const part of parts) {
      path = join(path, part);
      if (lstatSync(path).isSymbolicLink()) return false;
    }
    const stats = lstatSync(path);
    return stats.isDirectory() && realpathSync(path).startsWith(realpathSync(workspace) + sep) && madeSince(path, stats, since, { n: 0 });
  } catch {
    return false;
  }
}

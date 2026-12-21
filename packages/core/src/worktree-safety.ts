import { posix, win32 } from "node:path";

/** Device names Windows refuses as a file or folder name, with or without an extension (`con`, `nul.txt`). */
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/**
 * Whether a single folder name is unusable on Windows (a reserved device name, a trailing dot or space, or a character
 * Windows forbids). Such a name cannot be created or removed there with normal tools.
 *
 * @param name - One path segment (not a whole path).
 */
export function isWindowsUnsafeName(name: string): boolean {
  return !name || WINDOWS_RESERVED.test(name) || /[. ]$/.test(name) || /[<>:"|?*\\/]/.test(name) || [...name].some((c) => c.charCodeAt(0) < 32);
}

/**
 * A path in one comparable form: separators as `/`, `.` and `..` resolved, no trailing slash, the `\\?\` long-path
 * prefix dropped, and lower case when the file system ignores case (Windows, macOS).
 *
 * @param p - An absolute path in either separator style.
 * @param ignoreCase - Fold case (true on Windows).
 */
export function comparablePath(p: string, ignoreCase: boolean): string {
  const unprefixed = p.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, "");
  const win = /^[a-zA-Z]:[\\/]/.test(unprefixed) || unprefixed.startsWith("\\\\");
  const n = (win ? win32.normalize(unprefixed).replace(/\\/g, "/") : posix.normalize(unprefixed)).replace(/\/+$/, "");
  return ignoreCase ? n.toLowerCase() : n;
}

/**
 * Whether `path` is strictly inside one of `roots`, so removing it can never touch the root itself, a sibling, a parent
 * or a drive root. A path that merely starts with the root's text (`/w/root-other`) is not inside it.
 *
 * @param path - The folder about to be removed (absolute).
 * @param roots - The worktree folders it must be inside (absolute).
 * @param ignoreCase - Fold case (true on Windows).
 */
export function isInsideAnyRoot(path: string, roots: string[], ignoreCase: boolean): boolean {
  const p = comparablePath(path, ignoreCase);
  return roots.some((r) => {
    const root = comparablePath(r, ignoreCase);
    return root.length > 0 && p.length > root.length && p.startsWith(`${root}/`);
  });
}

/**
 * Names that differ only by case, which collide on Windows and macOS (`Fix` and `fix`).
 *
 * @param names - Folder or branch names.
 * @returns The groups of two or more names that are the same ignoring case.
 */
export function caseCollisions(names: string[]): string[][] {
  const by = new Map<string, Set<string>>();
  for (const n of names) by.set(n.toLowerCase(), (by.get(n.toLowerCase()) ?? new Set()).add(n));
  return [...by.values()].filter((s) => s.size > 1).map((s) => [...s]);
}

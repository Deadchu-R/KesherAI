/**
 * Opening the file named in a log line (Logs l-03): a compiler error like `Assets/Player.cs(12,5)` or a stack frame
 * like `Source/Game/Weapon.cpp:88` becomes a link that opens the file at that line in the code editor on this computer.
 *
 * The page only sends the text it found in a line, so everything is checked here: a relative path is looked for under
 * the game projects found on this computer, a path must end up inside the home folder or a project, never a key or
 * password file, never a link that leads outside, and it must be a text-sized regular file.
 */
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { isInside, SECRET_NAME } from "./log-reader.js";

/** The longest file text accepted, and the biggest file opened (a source file, not a log or a binary). */
const MAX_REF = 500;
const MAX_FILE_BYTES = 20 * 1024 * 1024;

/**
 * Finds the real file a log line names.
 *
 * @param file - The path as written in the line (absolute, or relative to a project; either slash).
 * @param roots - The game projects' folders, where a relative path is looked for.
 * @param home - The user's home folder (an absolute path must be inside it or inside a project).
 * @param platform - The system (default this one).
 * @returns The real path (links resolved).
 * @throws Error saying why it cannot be opened (the text is safe to show).
 */
export async function resolveLogFile(file: string, roots: readonly string[], home: string, platform: NodeJS.Platform = process.platform): Promise<string> {
  const p = platform === "win32" ? path.win32 : path.posix;
  const text = file.trim();
  if (!text || text.length > MAX_REF || text.includes("\0") || text.startsWith("-")) throw new Error("No such file.");
  const clean = platform === "win32" ? text : text.replaceAll("\\", "/");
  if (clean.split(/[\\/]/).includes("..")) throw new Error("No such file.");
  const candidates = p.isAbsolute(clean) ? [clean] : roots.map((r) => p.join(r, clean));
  const realHome = await realpath(home).catch(() => home);
  const realRoots = await Promise.all(roots.map((r) => realpath(r).catch(() => r)));
  for (const c of candidates) {
    const real = await realpath(c).catch(() => undefined);
    if (!real) continue;
    if (![realHome, ...realRoots].some((r) => isInside(r, real, platform))) continue;
    if (SECRET_NAME.test(p.basename(real))) throw new Error("This looks like a key or password file; it is never opened.");
    const st = await stat(real).catch(() => undefined);
    if (st?.isFile() && st.size <= MAX_FILE_BYTES) return real;
  }
  throw new Error("That file is not on this computer (or not in your home folder or a game project).");
}

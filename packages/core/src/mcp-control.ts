import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";

/** Header an external MCP client sends to attach to the live UI (`--connect`); without it the client runs headless. */
export const CONTROL_HEADER = "x-kesher-control";

/** The token of this run: only a client that read `control/current.port` (same user, same computer) knows it. */
export const CONTROL_TOKEN = randomBytes(24).toString("base64url");

/**
 * Writes `<root>/control/current.port` (port and token) so a local `--connect` client can find the live app.
 * Does nothing (and removes an old file) while `liveAttach` is off.
 *
 * @param root - Data folder root.
 * @param port - The local server's port.
 * @param liveAttach - `mcpServer.liveAttach`.
 * @returns The file written, or undefined.
 */
export async function writeControlPort(root: string, port: number, liveAttach: boolean): Promise<string | undefined> {
  const dir = join(root, "control");
  const file = join(dir, "current.port");
  if (!liveAttach) {
    await rm(file, { force: true });
    return undefined;
  }
  await mkdir(dir, { recursive: true });
  await writeFile(file, JSON.stringify({ port, token: CONTROL_TOKEN, pid: process.pid }), { mode: 0o600 });
  return file;
}

/**
 * Whether a request may attach to the live UI: the toggle is on and the token matches.
 *
 * @param liveAttach - `mcpServer.liveAttach`.
 * @param header - Value of the control header (undefined = headless client).
 * @returns "headless" (no header), "live", or "denied".
 */
export function attachMode(liveAttach: boolean, header: string | string[] | undefined): "headless" | "live" | "denied" {
  if (header === undefined) return "headless";
  if (!liveAttach || typeof header !== "string") return "denied";
  const a = Buffer.from(header);
  const b = Buffer.from(CONTROL_TOKEN);
  return a.length === b.length && timingSafeEqual(a, b) ? "live" : "denied";
}

/** Folders under the home folder that headless clients never reach. */
const SECRET_DIRS = [".ssh", ".gnupg", ".aws", ".kube", ".docker"];

/**
 * `--allow-path` sandbox: a path is allowed only inside one of the allowed folders, and never a secret
 * (`~/.ssh` and friends, `.env*` files, keys).
 *
 * @param path - Path a headless client wants to touch.
 * @param allowed - The `--allow-path` folders.
 * @param home - Home folder (tests).
 * @returns Whether access is allowed.
 */
export function pathAllowed(path: string, allowed: string[], home = homedir()): boolean {
  const full = resolve(path);
  const name = basename(full).toLowerCase();
  if (name === ".env" || name.startsWith(".env.") || name.endsWith(".pem") || name.endsWith(".key")) return false;
  if (SECRET_DIRS.some((d) => inside(join(home, d), full))) return false;
  return allowed.some((a) => inside(a, full));
}

function inside(dir: string, full: string): boolean {
  const rel = relative(resolve(dir), full);
  return rel === "" || (!rel.startsWith(".." + sep) && rel !== ".." && !isAbsolute(rel));
}

/**
 * The Godot bridge's handshake (r-20261130-28): the addon connects to KesherAI on 127.0.0.1 (no port opens to the
 * network, the editor dials out), and both sides prove they know a token made for this KesherAI session before any
 * command runs. Without it, any program on the computer could pose as KesherAI on the bridge's port and have the
 * editor run scripts, or pose as the editor.
 *
 * The token (32 random bytes, hex) is written when KesherAI starts to a file only this user can read, in the user's
 * data folder as Godot's `OS.get_data_dir()` sees it: `<data dir>/KesherAI/godot_bridge_token`. The addon reads it on
 * each connection, so a new session's token is picked up without changing the project.
 *
 * 1. Addon → `{ event: "hello", nonce, auth }`: `nonce` is 32 random hex bytes, `auth = HMAC-SHA256(token, "godot-hello:" + nonce)`.
 * 2. KesherAI checks `auth` (constant time); wrong or missing → the socket is closed (4001). Right →
 *    `{ event: "welcome", proof }`, `proof = HMAC-SHA256(token, "kesher-welcome:" + nonce)`.
 * 3. The addon runs commands only after it checked `proof`; KesherAI sends none before step 2.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** The token file's name under `<data dir>/KesherAI/`. */
export const GODOT_TOKEN_FILE = "godot_bridge_token";

/**
 * The user data folder as Godot's `OS.get_data_dir()` gives it: `%APPDATA%` on Windows, `~/Library/Application
 * Support` on macOS, `$XDG_DATA_HOME` or `~/.local/share` elsewhere.
 *
 * @param platform - `process.platform`.
 * @param env - The environment.
 * @param home - The home folder.
 * @returns The folder.
 */
export function godotDataDir(platform: string, env: Record<string, string | undefined>, home: string): string {
  if (platform === "win32") return env.APPDATA || join(home, "AppData", "Roaming");
  if (platform === "darwin") return join(home, "Library", "Application Support");
  return env.XDG_DATA_HOME || join(home, ".local", "share");
}

/** The token file's full path. */
export function godotTokenPath(platform: string, env: Record<string, string | undefined>, home: string): string {
  return join(godotDataDir(platform, env, home), "KesherAI", GODOT_TOKEN_FILE);
}

/**
 * Makes this session's token and writes it (owner read/write only where the system has such modes).
 *
 * @param path - Where ({@link godotTokenPath}).
 * @returns The token.
 */
export async function writeGodotToken(path: string): Promise<string> {
  const token = randomBytes(32).toString("hex");
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, token, { mode: 0o600 });
  await chmod(path, 0o600).catch(() => undefined);
  return token;
}

const hmac = (token: string, text: string) => createHmac("sha256", Buffer.from(token, "utf8")).update(text, "utf8").digest("hex");

/** The addon's proof for a nonce (what the addon computes; here for tests and the check). */
export const helloAuth = (token: string, nonce: string): string => hmac(token, `godot-hello:${nonce}`);
/** KesherAI's answer for a nonce, which the addon checks before it runs anything. */
export const welcomeProof = (token: string, nonce: string): string => hmac(token, `kesher-welcome:${nonce}`);

/**
 * Checks the addon's hello: a nonce of 64 hex characters and the right HMAC, compared in constant time.
 *
 * @param token - This session's token.
 * @param nonce - The hello's nonce.
 * @param auth - The hello's auth.
 * @returns Whether it is right.
 */
export function checkHello(token: string, nonce: unknown, auth: unknown): boolean {
  if (!token || typeof nonce !== "string" || !/^[0-9a-f]{64}$/.test(nonce) || typeof auth !== "string" || !/^[0-9a-f]{64}$/.test(auth)) return false;
  return timingSafeEqual(Buffer.from(helloAuth(token, nonce), "hex"), Buffer.from(auth, "hex"));
}

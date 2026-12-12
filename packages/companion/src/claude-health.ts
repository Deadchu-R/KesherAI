/**
 * Claude CLI health: is it installed, which version, and is the user signed in? Only Claude Code's own answers —
 * `claude --version` and `claude auth status --json` — never the token and never anything under `~/.claude`, with the
 * same environment rules as the chat runner (claude-cli.ts): the API-key variables dropped, `CLAUDE_CONFIG_DIR` never
 * set. It mirrors core's `checkClaude` (packages/core/src/claude-exec.ts), because the Companion runs on Node's
 * built-ins only. The Companion runs this in the background and caches the result, so reading the status never waits
 * for it; the cache is refreshed at start and every 10 minutes.
 */
import { execFile } from "node:child_process";
import { DROP_ENV } from "./claude-cli.js";
import type { ClaudeCliHealth } from "./types.js";

/** How one call answers: its exit code and everything it wrote (stdout and stderr together). */
export type RunOut = (args: string[]) => Promise<{ code: number; out: string }>;

/**
 * Checks the install and the login once, like core's `checkClaude`. The login is Claude Code's own view of it (its
 * `auth status --json`), and an answer that cannot be read leaves `signedIn` out rather than being guessed.
 *
 * @param bin - The program's name (`claude`, `claude.exe` or `KESHER_CLAUDE_BIN`).
 * @param run - How to run it; tests give a fake, the default runs the real program.
 * @returns What the CLI said: `installed: false` when it is missing or silent, and `signedIn` only when its answer
 *   could be read (unknown is left out, never guessed).
 */
export async function claudeHealth(bin: string, run?: RunOut): Promise<ClaudeCliHealth> {
  const doRun = run ?? execRun(bin);
  const v = await doRun(["--version"]).catch(() => ({ code: -1, out: "" }));
  const version = /\d+\.\d+\.\d+/.exec(v.out)?.[0];
  if (v.code !== 0 || !version) return { installed: false };
  const a = await doRun(["auth", "status", "--json"]).catch(() => ({ code: -1, out: "" }));
  try {
    const j = JSON.parse(a.out.slice(a.out.indexOf("{"))) as Record<string, unknown>;
    const method = String(j.authMethod ?? "");
    const account: ClaudeCliHealth["account"] = j.loggedIn !== true || method === "none" ? "none" : /api.?key/i.test(method) ? "api-key" : "subscription";
    const plan = typeof j.subscriptionType === "string" ? j.subscriptionType : undefined;
    return { installed: true, version, signedIn: j.loggedIn === true, account, ...(plan ? { plan } : {}) };
  } catch {
    return { installed: true, version };
  }
}

/**
 * Runs the program once with these arguments (no shell), for {@link claudeHealth}: the Companion's environment
 * without the API-key variables, so a stray key is never counted as a sign-in.
 *
 * @param bin - The program's name.
 * @returns A runner answering with the exit code and everything written (20 s timeout, a hanging CLI ends as an error).
 */
export const execRun = (bin: string): RunOut =>
  (args) =>
    new Promise((resolve) => {
      const env: NodeJS.ProcessEnv = { ...process.env };
      for (const k of DROP_ENV) delete env[k];
      execFile(bin, args, { env, timeout: 20_000, windowsHide: true, maxBuffer: 1 << 20 }, (e, out, err) => {
        resolve({ code: e ? (typeof (e as { code?: unknown }).code === "number" ? ((e as { code: number }).code) : -1) : 0, out: `${out ?? ""}${err ?? ""}` });
      });
    });

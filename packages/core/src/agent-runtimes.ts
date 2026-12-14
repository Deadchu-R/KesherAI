import { homedir } from "node:os";
import { claudeEnv, claudeOnce, fileExists, findClaude, runClaude } from "./claude-exec.js";
import { codexEnv, findCodex, runCodex } from "./codex-exec.js";

/** Local runtime adapters share discovery and environment handling with the work runners. */
export const agentRuntimes = [
  { name: "Codex CLI", find: findCodex, env: codexEnv, run: runCodex },
  { name: "Claude Code", find: findClaude, env: claudeEnv, run: runClaude },
] as const;

/**
 * Report local launch paths and versions without contacting the server or checking sign-in.
 * @param host - Host search locations and file lookup.
 * @param once - Shell-free command runner for each installed CLI.
 */
export async function agentStatus(
  host: Parameters<typeof findCodex>[0] = { platform: process.platform, env: process.env, home: homedir(), exists: fileExists },
  once = claudeOnce,
): Promise<string> {
  const lines = await Promise.all(agentRuntimes.map(async (runtime) => {
    const cli = runtime.find(host);
    if (!cli) return `${runtime.name}: not found`;
    const path = cli.pre[0] ?? cli.program;
    const result = await once(cli, runtime.env(host.env), 5000)(["--version"]).catch(() => undefined);
    const version = result?.code === 0 && result.out.match(/\b\d+\.\d+\.\d+(?:[-+][\w.+-]+)?/)?.[0];
    return `${runtime.name}: ${path} (${version || "version unavailable"})`;
  }));
  return lines.join("\n");
}

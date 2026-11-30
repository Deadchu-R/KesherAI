// The environment KesherAI gives programs that come from others (plugins, desktop extensions, Claude Code plugin hooks
// and their MCP servers): only what a program needs to run, never KesherAI's own keys.
//
// Research 30.11 (docs/research/gemini/gemini-2026-11-30-claude-mcpb-desktop-extensions.md, "Environment Variable &
// Secret Exfiltration"): a child started with the whole environment gets every API key, cloud credential and agent
// socket the user has, even when it declared one setting. Programs the user added by hand keep the full environment
// (they are the user's own, like in Claude Desktop's config); this is for the ones that arrive in a package.

/** Names a program needs to find itself, its runtime and the usual folders, on Windows, macOS and Linux. */
const KEEP = /^(PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES|PROGRAMFILES\(X86\)|COMMONPROGRAMFILES|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|OS|LANG|LANGUAGE|LC_ALL|LC_CTYPE|TZ|TERM|SHELL|USER|LOGNAME|XDG_RUNTIME_DIR|XDG_CONFIG_HOME|XDG_DATA_HOME|XDG_CACHE_HOME)$/i;

/**
 * The part of an environment a third-party program may see.
 *
 * @param from - The environment to take from (KesherAI's own, or the login shell's when it was read).
 * @param extra - The values the package declared (its settings, `CLAUDE_PLUGIN_ROOT` …); they win over `from`.
 * @returns A new environment with only the allowed names from `from`, plus `extra`.
 */
export function childEnv(from: NodeJS.ProcessEnv, extra: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(from)) if (v !== undefined && KEEP.test(k)) out[k] = v;
  return { ...out, ...extra };
}

/**
 * How to start a Node program without asking the user to install Node: inside the Electron app, its own binary with
 * `ELECTRON_RUN_AS_NODE=1` (like Claude Desktop runs `"type": "node"` extensions); elsewhere the `node` on PATH.
 *
 * @param command - The command the package asked for.
 * @param env - The environment the program gets (changed in place when the built-in Node is used).
 * @returns The command to run.
 */
export function builtInNode(command: string, env: Record<string, string>): string {
  if (command !== "node" || !process.versions.electron) return command;
  env.ELECTRON_RUN_AS_NODE = "1";
  return process.execPath;
}

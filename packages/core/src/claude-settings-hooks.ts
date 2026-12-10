/**
 * Import of the hooks in Claude Code's own settings file (`~/.claude/settings.json`), only when the user asks for it on
 * the "Import from Claude" page and confirms the list.
 *
 * Safety:
 * - The settings file is only READ, never written or touched, and only its `hooks` key is looked at (its environment,
 *   permissions and key helper are never read into anything).
 * - The page gets a masked preview. A command that holds what looks like a secret (a key, token or password written into
 *   it) is shown masked and is NOT imported: the user moves the secret to an environment variable first.
 * - Nothing here runs a hook. The chosen hooks are saved as one ordinary plugin (`claude-settings-hooks`) in KesherAI's
 *   plugin store, so they follow the same rule as every plugin hook: they do not run until the user approves those exact
 *   commands on Connections, they run in the OS sandbox where there is one, and a change asks again.
 * - Nothing is logged.
 */
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { PluginError, type ClaudePluginStore } from "./claude-plugin-store.js";
import { HOOK_DEFAULT_MS, HOOK_EVENTS, PROMPT_HOOK_EVENTS } from "./plugin-hooks.js";

/** The plugin the imported hooks live in. */
export const SETTINGS_HOOKS_PLUGIN = "claude-settings-hooks";

/** What the page shows for one hook (the command is masked; the full text never leaves the computer). */
export interface HookPreview {
  /** `hook:` + a short hash of event, matcher and command, so it is found again at import. */
  id: string;
  event: string;
  matcher?: string;
  /** The command with secrets masked, at most 1000 characters. */
  preview: string;
  timeoutSec: number;
  /** `prompt`: a question for the local model (Claude Code's prompt hook); absent: a shell command. */
  type?: "prompt";
  /** KesherAI runs this event. */
  supported: boolean;
  /** The command holds what looks like a secret: shown masked, not importable. */
  secret: boolean;
  /** Already in the plugin. */
  have: boolean;
}

/** One hook as read from the file (the command is whole here and stays in this module). */
interface RawHook {
  id: string;
  event: string;
  matcher?: string;
  /** The shell command; for a prompt hook, its prompt. */
  command: string;
  type?: "prompt";
  timeoutMs: number;
}

/** What the import needs. */
export interface SettingsHooksDeps {
  plugins: Pick<ClaudePluginStore, "list" | "installFolder">;
  /** A folder KesherAI may write temporary files in. */
  workDir: string;
  /** For tests; defaults to the user's home folder. */
  home?: string;
}

/** What looks like a secret written into a command. */
const SECRET = [
  // The specific shapes first, so a token that follows a keyword is masked whole before the keyword rule runs.
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/g,
  /\b(?:sk|ghp|gho|ghs|xox[bapr]|AKIA|AIza)[-_A-Za-z0-9]{12,}/g,
  /\/\/[^/\s:@]+:[^/\s@]+@/g,
  /\b(?:api[_-]?key|access[_-]?key|secret|token|passw(?:or)?d|authorization)\b\s*[=:]\s*["']?[^\s"']+/gi,
];

/**
 * Whether a command seems to hold a secret, and the command with those parts masked.
 *
 * @param command - A hook command.
 * @returns `secret` and the masked text. A reference such as `$TOKEN` or `${TOKEN}` is not a secret.
 */
export function maskSecrets(command: string): { secret: boolean; masked: string } {
  let secret = false;
  let masked = command;
  for (const re of SECRET) {
    masked = masked.replace(re, (m) => {
      // `NAME=$VAR`, `NAME=${VAR}` and `NAME=%VAR%` only point to a variable: fine.
      if (/[=:]\s*["']?(?:\$\{?\w+\}?|%\w+%)["']?$/.test(m)) return m;
      secret = true;
      return `${m.slice(0, Math.min(m.search(/[=:\s]/) + 1 || 1, 12))}***`;
    });
  }
  return { secret, masked };
}

/** A short stable id for a hook. */
const hookId = (event: string, matcher: string | undefined, command: string, type?: "prompt") =>
  `hook:${createHash("sha256").update(JSON.stringify(type ? [event, matcher ?? "", command, type] : [event, matcher ?? "", command])).digest("hex").slice(0, 12)}`;

/**
 * Reads the `hooks` of `~/.claude/settings.json` (read only; any other key is ignored).
 *
 * @param home - The home folder.
 * @returns The command hooks and the prompt hooks on the events KesherAI acts on in the file; nothing when the file is missing, too big or not JSON.
 */
async function readRaw(home: string): Promise<RawHook[]> {
  const file = join(home, ".claude", "settings.json");
  const st = await lstat(file).catch(() => undefined);
  if (!st || !st.isFile() || st.size > 1024 * 1024) return [];
  let json: unknown;
  try {
    json = JSON.parse(await readFile(file, "utf8"));
  } catch {
    return [];
  }
  const hooks = (json as { hooks?: unknown } | null)?.hooks;
  if (!hooks || typeof hooks !== "object" || Array.isArray(hooks)) return [];
  const out: RawHook[] = [];
  for (const [event, groups] of Object.entries(hooks as Record<string, unknown>)) {
    if (!Array.isArray(groups)) continue;
    for (const g of groups.slice(0, 50)) {
      const group = g as { matcher?: unknown; hooks?: unknown } | null;
      const matcher = typeof group?.matcher === "string" && group.matcher ? group.matcher.slice(0, 200) : undefined;
      for (const h of Array.isArray(group?.hooks) ? (group!.hooks as unknown[]).slice(0, 50) : []) {
        const hook = h as { type?: unknown; command?: unknown; prompt?: unknown; timeout?: unknown } | null;
        // A prompt hook is kept only where KesherAI acts on its answer (the same events as a plugin's prompt hook).
        const isPrompt = (hook?.type === "prompt" || hook?.type === "agent") && (PROMPT_HOOK_EVENTS as readonly string[]).includes(event);
        const text = isPrompt ? hook?.prompt : hook?.command;
        if ((hook?.type !== "command" && !isPrompt) || typeof text !== "string" || !text.trim() || text.length > (isPrompt ? 8000 : 4000)) continue;
        const timeoutMs = typeof hook!.timeout === "number" && hook!.timeout > 0 ? Math.round(hook!.timeout * 1000) : HOOK_DEFAULT_MS;
        const type = isPrompt ? ("prompt" as const) : undefined;
        out.push({ id: hookId(event, matcher, text, type), event, ...(matcher ? { matcher } : {}), command: text, ...(type ? { type } : {}), timeoutMs });
      }
    }
  }
  return out.slice(0, 100);
}

/** The hooks already saved in the plugin (event, matcher, command), for `have` and for merging. */
async function existing(plugins: SettingsHooksDeps["plugins"]): Promise<RawHook[]> {
  const p = (await plugins.list()).find((x) => x.name === SETTINGS_HOOKS_PLUGIN);
  return (p?.adds.hooks ?? []).filter((h) => h.used).map((h) => ({ id: hookId(h.event, h.matcher, h.command, h.type), event: h.event, ...(h.matcher ? { matcher: h.matcher } : {}), command: h.command, ...(h.type ? { type: h.type } : {}), timeoutMs: h.timeoutMs }));
}

/**
 * Shows what the settings file holds (reads only; called when the user presses the button).
 *
 * @param d - The plugin store and the home folder.
 * @returns A masked preview of each hook.
 */
export async function scanSettingsHooks(d: SettingsHooksDeps): Promise<HookPreview[]> {
  const have = new Set((await existing(d.plugins)).map((h) => h.id));
  return (await readRaw(d.home ?? homedir())).map((h) => {
    const { secret, masked } = maskSecrets(h.command);
    return { id: h.id, event: h.event, ...(h.matcher ? { matcher: h.matcher } : {}), preview: masked.slice(0, 1000), timeoutSec: Math.round(h.timeoutMs / 1000), ...(h.type ? { type: h.type } : {}), supported: (HOOK_EVENTS as readonly string[]).includes(h.event), secret, have: have.has(h.id) };
  });
}

/** How one hook went. */
export interface HookImportResult {
  id: string;
  status: "partly" | "not";
  why: string;
}

/**
 * Saves the chosen hooks as the plugin `claude-settings-hooks` (kept ones from an earlier import stay). The settings
 * file is read again here and the ids are matched against it; the page never sends a command.
 *
 * @param d - The plugin store, a work folder and the home folder.
 * @param ids - Ids from {@link scanSettingsHooks} that the user confirmed.
 * @returns One result per id. An imported hook is `partly`: it does not run until the user approves it on Connections.
 */
export async function importSettingsHooks(d: SettingsHooksDeps, ids: string[]): Promise<HookImportResult[]> {
  const found = new Map((await readRaw(d.home ?? homedir())).map((h) => [h.id, h]));
  const results: HookImportResult[] = [];
  const take: RawHook[] = [];
  for (const id of new Set(ids.slice(0, 200))) {
    const h = found.get(id);
    if (!h) results.push({ id, status: "not", why: "Not found in the settings file any more." });
    else if (!(HOOK_EVENTS as readonly string[]).includes(h.event)) results.push({ id, status: "not", why: `KesherAI does not run the ${h.event.slice(0, 40)} event.` });
    else if (maskSecrets(h.command).secret) results.push({ id, status: "not", why: "The command seems to hold a secret. Move it to an environment variable and try again." });
    else take.push(h);
  }
  if (!take.length) return results;
  const all = new Map<string, RawHook>();
  for (const h of [...(await existing(d.plugins)), ...take]) all.set(h.id, h);
  const dir = join(d.workDir, "claude-settings-hooks-import");
  try {
    await rm(dir, { recursive: true, force: true });
    await mkdir(join(dir, ".claude-plugin"), { recursive: true });
    await mkdir(join(dir, "hooks"), { recursive: true });
    await writeFile(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: SETTINGS_HOOKS_PLUGIN, version: "1.0.0", description: "Hooks imported from the Claude Code settings file" }));
    const byEvent: Record<string, Array<{ matcher?: string; hooks: Array<{ type: "command" | "prompt"; command?: string; prompt?: string; timeout: number }> }>> = {};
    for (const h of all.values()) (byEvent[h.event] ??= []).push({ ...(h.matcher ? { matcher: h.matcher } : {}), hooks: [{ type: h.type ?? "command", ...(h.type ? { prompt: h.command } : { command: h.command }), timeout: Math.round(h.timeoutMs / 1000) }] });
    await writeFile(join(dir, "hooks", "hooks.json"), JSON.stringify({ hooks: byEvent }));
    await d.plugins.installFolder(dir);
    for (const h of take) results.push({ id: h.id, status: "partly", why: "Saved as the plugin claude-settings-hooks. It does not run until you approve it on Connections." });
  } catch (e) {
    const why = e instanceof PluginError ? e.message : "The hooks could not be saved.";
    for (const h of take) results.push({ id: h.id, status: "not", why });
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  return results;
}
